// Hand-written from schema.sql and supabase/migrations. Replace with `supabase gen types typescript` output when available.

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type Team9Role = 'administrator' | 'operational_dispatcher' | 'store_keeper' | 'fleet_auditor'
export type DriverStatus = 'pending' | 'qualified' | 'disqualified' | 'suspended' | 'inactive'
export type VehicleStatus = 'available' | 'assigned' | 'on_trip' | 'grounded' | 'maintenance' | 'inactive'
export type DocumentType =
  | 'lto_professional_license' | 'ltfrb_driver_accreditation' | 'nbi_clearance' | 'police_clearance' | 'drug_test'
  | 'lto_or' | 'lto_cr' | 'mvir' | 'pami_ctpl' | 'ltfrb_pa_cpc'
export type ServiceType = 'city_ride' | 'airport_transfer' | 'intercity' | 'parcel_delivery' | 'metered_taxi'
export type PaymentMethod = 'gcash' | 'card' | 'cash' | 'maya'
export type BookingStatus = 'new' | 'queued' | 'assigned' | 'cancelled' | 'expired'
export type PaymentStatus = 'pending' | 'collected' | 'confirmed' | 'mismatch'
export type SettlementState =
  | 'settled' | 'not_completed' | 'awaiting_trip' | 'awaiting_fare' | 'awaiting_payment' | 'payment_mismatch'
  | 'insufficient_prepaid_load' | 'configuration_missing'
export type TripStatus =
  | 'assigned' | 'driver_en_route' | 'arrived' | 'passenger_onboard' | 'in_progress'
  | 'completed' | 'cancelled' | 'no_show'
export type WalletKind = 'earned_payout' | 'prepaid_load'
export type WalletTxnType = 'trip_credit' | 'cash_commission_debit' | 'top_up' | 'payout_debit' | 'adjustment' | 'refund'
export type IntegrationDirection = 'inbound' | 'outbound'
export type IntegrationStatus = 'received' | 'queued' | 'processing' | 'succeeded' | 'retrying' | 'failed' | 'dead_letter'
export type InventoryUnit = 'piece' | 'liter' | 'set' | 'box' | 'bottle'
export type StockMovementType = 'receipt' | 'requisition_issue' | 'adjustment' | 'return'
export type RequisitionStatus = 'draft' | 'submitted' | 'issued' | 'cancelled'
export type PurchaseOrderStatus =
  | 'draft' | 'submitted_to_team6' | 'acknowledged' | 'partially_received' | 'received' | 'cancelled'
export type TeamCode = 'team5' | 'team6' | 'team9' | 'team10'
export type MaintenanceCategory = 'preventive' | 'repair' | 'inspection'

type Relationship<Column extends string, Target extends string, One extends boolean = false> = {
  foreignKeyName: string
  columns: [Column]
  isOneToOne: One
  referencedRelation: Target
  referencedColumns: ['id']
}

// Required = columns without a database default that cannot be null.
type Table<Row, Required extends keyof Row, Relationships extends unknown[] = []> = {
  Row: Row
  Insert: Pick<Row, Required> & Partial<Row>
  Update: Partial<Row>
  Relationships: Relationships
}

