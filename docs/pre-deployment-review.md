# Pre-deployment review: migrations 000001 to 000011

For the owner of the Hirna Team 9 Supabase project (`oxxfdpaitbjzemsjakil`). State as of 2026-12-03.

**Nothing in this document has been applied.** No database object or row was changed. The owner has
confirmed this is a **development** project used by **Team 9 only**; other teams have their own projects.

Related: [migration 000011 review](digital-booking-hold.md), [integration architecture](integration-architecture.md),
[access review](access-review-migrations-1-3.md), [rehearsal checklist](deployment-rehearsal.md),
[account activity](security-investigation-2026-12-02.md), [database contracts](database-contracts.md).

Role letters: A administrator, D dispatcher, S store keeper, F fleet auditor.

## 1. Migrations and order

| # | File (`supabase/migrations/20261203…`) | Purpose | Needs | Before Team 10? | Rollback restores |
|---|---|---|---|---|---|
| 1 | `…000001_secure_profile_provisioning` | Harden new-account setup | `schema.sql` | Yes | Exactly (this project) |
| 2 | `…000002_vehicle_maintenance_tracking` | Record the live maintenance schema | `schema.sql` | Yes | Nothing to restore |
| 3 | `…000003_authorization_hardening` | Least-privilege grants and policies | 1, 2 | Yes | Exactly |
| 4 | `…000004_vehicle_state_integrity` | Grounded vehicles stay grounded | 3 | Yes | Exactly |
| 5 | `…000005_inventory_integrity` | Stock changes only with movements; bug fix | 3 | Yes | All but a new column |
| 6 | `…000006_maintenance_integrity` | Verified-only maintenance data | 2, 3 | Yes | **Not** column defaults / NOT NULL |
| 7 | `…000007_fare_authority` | Authoritative fare, adjustments, meter readings | 3 | Yes | All but new tables |
| 8 | `…000008_trip_completion_and_settlement` | Completion separate from payment; cash | 4, 7 | Yes, digital waits | All but new tables and column |
| 9 | `…000009_digital_payment_confirmation` | Team 10 confirmation and reconciliation | 8 | Yes, unused until connected | All but a new table |
| 10 | `…000010_driver_single_active_trip` | One open trip per driver | `schema.sql` | Yes | Exactly |
| 11 | `…000011_pause_digital_dispatch` | Hold unconfirmed digital bookings. **Applied first** | `schema.sql` | Yes, this is for that period | Exactly |

Deployment order is 11, 1, 2, 3, 10, 4 to 9. 4, 5, 6, 7 and 10 are independent of each other. 3 refuses to run before 1; 4 to 7 before 3; 8 and 9
before their prerequisites. Rollbacks 3, 4, 7 and 8 refuse to run while a dependent migration is still in place.

"Restores exactly" means schema objects, privileges, policies and function settings. **No rollback undoes
data written while a migration was in force** (settlements, stock movements, vehicle holds, activity logs).

Checked on 2026-12-03: none of the new table, function, index, type or column names exists on the live
project; it has no trips, so 10 cannot be blocked by existing data. A local check of the full chain finds
no overlapping write policy and no duplicate index.

### What each one changes

| # | Objects changed | Roles and RPCs affected |
|---|---|---|
| 1 | `handle_new_auth_user()` body, `search_path`, execute | Nobody signed in. Account creation only |
| 2 | None on the live project | None |
| 3 | Section 3 below | A D S F; all RPCs' execute and `search_path` |
| 4 | New `release_trip_vehicle`; new bodies for `advance_trip_status`, `complete_trip_and_settle` (fare logic unchanged) | D, A. Backward status moves and moving a non-dispatchable vehicle are now rejected |
| 5 | `stock_movements.request_id`; column privileges on `inventory_items`, `requisition_items`; two policies; new `receive_stock`, `adjust_stock`; new `issue_requisition_stock` | S, A. `ground_vehicle_with_requisition` benefits from the fix |
| 6 | `vehicles` service columns and privileges; verification columns; three RPCs | Direct writes removed for all roles; RPCs A only |
| 7 | Two tables; `trip_authoritative_fare`, `adjust_trip_fare`, `record_meter_reading`, `verify_meter_reading`; `simulate_team10_booking` | Adjust and verify: A. Record: A D. **Simulator: A only** |
| 8 | `trips.payment_status`; `cash_collections`; ledger index; `complete_trip`, `record_cash_collection`, `settle_trip` and internals; revokes old settlement | A D. **The old four-argument call stops working** |
| 9 | `booking_payment_confirmations`; `trip_paid_amount`; trigger on `trips`; `record_team10_payment_confirmation` | `service_role` only |
| 10 | Unique index `trips_one_active_per_driver_idx` | `assign_booking` fails for a busy driver |
| 11 | `dispatch_payment_pauses`, `booking_payment_conversions`; triggers on `trips` and `trip_settlements`; `convert_booking_to_cash` | Unconfirmed digital bookings cannot be assigned or settled |

