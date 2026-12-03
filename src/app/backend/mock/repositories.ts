// Driver, vehicle, dispatch and wallet repositories over browser storage. Every call re-reads storage, so tabs and the
// dashboard see the same records, and every change is one transaction. Role checks here are demo behaviour only, not security.
import { driverEligibility, needsReview, normalizeDriver, validateDriver } from '../../../features/drivers/rules.ts'
import type { Driver, DriverInput, DriverRepository, DriverView } from '../../../features/drivers/types.ts'
import { availability, milestoneFor, normalizeVehicle, validateMaintenance, validateVehicle, vehicleChecks } from '../../../features/fleet/rules.ts'
import type { ServiceVehicle, Vehicle, VehicleAudit, VehicleInput, VehicleRepository, VehicleView } from '../../../features/fleet/types.ts'
import { hasFinancialRecords } from '../../../features/wallet/rules.ts'
import { worstOutcome } from '../../../lib/compliance.ts'
import { can, canAuditFleet, canContactDrivers, type Permission } from '../../../lib/permissions/permissions.ts'
import { RecordsError } from '../../../lib/records.ts'
import type { Team9Role } from '../../../types/database.ts'
import { manilaDate, manilaDayStartIso } from '../../../utils/datetime.ts'
import type { Records } from '../types.ts'
import { createDispatch } from './dispatchRepository.ts'
import { emptyWallet, type DemoRecords } from './seed.ts'
import { find, newId } from './shared.ts'
import { isOpenTrip, type RecordsStore } from './storage.ts'
import { createWallet } from './walletRepository.ts'

const invalid = (fields: Record<string, string>) => {
  if (Object.keys(fields).length > 0) throw new RecordsError('invalid', 'Correct the highlighted fields.', fields)
}

