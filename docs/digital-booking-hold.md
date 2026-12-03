# Migration 000011 (digital booking hold): final review

For the project owner. **Not applied.** Evidence is from local PostgreSQL only; **nothing was tested on hosted
Supabase**. Live state was read on 2026-12-03.

Files: `supabase/migrations/20261203000011_pause_digital_dispatch.sql` and its file in `supabase/rollback/`.

## The two existing bookings

| ID start | Method | Service | Quoted | Status | Trip, settlement, wallet entry | Payment record |
|---|---|---|---|---|---|---|
| `5aa2833f` | GCash | Airport transfer | ₱1,250.00 | `queued` | None | None |
| `200071a2` | Card | City ride | ₱350.00 | `new` | None | None |

**Until 000011 is applied, an administrator or dispatcher can still assign either one and settle it with the old
function, crediting the driver without payment.** Do not assign them.

## SQL review

| Requirement | Result |
|---|---|
| Both existing bookings protected | Yes. Every non-cash booking is held, whenever it was created |
| New unconfirmed digital bookings not assigned | Yes, all three methods |
| Direct RPC calls cannot bypass | Yes. The rule is on the tables, so every function that creates a trip or settlement meets it |
| No driver credit without payment | Settlement of an unconfirmed digital trip is refused and rolls back whole. After 000008 it also requires the received amount to equal the authoritative fare |
| Confirmation needs a trusted caller | `record_team10_payment_confirmation` (000009) is executable by `service_role` only |
| Amount matches the authoritative fare | At assignment: equals the quote, and only where the quote is the fare. At settlement: equals the authoritative fare |
| Cash conversion controlled | Active administrator, reason and evidence reference; unassigned, unconfirmed bookings only |
| No digital settlement after conversion | The booking is cash, so a confirmation is refused, in either race order |
| Duplicate confirmation | One confirmation, one ledger entry, one settlement |
| Existing records preserved | Applying writes to no booking, trip, wallet or settlement row |
| Booking creation not blocked | Yes: digital bookings are still stored |

### Defects found in this review, now fixed

1. Direct database connections and server code skipped the hold. That exemption existed only for the shared
   database that does not exist.
2. A digital **metered** booking was released by a confirmation of its quote, though no fare exists before the
   ride. An earlier document said the opposite.
3. A digital trip could be inserted between the pre-check and the triggers. The table is now locked first.
4. Moving an existing trip onto a held booking was not covered.

Migration 000009 also changed: it re-reads the booking under lock, so a confirmation cannot land on a booking
just converted to cash.

## What a direct database connection can and cannot do

"Direct" means the SQL editor, the database password, or the management API, all acting as `postgres`.

| Action | Outcome |
|---|---|
| Insert a trip for a held booking, or move a trip onto one | **Refused** |
| Insert a settlement for an unconfirmed digital trip | **Refused** |
| Disable or drop the triggers or functions | Possible. Removes the rule |
| Delete pause rows or set `lifted_at` | Possible. Releases bookings |
| Insert a payment confirmation by hand | Possible (after 000009). Releases and allows settlement |
| Change `bookings.payment_method` without a conversion record | Possible |
| Change wallet balances or add ledger entries directly | Possible. **The hold does not guard wallets** |

Database rules cannot restrain their owner. Control who has this access.

Signed-in users can do none of the above: no write policy on trips, bookings, wallets, ledger or settlements,
and no privileges on the new tables beyond reading. `service_role` has no table privileges, but **whoever holds
a server key can record a confirmation**, which releases a booking and permits a credit.

## Test evidence

Local embedded **PostgreSQL 17.12**: `npm run test:pg17`, **96 of 96 pass** (all migrations).
Tests: `tests/digitalPause.test.ts`, `tests/concurrency/integrity.concurrency.ts`, `tests/rollback.test.ts`.

