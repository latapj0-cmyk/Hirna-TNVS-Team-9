# Database contracts: Hirna Fleet & Dispatch (Team 9)

For engineers calling the database. Describes the schema **after migrations 000001 to 000011**. They are
not applied to the hosted project (see [pre-deployment-review.md](pre-deployment-review.md)); until then
the live project has the older functions in `schema.sql`.

TypeScript types are in `src/types/database.ts`. `tests/contracts.test.ts` checks table columns and
function argument names against the migrated schema. Return types and nullability are maintained by hand.

Roles: A administrator, D operational dispatcher, S store keeper, F fleet auditor. "A D" means those roles
may call it; others receive an exception starting `Not authorized`. Anonymous callers have no execute.

## Settlement states

Returned by `complete_trip`, `record_cash_collection`, `settle_trip` and the payment confirmation.

| Value | Meaning | Next step |
|---|---|---|
| `settled` | Wallet, ledger, settlement and Team 5 event posted once | None |
| `awaiting_payment` | No cash record or confirmation | Record cash, or wait for Team 10 |
| `awaiting_fare` | No final fare (unverified meter, or no fare source) | Verify, then `settle_trip` |
| `payment_mismatch` | Amount received differs from the fare | A adjusts, then `settle_trip` |
| `insufficient_prepaid_load` | Cash commission cannot be deducted | Top up, then `settle_trip` |
| `configuration_missing` | No driver share rate or wallet | Fix, then `settle_trip` |
| `not_completed` | Ride not completed (or cancelled) | None |
| `awaiting_trip` | Confirmation only: booking not yet assigned | Settles after completion |

## Dispatch and trips

| Function | Roles | Behaviour |
|---|---|---|
| `assign_booking(p_booking_id, p_driver_id, p_vehicle_id)` returns trip id | A D | Rechecks eligibility. A driver with an open trip fails with SQLSTATE `23505`, index `trips_one_active_per_driver_idx`: show "driver already on a trip" |
| `advance_trip_status(p_trip_id, p_next_status, p_note?)` | A D | Forward only; same status is a no-op; cannot set `completed`; a non-dispatchable vehicle cannot move forward before the passenger is aboard |
| `complete_trip(p_trip_id, p_end_odometer_km)` returns state | A D | From `passenger_onboard` or `in_progress`. Repeat-safe. No money argument |
| `driver_is_dispatch_eligible`, `vehicle_is_dispatch_eligible` | A D F (others `false`) | Compliance only. **Driver eligibility does not consider an open trip** |

`complete_trip_and_settle` is not callable after 000008.

**Digital booking hold (000011).** For every writer, creating a trip for a GCash, Maya or card
booking without a trusted confirmation fails with SQLSTATE `55000` (`Booking is on hold until …`), and so does
posting its settlement. `convert_booking_to_cash(p_booking_id, p_reason, p_evidence_reference)` (A) releases
an unassigned, unpaid booking. A confirmation of exactly the quoted amount releases it too (000009), except where the fare comes from a meter.
Tables: `dispatch_payment_pauses` (read A D F), `booking_payment_conversions` (read A F). Details:
[digital-booking-hold.md](digital-booking-hold.md).

## Fares and payment

| Function | Roles | Behaviour |
|---|---|---|
| `record_cash_collection(p_trip_id, p_amount, p_receipt_reference?)` returns state | A D | Cash trips, after completion. Amount must equal the fare. Same amount again is a no-op |
| `settle_trip(p_trip_id)` returns state | A D | Retries settlement. Repeat-safe |
| `adjust_trip_fare(p_trip_id, p_adjusted_fare, p_reason)` | A | Before settlement; not on cancelled trips; reason required |
| `record_meter_reading(p_trip_id, p_start_reading, p_end_reading, p_amount, p_reading_taken_at, p_evidence_reference)` returns reading id | A D | Verified-meter categories only; identical repeat returns the same id |
| `verify_meter_reading(p_reading_id)` | A | Not the recorder; one verified reading per trip |
| `simulate_team10_booking(…)` | A | Demo data with a caller-chosen quote |

### Fare calculation boundary

`trip_authoritative_fare` (internal) is the only place a fare is decided: the latest adjustment, otherwise
the source named in `fare_source_rules` for the service type.

| `service_type` | `fare_source` |
|---|---|
| `city_ride`, `airport_transfer`, `intercity`, `parcel_delivery` | `booking_quote` |
| `metered_taxi` | `verified_meter` |

No tariff is stored or calculated. A calculated tariff would be a new `fare_source` value, its own
approved rate table and a branch in that function, added by migration. Signed-in users cannot change the
configuration.

## Team 10 payment confirmation (server only)

`record_team10_payment_confirmation(p_external_booking_id, p_amount, p_currency, p_provider_reference,
p_idempotency_key, p_occurred_at, p_correlation_id?, p_schema_version?)` returns a state.

- Execute: `service_role` only, from an Edge Function that has authenticated Team 10. Never the browser.
- `p_currency` `PHP`; `p_schema_version` `1.0`; amount with at most two decimals.
- The same booking, amount and reference again is a no-op. A different amount or reference raises.
- Raises for an unknown or cash booking. A mismatch with the fare is stored and returns
  `payment_mismatch`.
- Not connected: no Edge Function exists yet.

## Inventory, grounding and maintenance

| Function | Roles | Behaviour |
|---|---|---|
| `ground_vehicle_with_requisition(p_vehicle_id, p_reason, p_parts)` | A S | One transaction; fails entirely if a part is short |
| `issue_requisition_stock(p_requisition_id)` | A S | Movements, reorder draft and Team 6 event |
| `receive_stock(p_inventory_item_id, p_quantity, p_request_id, p_purchase_order_id?, p_notes?)` | A S | `p_request_id` is a client UUID, reused on retry. Note required without a purchase order |
| `adjust_stock(p_inventory_item_id, p_quantity_delta, p_reason, p_request_id)` | A | Reason required; never below zero |
| `record_vehicle_maintenance(…)`, `verify_maintenance_record(…)`, `set_vehicle_service_config(…)` | A | Evidence required |

Direct writes are closed for: stock quantities, stock movements, issued quantities, maintenance records,
vehicle service columns, trips, bookings, wallets, settlements and the tables below.

## New tables (read access)

| Table | Holds | Read by |
|---|---|---|
| `fare_source_rules` | Fare source per service type | A D F |
| `trip_fare_adjustments` | Adjustment history with reason | A F |
| `trip_meter_readings` | Manual readings and verification | A D F |
| `cash_collections` | Cash attestations | A F; D own |
| `booking_payment_confirmations` | Team 10 confirmations | A |

New columns: `trips.payment_status` (`pending`, `collected`, `confirmed`, `mismatch`; null for trips
settled the old way), `stock_movements.request_id`, vehicle service verification fields, maintenance
`service_category` and verification fields.