type ProfileRow = {
  id: string; full_name: string; email: string; role: Team9Role; is_active: boolean
  created_at: string; updated_at: string
}
type RolePermissionRow = { role: Team9Role; permission: string }
type DriverRow = {
  id: string; driver_code: string; external_hr_employee_id: string | null; first_name: string
  middle_name: string | null; last_name: string; mobile_number: string | null; email: string | null
  lto_license_number: string | null; lto_dl_codes: string[]; license_valid_until: string | null
  ltfrb_accreditation_number: string | null; status: DriverStatus; passenger_rating: number | null
  total_trips: number; notes: string | null; created_at: string; updated_at: string
}
type DriverDocumentRow = {
  id: string; driver_id: string; document_type: DocumentType; document_number: string | null
  issued_at: string | null; valid_until: string | null; storage_path: string | null; verified_by: string | null
  verified_at: string | null; is_verified: boolean; notes: string | null; created_at: string
}
type DriverPayoutAccountRow = {
  id: string; driver_id: string; method: PaymentMethod; account_name: string; account_number_masked: string
  provider_token_ref: string | null; is_primary: boolean; is_active: boolean; created_at: string
}
type VehicleRow = {
  id: string; vehicle_code: string; make: string; model: string; model_year: number | null; plate_number: string
  vehicle_class: string; service_tier: string; seating_capacity: number
  ownership_type: 'operator_owned' | 'boundary' | 'independent_partner'; status: VehicleStatus
  current_odometer_km: number; external_fleet_id: string | null; created_at: string; updated_at: string
  service_interval_km: number | null; last_service_odometer_km: number | null; last_service_at: string | null
  service_config_verified_at: string | null; service_config_verified_by: string | null; service_config_evidence: string | null
}
type VehicleMaintenanceRecordRow = {
  id: string; vehicle_id: string; service_type: string; performed_at: string; odometer_km: number
  next_service_due_km: number | null; notes: string | null; created_at: string
  service_category: MaintenanceCategory | null; is_verified: boolean; verified_at: string | null
  verified_by: string | null; verification_evidence: string | null; recorded_by: string | null
}
type FareSourceRuleRow = { service_type: ServiceType; fare_source: 'booking_quote' | 'verified_meter' }
type TripFareAdjustmentRow = {
  id: number; trip_id: string; previous_fare: number; adjusted_fare: number; reason: string; adjusted_by: string
  created_at: string
}
type TripMeterReadingRow = {
  id: string; trip_id: string; meter_start_reading: number; meter_end_reading: number; final_metered_amount: number
  currency: string; reading_taken_at: string; entry_method: 'manual'; evidence_reference: string
  recorded_by: string; recorded_at: string; verified_by: string | null; verified_at: string | null
}
type CashCollectionRow = {
  trip_id: string; amount: number; currency: string; receipt_reference: string | null; recorded_by: string
  recorded_at: string
}
type DispatchPaymentPauseRow = {
  payment_method: PaymentMethod; paused_at: string; lifted_at: string | null; reason: string
}
type BookingPaymentConversionRow = {
  booking_id: string; original_method: PaymentMethod; reason: string; evidence_reference: string
  converted_by: string; converted_at: string
}
type BookingPaymentConfirmationRow = {
  booking_id: string; amount: number; currency: string; provider_reference: string; confirmed_at: string
  integration_log_id: string; created_at: string
}
type VehicleDocumentRow = {
  id: string; vehicle_id: string; document_type: DocumentType; document_number: string | null
  issued_at: string | null; valid_until: string | null; storage_path: string | null; is_verified: boolean
  verified_by: string | null; verified_at: string | null; created_at: string
}
type VehicleOdometerLogRow = {
  id: string; vehicle_id: string; trip_id: string | null; previous_km: number; new_km: number
  distance_km: number | null; source: string; recorded_by: string | null; recorded_at: string
}
type BookingRow = {
  id: string; team10_booking_id: string | null; service_type: ServiceType; pickup_label: string
  pickup_lat: number | null; pickup_lng: number | null; dropoff_label: string; dropoff_lat: number | null
  dropoff_lng: number | null; passenger_reference: string | null; payment_method: PaymentMethod
  quoted_fare: number; currency: string; status: BookingStatus; requested_at: string; created_at: string
}
type TripRow = {
  id: string; booking_id: string; driver_id: string; vehicle_id: string; status: TripStatus; assigned_at: string
  started_at: string | null; completed_at: string | null; start_odometer_km: number | null
  end_odometer_km: number | null; actual_distance_km: number | null; final_gross_fare: number | null
  driver_share_rate: number | null; payment_method: PaymentMethod; settlement_id: string | null; created_at: string
  payment_status: PaymentStatus | null
}
type FareSplitRuleRow = {
  id: string; service_type: ServiceType; driver_share_rate: number; effective_from: string
  effective_until: string | null; is_active: boolean; created_at: string
}
type TripStatusEventRow = {
  id: string; trip_id: string; from_status: TripStatus | null; to_status: TripStatus; note: string | null
  changed_by: string | null; created_at: string
}
type DriverWalletRow = {
  driver_id: string; earned_payout_balance: number; prepaid_load_balance: number; currency: string; updated_at: string
}
type WalletTransactionRow = {
  id: string; driver_id: string; wallet_kind: WalletKind; transaction_type: WalletTxnType; amount: number
  balance_after: number; trip_id: string | null; external_reference: string | null; description: string
  created_by: string | null; created_at: string
}
type TripSettlementRow = {
  id: string; trip_id: string; gross_fare: number; driver_net_share: number; platform_fee: number
  payment_method: PaymentMethod; currency: string; settled_at: string; settled_by: string | null
  team5_outbox_event_id: string | null
}
type FuelLogRow = {
  id: string; vehicle_id: string; logged_at: string; odometer_km: number; liters: number; price_per_liter: number
  total_cost: number | null; fuel_type: string; station_name: string | null; receipt_reference: string | null
  recorded_by: string | null
}
type SupplierRow = {
  id: string; supplier_code: string; name: string; contact_person: string | null; mobile_number: string | null
  email: string | null; address: string | null; is_active: boolean; created_at: string
}
type InventoryItemRow = {
  id: string; sku: string; name: string; description: string | null; unit: InventoryUnit; quantity_on_hand: number
  reorder_threshold: number; default_supplier_id: string | null; unit_cost: number; updated_at: string
}
type MaintenanceRequisitionRow = {
  id: string; requisition_number: string; vehicle_id: string; reason: string; status: RequisitionStatus
  requested_by: string | null; created_at: string
}
type RequisitionItemRow = {
  id: string; requisition_id: string; inventory_item_id: string; quantity: number; issued_quantity: number
}
type PurchaseOrderRow = {
  id: string; po_number: string; supplier_id: string | null; team6_external_po_id: string | null
  status: PurchaseOrderStatus; requested_by: string | null; submitted_at: string | null; created_at: string
}
type PurchaseOrderItemRow = {
  id: string; purchase_order_id: string; inventory_item_id: string; quantity: number; unit_cost: number
}
type StockMovementRow = {
  id: string; inventory_item_id: string; movement_type: StockMovementType; quantity_delta: number
  requisition_id: string | null; purchase_order_id: string | null; notes: string | null
  created_by: string | null; created_at: string; request_id: string | null
}
type IntegrationLogRow = {
  id: string; direction: IntegrationDirection; source_team: TeamCode; target_team: TeamCode; event_type: string
  schema_version: string; correlation_id: string; idempotency_key: string; external_reference: string | null
  status: IntegrationStatus; payload: Json; response_payload: Json | null; http_status: number | null
  attempts: number; next_attempt_at: string | null; last_error: string | null; created_at: string
  processed_at: string | null
}
type ActivityLogRow = {
  id: string; actor_id: string | null; action: string; entity_type: string; entity_id: string | null
  description: string; metadata: Json; ip_address: string | null; created_at: string
}
type ReportExportRow = {
  id: string; report_type: string; filters: Json; storage_path: string | null; requested_by: string | null
  created_at: string; expires_at: string | null
}