On its own, 7 does not stop a dispatcher choosing a fare: that ends with 8.

## 2. Migration 000001

| Item | Live now | After 000001 |
|---|---|---|
| Role assigned | `operational_dispatcher`, inactive | Same, explicit enum cast |
| Role from signup metadata | Ignored | Ignored |
| Blank `full_name` | Kept blank | Falls back to the email prefix |
| `search_path` | `public` | Empty |
| Execute | Everyone | Revoked from public, anon, authenticated |
| Trigger on `auth.users` | One | Unchanged; created only if missing |

The live function already behaves safely, so this is hardening. An earlier draft dropped the trigger,
which would likely have failed because `postgres` does not own `auth.users` (inferred, not executed).
000002 was rewritten as a baseline for the same reason: the earlier draft clashed with the live schema.

## 3. Migration 000003

Drops no table, column, policy or row. All application RPCs are `SECURITY DEFINER`, so none depends on the
caller's table privileges.

| Object | Before (live) | After | Loses | Frontend impact |
|---|---|---|---|---|
| All tables, `anon` | TRUNCATE, REFERENCES, TRIGGER, MAINTAIN | None | Anonymous | None |
| All tables, `authenticated` | All privileges | No TRUNCATE, REFERENCES, TRIGGER, MAINTAIN | All | None |
| 12 RPC-only tables | Write privilege, no write policy | Read only | All | Direct writes error. The app does none |
| `profiles` | All | SELECT, UPDATE | All | None |
| Read: drivers, driver and vehicle documents, bookings, trips, trip events | Any active staff | A D F | S | None |
| Write: drivers, vehicles | A D | A | D | None today |
| Write: maintenance records | A S | A | S | None today |
| Read: wallets | A D | A | D | None |
| Read: settlements | A D | A, or D for own | D partly | None |
| Read: fare split rules | Any active staff | A | D S F | None |
| Read: inventory, movements, suppliers, purchase orders and items | Any active staff | A S F | D | None |
| Eligibility functions | Everyone, no role check | Signed in; A D F get answers | Others get `false` | None |
| Other functions | Six executable by everyone | `authenticated` only | Anonymous **and `service_role`** | None |

The rollback now restores grants, policies, policy names, execute privileges, default privileges, both
eligibility bodies and every `search_path`.

## 4. Trip, payment, settlement and vehicle states

`CLAUDE.md` §6.2 was updated on your instruction to describe this design.

| State | Stored in | Values | Changed by |
|---|---|---|---|
| Ride | `trips.status` | unchanged enum | `advance_trip_status`, `complete_trip` |
| Payment | `trips.payment_status` | `pending`, `collected`, `confirmed`, `mismatch`; empty for trips settled the old way | cash collection, Team 10 confirmation, settlement check |
| Settlement | `trips.settlement_id`, `trip_settlements` | none or one | settlement only |
| Vehicle | `vehicles.status` | unchanged enum | assignment, trip functions, grounding, administrator |

`complete_trip(trip, end odometer)` ends the ride, logs the odometer, releases the vehicle and then tries
to settle. It never waits for payment. `complete_trip`, `settle_trip`, `record_cash_collection` and the
confirmation RPC all return one of:

| Result | Meaning | What clears it |
|---|---|---|
| `settled` | Posted once | Nothing |
| `awaiting_payment` | No cash record or confirmation | Record cash, or Team 10 confirms |
| `awaiting_fare` | Metered trip without a verified reading | Verify, then `settle_trip` |
| `payment_mismatch` | Amount differs from the fare | Administrator adjustment, then `settle_trip` |
| `insufficient_prepaid_load` | Cash commission cannot be deducted | Top up, then `settle_trip` |
| `configuration_missing` | No share rate or wallet | Fix, then `settle_trip` |
| `not_completed`, `awaiting_trip` | Ride not finished, or booking not assigned | Normal progress |