export function createRecords(
  store: RecordsStore, currentRole: () => Team9Role | null, now: () => Date = () => new Date(),
): Records {
  const require = (permission: Permission): Team9Role => {
    const role = currentRole()
    if (!role || !can(role, permission)) throw new RecordsError('forbidden', 'Your role does not allow this.')
    return role
  }
  const today = () => manilaDate(now())
  const stamp = () => now().toISOString()

  function driverView(driver: Driver, records: DemoRecords, role: Team9Role): DriverView {
    const { checks, result, unresolved } = driverEligibility(driver, today())
    const { id, driver_code, first_name, middle_name, last_name, mobile_number, status, license_valid_until } = driver
    const trips = records.trips.filter((trip) => trip.driver_id === id)
    const onActiveTrip = trips.some(isOpenTrip)
    return {
      id, driver_code, first_name, middle_name, last_name, status, license_valid_until,
      ...(canContactDrivers(role) ? { mobile_number } : {}),
      ...(can(role, 'drivers.manage') ? { hasFinancialRecords: hasFinancialRecords(id, records.driverWallets, records.walletTransactions) } : {}),
      checks, unresolved, eligibility: result, onActiveTrip,
      hasTripHistory: trips.length > 0,
      needsReview: needsReview(result, onActiveTrip),
      full: can(role, 'drivers.manage') ? driver : null,
    }
  }

  /** Fields are picked one by one so that new vehicle data is not exposed by default. */
  function auditView({ documents, maintenance, odometer_logs }: Vehicle): VehicleAudit {
    return {
      documents: documents.map(({ document_type, valid_until, is_verified }) => ({ document_type, valid_until, is_verified })),
      maintenance: maintenance.map(({ id, service_type, service_category, performed_at, odometer_km, next_service_due_km, is_verified }) =>
        ({ id, service_type, service_category, performed_at, odometer_km, next_service_due_km, is_verified })),
      odometer_logs: odometer_logs.map(({ id, previous_km, new_km, source, recorded_at }) => ({ id, previous_km, new_km, source, recorded_at })),
    }
  }

  function vehicleView(vehicle: Vehicle, records: DemoRecords, role: Team9Role): VehicleView {
    const checks = vehicleChecks(vehicle, today())
    const compliance = worstOutcome(checks)
    const onActiveTrip = records.trips.some((trip) => trip.vehicle_id === vehicle.id && isOpenTrip(trip))
    const { id, vehicle_code, plate_number, make, model, model_year, vehicle_class, service_tier, seating_capacity, status, current_odometer_km } = vehicle
    return {
      id, vehicle_code, plate_number, make, model, model_year, vehicle_class, service_tier, seating_capacity, status, current_odometer_km,
      checks, compliance, onActiveTrip,
      availability: availability(status, compliance, onActiveTrip),
      milestone: milestoneFor(vehicle).status,
      audit: !can(role, 'fleet.manage') && canAuditFleet(role) ? auditView(vehicle) : null,
      full: can(role, 'fleet.manage') ? vehicle : null,
    }
  }

  /** Fields are picked one by one so that new vehicle data is not exposed by default. */
  function serviceView(vehicle: Vehicle): ServiceVehicle {
    const { id, vehicle_code, plate_number, make, model, model_year, vehicle_class, status, current_odometer_km } = vehicle
    return {
      id, vehicle_code, plate_number, make, model, model_year, vehicle_class, status, current_odometer_km,
      milestone: milestoneFor(vehicle).status,
      history: vehicle.maintenance
        .map(({ id: record, service_type, service_category, performed_at, odometer_km, next_service_due_km }) =>
          ({ id: record, service_type, service_category, performed_at, odometer_km, next_service_due_km }))
        .sort((a, b) => b.performed_at.localeCompare(a.performed_at)),
    }
  }

  const drivers: DriverRepository = {
    async list() {
      const role = require('drivers.read')
      const records = await store.read()
      return records.drivers.map((driver) => driverView(driver, records, role)).sort((a, b) => a.driver_code.localeCompare(b.driver_code))
    },
    async get(id) {
      const role = require('drivers.read')
      const records = await store.read()
      const driver = records.drivers.find((candidate) => candidate.id === id)
      return driver ? driverView(driver, records, role) : null
    },
    async create(input: DriverInput) {
      require('drivers.manage')
      return store.update((records) => {
        const clean = normalizeDriver(input)
        invalid(validateDriver(clean, records.drivers))
        const id = newId('driver')
        records.drivers.push({ ...clean, id, created_at: stamp(), updated_at: stamp() })
        // Every driver has a wallet from the start. Opening balances belong to the starting demo data only.
        records.driverWallets.push(emptyWallet(id, stamp()))
        return id
      })
    },
    async update(id, input) {
      require('drivers.manage')
      return store.update((records) => {
        const driver = find(records.drivers, id, 'driver')
        const clean = normalizeDriver(input)
        const errors = validateDriver(clean, records.drivers.filter((other) => other.id !== id))
        if (clean.driver_code !== driver.driver_code && records.trips.some((trip) => trip.driver_id === id)) {
          errors.driver_code = 'This driver has trip records, so the driver code cannot change.'
        }
        invalid(errors)
        Object.assign(driver, clean, { updated_at: stamp() })
      })
    },
    async remove(id) {
      require('drivers.manage')
      return store.update((records) => {
        find(records.drivers, id, 'driver')
        const trips = records.trips.filter((trip) => trip.driver_id === id)
        if (trips.some(isOpenTrip)) throw new RecordsError('blocked', 'This driver is on an open trip and cannot be deleted.')
        if (trips.length > 0) throw new RecordsError('blocked', 'This driver has trip history and cannot be deleted. Set the status to Inactive instead.')
        if (hasFinancialRecords(id, records.driverWallets, records.walletTransactions)) {
          throw new RecordsError('blocked', 'This driver has wallet history or a wallet balance and cannot be deleted. Set the status to Inactive instead.')
        }
        records.drivers = records.drivers.filter((driver) => driver.id !== id)
        records.driverWallets = records.driverWallets.filter((wallet) => wallet.driver_id !== id) // empty, as checked above
      })
    },
  }

  const vehicles: VehicleRepository = {
    async list() {
      const role = require('fleet.read')
      const records = await store.read()
      return records.vehicles.map((vehicle) => vehicleView(vehicle, records, role)).sort((a, b) => a.vehicle_code.localeCompare(b.vehicle_code))
    },
    async get(id) {
      const role = require('fleet.read')
      const records = await store.read()
      const vehicle = records.vehicles.find((candidate) => candidate.id === id)
      return vehicle ? vehicleView(vehicle, records, role) : null
    },
    async serviceList() {
      require('inventory.manage')
      return (await store.read()).vehicles.map(serviceView).sort((a, b) => a.vehicle_code.localeCompare(b.vehicle_code))
    },
    async serviceGet(id) {
      require('inventory.manage')
      const vehicle = (await store.read()).vehicles.find((candidate) => candidate.id === id)
      return vehicle ? serviceView(vehicle) : null
    },
    async create(input: VehicleInput) {
      require('fleet.manage')
      return store.update((records) => {
        const clean = normalizeVehicle(input)
        invalid(validateVehicle(clean, records.vehicles, null, false))
        const id = newId('vehicle')
        records.vehicles.push({
          ...clean, id, created_at: stamp(), updated_at: stamp(), maintenance: [], odometer_logs: [],
          // Service intervals are configured from verified evidence, which this form does not collect.
          service_interval_km: null, last_service_odometer_km: null, last_service_at: null, service_config_verified_at: null,
        })
        return id
      })
    },
    async update(id, input) {
      require('fleet.manage')
      return store.update((records) => {
        const vehicle = find(records.vehicles, id, 'vehicle')
        const clean = normalizeVehicle(input)
        const onTrip = records.trips.some((trip) => trip.vehicle_id === id && isOpenTrip(trip))
        invalid(validateVehicle(clean, records.vehicles.filter((other) => other.id !== id), vehicle, onTrip))
        if (clean.current_odometer_km > vehicle.current_odometer_km) {
          vehicle.odometer_logs.push({
            id: newId('odometer'), previous_km: vehicle.current_odometer_km, new_km: clean.current_odometer_km,
            source: 'manual entry (demo)', recorded_at: stamp(),
          })
        }
        Object.assign(vehicle, clean, { updated_at: stamp() })
      })
    },
    async addMaintenance(id, input) {
      require('fleet.manage')
      return store.update((records) => {
        const vehicle = find(records.vehicles, id, 'vehicle')
        invalid(validateMaintenance(input, today()))
        vehicle.maintenance.push({
          id: newId('service'), service_type: input.service_type.trim(), service_category: input.service_category,
          performed_at: manilaDayStartIso(input.performed_on), odometer_km: input.odometer_km,
          next_service_due_km: input.next_service_due_km, notes: input.notes?.trim() || null,
          is_verified: true, verification_evidence: input.evidence.trim(),
        })
        vehicle.updated_at = stamp()
      })
    },
    async remove(id) {
      require('fleet.manage')
      return store.update((records) => {
        const vehicle = find(records.vehicles, id, 'vehicle')
        const trips = records.trips.filter((trip) => trip.vehicle_id === id)
        const reason = trips.some(isOpenTrip) ? 'is on an open trip'
          : trips.length > 0 ? 'has trip history'
          : vehicle.status === 'grounded' ? 'is grounded'
          : vehicle.maintenance.length > 0 || vehicle.odometer_logs.length > 0 ? 'has maintenance or odometer history'
          : null
        if (reason) throw new RecordsError('blocked', `This vehicle ${reason} and cannot be deleted. Set it to Inactive instead when it can be edited.`)
        records.vehicles = records.vehicles.filter((candidate) => candidate.id !== id)
      })
    },
  }

  return {
    drivers,
    vehicles,
    dispatch: createDispatch(store, currentRole, now),
    wallet: createWallet(store, currentRole, now),
    // A reset replaces every saved record, so only the administrator may run it, damaged data included.
    async reset() {
      if (currentRole() !== 'administrator') throw new RecordsError('forbidden', 'Only the administrator can reset the demo data.')
      await store.reset()
    },
  }
}