| Case | Result |
|---|---|
| Existing GCash booking (₱1,250 airport, queued) | Held; unchanged |
| Existing card booking (₱350 city ride) | Held; unchanged |
| New GCash, new Maya, new card | Stored; assignment refused |
| Cash booking | Assigned and settled |
| Unauthorized assignment | Store keeper, auditor, anonymous and direct inserts refused |
| Unauthorized settlement | All refused; wallet, ledger and events unchanged |
| Administrator cash conversion | Works with reason and evidence; other roles and server refused |
| Invalid amount | Negative, three decimals, empty and non-PHP rejected; wrong amount stored but stays held |
| Duplicate confirmation | Before assignment, before completion, after settlement, and two at once: one credit |
| Confirmation after cash conversion | Refused before assignment, after completion, after cash settlement |
| Conversion racing a confirmation | Exactly one wins, both orders |
| Assignment waiting on a conversion | Creates a cash trip |
| Rollback | See below |

Local tests use stand-ins for Supabase Auth and roles. Not covered: hosted triggers and ownership, Supabase
Auth, PostgREST, and the Team 10 backend (it does not exist).

## Rollback review

| Item | Result |
|---|---|
| Schema | Restored exactly (tested) |
| Booking and payment rows | Untouched |
| **Effect** | **Reopens the exposure**: a test shows the old function crediting a driver with no confirmation |
| With cash conversions recorded | Refuses, and the hold stays. Export `booking_payment_conversions` and decide about those records first |
| Lost on rollback | Pause rows, including any `lifted_at` |
| Order | Independent of the other migrations; if all are rolled back, do it last |
| Re-apply | Possible |

## Release

| Route | Who |
|---|---|
| Confirmation of exactly the quoted amount (needs 000008, 000009 and a Team 10 backend) | Server |
| `convert_booking_to_cash(booking, reason, evidence reference)` | Administrator |

Lift a method only after 000008, 000009 and the tested Team 10 path:
`update public.dispatch_payment_pauses set lifted_at = now() where payment_method = 'gcash';`
Bookings stored before that moment stay held. Nothing in the database stops an earlier lift.

## Remaining risks

| Risk | Note |
|---|---|
| Exposure is open until applied | Procedural control only |
| Never run on hosted Supabase | Verify right after applying |
| Owner access and server keys | Above |
| Conversion rests on one administrator and a free-text reference | The same person may record the cash. Owner decision |
| An administrator can adjust a fare to match a wrong payment | Audited, not prevented |
| Wrong amount confirmed first | Booking stays held; no correction function |
| Abandoned held booking | No cancel or expiry function |
| Digital metered taxi | Never released by prepayment |
| Late confirmation after conversion | Refused and **not recorded**; the future backend must log it and a refund rule is needed |
| Dashboard | Held bookings are not labelled |
| Before 000008 | The old cash settlement still takes the fare from the caller |

No driver or vehicle is tied up by a held booking.

## Deployment prerequisites (000011 alone)

1. Your written approval naming project `oxxfdpaitbjzemsjakil` and this file.
2. A schema and data dump, stored outside the repository, **restored once** elsewhere and compared.
3. Preferably a rehearsal on a separate project or branch.
4. Nobody assigning trips while it runs.
5. Pre-check (read-only) still true: no open digital trip; the only digital bookings are the two above; none of
   the new names exists. All true on 2026-12-03 (0 trips, 0 wallet entries).
6. Choose the tool. SQL Editor leaves no migration history. With `db push`, applying 000011 first means later
   files need the out-of-order option.
7. Run the file, then the `000011` check in [deployment-rehearsal.md](deployment-rehearsal.md).
8. Behaviour check that changes nothing, in the SQL Editor. It must fail with "on hold":

```sql
begin;
insert into public.trips (booking_id, driver_id, vehicle_id, payment_method)
select b.id, (select id from public.drivers limit 1), (select id from public.vehicles limit 1), b.payment_method
from public.bookings b where b.payment_method <> 'cash' limit 1;
rollback;
```

9. Confirm both bookings are unchanged and the dashboard loads.

No app change is needed first: the app creates no trips and does not read the new tables.