Vehicle release: only a vehicle that is `assigned` or `on_trip` with no other open trip is released.
`grounded`, `maintenance` and `inactive` are never changed. If a required document is not current, it
becomes `maintenance`.

Repeats are safe: a second completion, collection, confirmation or settlement changes nothing, and a
unique index blocks a second ledger entry.

## 5. Fares and payments

| Category | Authoritative fare (an administrator adjustment overrides) |
|---|---|
| City ride | `bookings.quoted_fare` |
| Airport transfer | `bookings.quoted_fare` |
| Metered taxi | Verified meter amount. The quote is ignored |
| Intercity, parcel | `bookings.quoted_fare` |

**City ride and airport tariffs are not implemented.** The schema holds no base fare, distance rate, time
rate or flat rate, and no formula, rounding rule or point of calculation has been decided. If Team 9
should calculate fares, the proposal is a `fare_tariffs` table (service type, base fare, per-km rate,
per-minute rate, flat rate, effective dates, approver), empty until you supply approved values.

**Metered taxi, manual recording** (no meter integration exists):

1. A dispatcher records start reading, end reading, final amount, reading time and an evidence reference.
2. A different person, an administrator, checks it against the evidence and verifies it.
3. After verification, changes need `adjust_trip_fare` with a reason. Both leave audit entries.

Stored in `trip_meter_readings` (trip, readings, amount, times, evidence, recorder, verifier). The
evidence is a text reference; no file storage is set up. The only checks on readings are non-negative
values and end not below start. Which category reads a meter is set in `fare_source_rules` (migration 7). No tariff, tolerance, minimum or percentage is defined.

**Cash:** `record_cash_collection(trip, amount, receipt reference)` by A or D, after completion. The amount
must equal the fare, so it cannot change it. Commission then comes from prepaid load.

**GCash, card, Maya:** pending until a Team 10 confirmation. The driver is credited only then.

## 6. Team 10 integration requirements

Nothing is connected. Needed before digital trips can settle:

- An Edge Function that authenticates Team 10 (method to be agreed) and calls, with the service key kept
  in function secrets: `record_team10_payment_confirmation(external booking id, amount, 'PHP', provider
  reference, idempotency key, occurred at)`.
- One full payment per booking. A replay is safe; a different amount or reference is refused.
- A way for Team 10 to learn the final amount of a metered or adjusted trip. **No outbound event does
  this yet.**
- Agreement on refunds and cancellations after payment. None is modelled.
- Inbound booking creation and cancellation, and outbound trip events, are still to be built.

`service_role` gets no table privileges. It bypasses row-level security and is shared by all server code,
so partners must be separated inside each Edge Function. Team 5 and Team 6 delivery workers are still
proposals (`claim_outbox_events`, `complete_outbox_event`, `acknowledge_team6_order`).

## 7. Inventory and maintenance

- Signed-in users, administrators included, cannot write stock quantities, movements, issued quantities
  or set a requisition to issued. `receive_stock` (A S) and `adjust_stock` (A, with reason) are repeat-safe.
- Grounding with requisition and the Team 6 draft order and outbox event work as before.
- **Bug fixed in 000005:** issuing a part already at or below threshold failed on a duplicate reorder key,
  which also blocked grounding. Reproduced against the unmodified function.
- The three live maintenance records (VH-0001 at 25,000 km, VH-0002 at 40,500 km, VH-0003 at 15,000 km)
  share their text and timestamps, which looks like seeding but does not prove it. They are kept, unverified.
- The 5,000 km and 0 km defaults are removed. Stored values are kept but unverified, so the dashboard
  shows "Insufficient data" for all three vehicles until an administrator verifies them with evidence.

## 8. Frontend compatibility

Searched `src/` and the parent folder for database function calls and table writes.

| Operation | Callers in this app |
|---|---|
| `assign_booking`, `complete_trip_and_settle`, `complete_trip` | None |
| Payment confirmation, cash, fare, meter functions | None |
| Inventory, grounding, requisition, maintenance functions | None |
| Any table insert, update or delete | None |

The app signs users in and reads data. Its only form is the login form; its buttons open menus, refresh and
retry. So no button or screen calls a removed or changed function, and none needed changing. The dashboard
changes already made: verified-only maintenance, and rides counted separately from settled revenue. There
are **no screens** for dispatch, completion, cash, meter verification, stock or maintenance: after these
migrations those actions have no user interface until later prompts build one.