export type Database = {
  public: {
    Tables: {
      profiles: Table<ProfileRow, 'id' | 'full_name' | 'email'>
      role_permissions: Table<RolePermissionRow, 'role' | 'permission'>
      drivers: Table<DriverRow, 'driver_code' | 'first_name' | 'last_name'>
      driver_documents: Table<DriverDocumentRow, 'driver_id' | 'document_type', [Relationship<'driver_id', 'drivers'>]>
      driver_payout_accounts: Table<DriverPayoutAccountRow, 'driver_id' | 'method' | 'account_name' | 'account_number_masked'>
      vehicles: Table<VehicleRow, 'vehicle_code' | 'make' | 'model' | 'plate_number' | 'vehicle_class' | 'service_tier' | 'seating_capacity' | 'ownership_type'>
      vehicle_documents: Table<VehicleDocumentRow, 'vehicle_id' | 'document_type', [Relationship<'vehicle_id', 'vehicles'>]>
      vehicle_odometer_logs: Table<VehicleOdometerLogRow, 'vehicle_id' | 'previous_km' | 'new_km' | 'source'>
      vehicle_maintenance_records: Table<VehicleMaintenanceRecordRow, 'vehicle_id' | 'service_type' | 'odometer_km', [Relationship<'vehicle_id', 'vehicles'>]>
      bookings: Table<BookingRow, 'service_type' | 'pickup_label' | 'dropoff_label' | 'payment_method' | 'quoted_fare'>
      trips: Table<TripRow, 'booking_id' | 'driver_id' | 'vehicle_id' | 'payment_method', [
        Relationship<'booking_id', 'bookings', true>,
        Relationship<'driver_id', 'drivers'>,
        Relationship<'vehicle_id', 'vehicles'>,
      ]>
      fare_split_rules: Table<FareSplitRuleRow, 'service_type' | 'driver_share_rate'>
      trip_status_events: Table<TripStatusEventRow, 'trip_id' | 'to_status'>
      driver_wallets: Table<DriverWalletRow, 'driver_id'>
      fare_source_rules: Table<FareSourceRuleRow, 'service_type' | 'fare_source'>
      trip_fare_adjustments: Table<TripFareAdjustmentRow, 'trip_id' | 'previous_fare' | 'adjusted_fare' | 'reason' | 'adjusted_by'>
      trip_meter_readings: Table<TripMeterReadingRow, 'trip_id' | 'meter_start_reading' | 'meter_end_reading' | 'final_metered_amount' | 'reading_taken_at' | 'evidence_reference' | 'recorded_by'>
      cash_collections: Table<CashCollectionRow, 'trip_id' | 'amount' | 'recorded_by'>
      booking_payment_confirmations: Table<BookingPaymentConfirmationRow, 'booking_id' | 'amount' | 'provider_reference' | 'confirmed_at' | 'integration_log_id'>
      dispatch_payment_pauses: Table<DispatchPaymentPauseRow, 'payment_method' | 'reason'>
      booking_payment_conversions: Table<BookingPaymentConversionRow, 'booking_id' | 'original_method' | 'reason' | 'evidence_reference' | 'converted_by'>
      wallet_transactions: Table<WalletTransactionRow, 'driver_id' | 'wallet_kind' | 'transaction_type' | 'amount' | 'balance_after' | 'description'>
      trip_settlements: Table<TripSettlementRow, 'trip_id' | 'gross_fare' | 'driver_net_share' | 'platform_fee' | 'payment_method'>
      fuel_logs: Table<FuelLogRow, 'vehicle_id' | 'odometer_km' | 'liters' | 'price_per_liter'>
      suppliers: Table<SupplierRow, 'supplier_code' | 'name'>
      inventory_items: Table<InventoryItemRow, 'sku' | 'name'>
      maintenance_requisitions: Table<MaintenanceRequisitionRow, 'requisition_number' | 'vehicle_id' | 'reason'>
      requisition_items: Table<RequisitionItemRow, 'requisition_id' | 'inventory_item_id' | 'quantity'>
      purchase_orders: Table<PurchaseOrderRow, 'po_number'>
      purchase_order_items: Table<PurchaseOrderItemRow, 'purchase_order_id' | 'inventory_item_id' | 'quantity'>
      stock_movements: Table<StockMovementRow, 'inventory_item_id' | 'movement_type' | 'quantity_delta', [Relationship<'inventory_item_id', 'inventory_items'>]>
      integration_logs: Table<IntegrationLogRow, 'direction' | 'source_team' | 'target_team' | 'event_type' | 'idempotency_key'>
      activity_logs: Table<ActivityLogRow, 'action' | 'entity_type' | 'description'>
      report_exports: Table<ReportExportRow, 'report_type'>
    }
    Views: Record<never, never>
    Functions: {
      current_team9_role: { Args: Record<never, never>; Returns: Team9Role }
      has_team9_role: { Args: { allowed: Team9Role[] }; Returns: boolean }
      driver_is_dispatch_eligible: { Args: { p_driver_id: string }; Returns: boolean }
      vehicle_is_dispatch_eligible: { Args: { p_vehicle_id: string }; Returns: boolean }
      assign_booking: { Args: { p_booking_id: string; p_driver_id: string; p_vehicle_id: string }; Returns: string }
      complete_trip: { Args: { p_trip_id: string; p_end_odometer_km: number | null }; Returns: SettlementState }
      record_cash_collection: { Args: { p_trip_id: string; p_amount: number; p_receipt_reference?: string }; Returns: SettlementState }
      settle_trip: { Args: { p_trip_id: string }; Returns: SettlementState }
      convert_booking_to_cash: { Args: { p_booking_id: string; p_reason: string; p_evidence_reference: string }; Returns: undefined }
      record_meter_reading: {
        Args: {
          p_trip_id: string; p_start_reading: number; p_end_reading: number; p_amount: number
          p_reading_taken_at: string; p_evidence_reference: string
        }
        Returns: string
      }
      verify_meter_reading: { Args: { p_reading_id: string }; Returns: undefined }
      record_team10_payment_confirmation: {
        // service_role only: called by the Team 10 Edge Function, never by the browser.
        Args: {
          p_external_booking_id: string; p_amount: number; p_currency: 'PHP'; p_provider_reference: string
          p_idempotency_key: string; p_occurred_at: string; p_correlation_id?: string; p_schema_version?: '1.0'
        }
        Returns: SettlementState
      }
      adjust_trip_fare: { Args: { p_trip_id: string; p_adjusted_fare: number; p_reason: string }; Returns: number }
      receive_stock: {
        Args: { p_inventory_item_id: string; p_quantity: number; p_request_id: string; p_purchase_order_id?: string; p_notes?: string }
        Returns: string
      }
      adjust_stock: {
        Args: { p_inventory_item_id: string; p_quantity_delta: number; p_reason: string; p_request_id: string }
        Returns: string
      }
      record_vehicle_maintenance: {
        Args: {
          p_vehicle_id: string; p_category: MaintenanceCategory; p_description: string; p_performed_at: string
          p_odometer_km: number; p_evidence: string; p_next_service_due_km?: number; p_notes?: string
        }
        Returns: string
      }
      verify_maintenance_record: {
        Args: { p_record_id: string; p_category: MaintenanceCategory; p_evidence: string }
        Returns: undefined
      }
      set_vehicle_service_config: {
        Args: {
          p_vehicle_id: string; p_interval_km: number | null; p_last_service_odometer_km: number | null
          p_last_service_at: string | null; p_evidence: string
        }
        Returns: undefined
      }
      issue_requisition_stock: { Args: { p_requisition_id: string }; Returns: undefined }
      ground_vehicle_with_requisition: { Args: { p_vehicle_id: string; p_reason: string; p_parts: Json }; Returns: string }
      advance_trip_status: { Args: { p_trip_id: string; p_next_status: TripStatus; p_note?: string }; Returns: undefined }
      simulate_team10_booking: {
        Args: { p_service_type: ServiceType; p_pickup_label: string; p_dropoff_label: string; p_payment_method: PaymentMethod; p_quoted_fare: number }
        Returns: string
      }
    }
    Enums: Record<never, never>
    CompositeTypes: Record<never, never>
  }
}
