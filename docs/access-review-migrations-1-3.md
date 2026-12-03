# Access review: migrations 000001 and 000003

For the project owner. Team 9 has its own Supabase project; no other team uses this database. Current
privileges were read from the live project on 2026-12-03. **Neither migration is applied.**

Letters: A administrator, D dispatcher, S store keeper, F fleet auditor.

## Migration 000001

| Object | Now | Proposed | `service_role` | Reversible |
|---|---|---|---|---|
| `handle_new_auth_user()` body | Inactive dispatcher; role metadata ignored | Same; blank name uses the email prefix | n/a | Yes (this project) |
| Its `search_path` | `public` | Empty | n/a | Yes |
| Its execute privilege | Everyone | Owner only | **Loses execute** | Yes |
| Trigger on `auth.users` | Present | Unchanged | n/a | n/a |

A trigger fires without the caller holding execute, so user creation by the dashboard, the Auth admin API or
server code keeps working.

## Migration 000003: tables

| Role | Now (all 27 tables) | Proposed |
|---|---|---|
| `anon` | TRUNCATE, REFERENCES, TRIGGER, MAINTAIN | Nothing |
| `authenticated`, 12 tables ¹ | All privileges | SELECT |
| `authenticated`, `profiles` | All | SELECT, UPDATE |
| `authenticated`, 14 other tables ² | All | SELECT, INSERT, UPDATE, DELETE |
| `service_role` | TRUNCATE, REFERENCES, TRIGGER, MAINTAIN | **Unchanged** |

¹ `activity_logs`, `bookings`, `driver_wallets`, `integration_logs`, `report_exports`, `role_permissions`,
`stock_movements`, `trip_settlements`, `trip_status_events`, `trips`, `vehicle_odometer_logs`,
`wallet_transactions`.
² `drivers`, `driver_documents`, `driver_payout_accounts`, `vehicles`, `vehicle_documents`,
`vehicle_maintenance_records`, `fare_split_rules`, `fuel_logs`, `suppliers`, `inventory_items`,
`maintenance_requisitions`, `requisition_items`, `purchase_orders`, `purchase_order_items`.

`service_role` can neither read nor write any table today. It keeps TRUNCATE, which neither migration removes.

## Migration 000003: schema and default privileges

| Item | Now | Proposed | `service_role` |
|---|---|---|---|
| `public` schema privileges | Unchanged by these migrations | Unchanged | Unchanged |
| Future tables created by `postgres`: `anon` | TRUNCATE, REFERENCES, TRIGGER, MAINTAIN | Nothing | |
| Future tables: `authenticated` | All | SELECT, INSERT, UPDATE, DELETE | |
| Future tables: `service_role` | TRUNCATE, REFERENCES, TRIGGER, MAINTAIN | Unchanged | Unchanged |
| Future sequences and functions | | Unchanged | Unchanged |
| Defaults of `supabase_admin` | Broad | Unchanged | Unchanged |

**Gap that remains:** PostgreSQL still gives everyone execute on any **new** function. Each migration must
revoke it, as these do.

## Migration 000003: row-level policies

| Table (read unless said) | Now | Proposed |
|---|---|---|
| drivers, driver and vehicle documents, bookings, trips, trip events | A D S F | A D F |
| drivers, vehicles: **write** | A D | A |
| maintenance records: **write** | A S | A |
| wallets | A D | A |
| settlements | A D | A; D own only |
| fare split rules | A D S F | A |
| inventory, movements, suppliers, purchase orders and items | A D S F | A S F |

`service_role` bypasses policies, so these do not affect it.

## Functions and server-key dependency matrix

Observed use since the project was created: **no function call through the API**, and no request with a secret
or `service_role` key. The only `service_role` activity is the platform creating and deleting users. This
repository has no server code. The server column therefore matters only for Edge Functions Team 9 writes later.

| Function | Server can execute now | After 000001/000003 | What a server call gets today | Impact | Replacement contract |
|---|---|---|---|---|---|
| `driver_is_dispatch_eligible` | Yes | No | A real answer | No current caller | None |
| `vehicle_is_dispatch_eligible` | Yes | No | A real answer | No current caller | None |
| `current_team9_role`, `has_team9_role` | Yes | No | null / false | Error instead of an empty answer | None needed |
| `advance_trip_status`, `simulate_team10_booking` | Yes | No | "Not authorized" | None | None needed |
| `handle_new_auth_user`, `set_updated_at` | Yes | No | Trigger functions; not callable usefully | None | None needed |
| `assign_booking`, `complete_trip_and_settle`, `issue_requisition_stock`, `ground_vehicle_with_requisition` | No | No | | None | |
| `record_team10_payment_confirmation` (000009) | Not yet present | `service_role` only | | New | It is the contract for Team 10 |
| Auth admin API (user management) | Yes | Yes | | None: it does not use `public` privileges | |

A local test confirms exactly the eight functions above lose server execute, no table privilege of
`service_role` changes, and both rollbacks restore them (`tests/serviceRole.test.ts`).

**Granting execute back would not be enough** for the two eligibility functions: 000003 also adds a Team 9
role check inside them, so a server caller would silently receive `false`. An earlier document said an
explicit grant would restore access. That was incomplete.

## Reversibility

000003's rollback restores table privileges, default privileges, policies and their names, function grants,
bodies and `search_path` (tested locally). 000001's restores the function as observed on this project. Neither
undoes data written meanwhile. 000003 cannot be rolled back while 000004 to 000009 are applied.

## Transition

No external consumer has to be preserved, and no broad grant is needed.

1. Apply 000011 first. It changes no existing privilege.
2. Before 000001, confirm no Team 9 script or function outside this repository uses a server key.
3. Apply 000001, then 000003. Watch the database log for "permission denied".
4. If a future Edge Function needs eligibility, add a separate function for that purpose, executable by
   `service_role` only.
5. Never give a partner team a key or table access; see [integration-architecture.md](integration-architecture.md).