Partners connect only through the interfaces in [integration-architecture.md](integration-architecture.md).

Integrations that need another team:

| Team | Needed | State |
|---|---|---|
| 10 | Edge Function for payment confirmations | Database function ready; not connected |
| 10 | Booking created and cancelled, inbound | Not built |
| 10 | Final fare and trip status, outbound | Not built |
| 5 | Delivery of `trip.settlement.posted`, acknowledgement | Events are queued; no worker |
| 6 | Delivery of reorder requests, acknowledgement | Events are queued; no worker |

## 9. Tests, deployment and rollback

### Tests

| Where | Command | Result |
|---|---|---|
| **PostgreSQL 17.12**, local (embedded) | `npm run test:pg17` | 96 of 96 pass: chain, rollbacks, access, lifecycle, races, digital pause, rehearsal order, type contracts |
| PGlite (reports PostgreSQL **19.0**) and unit tests | `npm test` | 114 of 114 pass, including app logic |
| Supabase | none | **Not run.** Read-only inspection only |

Local tests use stand-ins for Supabase Auth and its roles. Not covered: Supabase Auth, PostgREST, hosted
ownership rules, applying files through Supabase tooling, load and partner calls.

### Deployment sequence and rollback

Order **11, 1, 2, 3, 10, 4, 5, 6, 7 with 8, 9**, rehearsed on a separate copy first. Steps, checks and
rollback order are in [deployment-rehearsal.md](deployment-rehearsal.md). Each step needs your approval.

| Rollback | Irreversible or not restored |
|---|---|
| 11 | Releases every hold. Changes to pause rows are lost. Refuses while cash conversions are recorded |
| 10 | Nothing |
| 9 | Table and data stay. Unsettled digital trips wait, even with a stored confirmation |
| 8 | Tables, column and type stay. Refuses while completed trips are unsettled. Reopens the chosen fare |
| 7 | Adjustment and reading tables stay; `fare_source_rules` is dropped, so any later change to it is lost |
| 6 | Column defaults, NOT NULL, and any zero turned into unknown are not restored; new columns stay |
| 5 | `request_id` column stays. Reopens direct stock edits and the low-stock bug |
| 4 | Schema exact. Reopens grounded-vehicle release |
| 3 | Schema exact for the live project. Reopens the access holes |
| 2 | Empty by design |
| 1 | Exact for the live project only; on a rebuilt database it installs the live version |

After rolling back 5, 6, 7, 8 or 9, the same migration **cannot simply be re-applied**, because the kept
tables or columns already exist.

## 10. Decisions

Confirmed by the owner: development environment; dedicated to Team 9; new GCash, Maya and card bookings
are paused until Team 10 confirmation is connected; the two existing digital bookings are held until payment
is confirmed.

**Open. None of these is assumed anywhere in the code.**

| # | Decision | Who |
|---|---|---|
| 1 | Which migrations are approved, and for which copy | Owner |
| 2 | City ride pricing and airport flat rates, and who calculates them | Owner, Team 10 |
| 3 | Meter tariffs | Owner |
| 4 | Fare tolerance (none today: amounts must match exactly) | Owner, Team 5 |
| 5 | Wallet top-up rules (no function exists); block drivers with unsettled cash trips? | Owner, Team 5 |
| 6 | Refunds and cancellation after payment | Owner, Teams 10 and 5 |
| 7 | Cash shortages and mistaken collection records | Owner |
| 8 | May one administrator both adjust a fare and record its cash? | Owner |
| 9 | Two-person meter verification: keep? | Owner |
| 10 | Cash conversion: administrator only, with an evidence reference (as proposed)? | Owner |
| 11 | Lapsed-document vehicles: `maintenance` or `inactive` | Owner |
| 12 | Receive stock without a purchase order (now: yes, with a note) | Owner |
| 13 | Ground a vehicle when a part is out of stock (now: no) | Owner |
| 14 | Who verifies maintenance data; opening stock movements | Owner |

Other known gaps: a vehicle is not covered by a one-open-trip index (assignment requires it to be
`available`, which an administrator can set by hand); driver eligibility checks ignore open trips; no
function returns a grounded vehicle to service; `bookings.status` stays `assigned` after completion;
concurrent low-stock issues of different parts from one supplier may create two draft orders; odometer
readings have no upper bound.
