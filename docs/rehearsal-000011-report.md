# Rehearsal report: migration 000011 (digital booking hold)

For the owner of Supabase project `oxxfdpaitbjzemsjakil`. Run on 3 December 2026 on a local, isolated copy.
**The live project was only read. Nothing was applied to it.**

## Verdict

**The migration behaved as reviewed. It is ready for your deployment decision, with one prerequisite still
open: a real backup of the live project, restored once.** No defect was found in the migration or rollback SQL.

| Before approving deployment, know that | |
|---|---|
| No live backup exists yet | The backup tested here was taken from the rebuilt copy, not from the live project |
| Every digital booking will stay held | With 000011 alone there is no way to confirm a payment |
| Cash conversion has no screen | The app does not call it; an administrator needs an authenticated API call. The SQL Editor cannot do it, because it has no signed-in user |
| The app was not run against the copy | Check the dashboard after applying |
| Hosted Supabase is still untested | See limitations |

## What was run

| File | SHA-256 |
|---|---|
| `20261203000011_pause_digital_dispatch.sql` | `1c8f6ed578e42038e16e80ed0cbb12d44b87e9debcf96daabb3fc6517ec865f9` |
| `20261203000011_pause_digital_dispatch_rollback.sql` | `31f7072276deaafd5970fade615795e6e35e58648c309f320f0eaeb65798ae6b` |

The migration was run unmodified with `psql` as `postgres`; its checksum inside the database container matched.

**Copy:** a separate local Supabase stack (Postgres 17.6, Auth, REST API, gateway), with its own name and
ports. **No other migration was applied to it.** Two exceptions, both outside the copy's schema history:

- Release by payment confirmation needs 000007 to 000009. It was tested only in the automated suite, which
  builds throwaway databases and applies all migrations to them.
- The metered-fare check created two stand-in tables on the copy inside transactions that were rolled back.

## Backup and restoration

The database password was not used, so the live project was not dumped. The copy was built from read-only
queries.

| Step | Result |
|---|---|
| Export of live definitions and rows | 27 tables, 12 functions, 73 rows including 4 account IDs |
| Masking, done inside the query | Names, emails, phones, licence and document numbers, payout account details, plates, addresses, notes, place labels; coordinates removed |
| Secrets | No password hash, token, key or `.env` value copied. Local demo keys only |
| Copy against live | Identical in all 12 categories (columns, constraints, indexes, enums, functions, triggers, row security, policies, table, function, schema and default grants) and all rows |
| `pg_dump` of the copy | 121,825 bytes, SHA-256 `4da2e83a31549df5b164c217a9c813d6bef5072d0718f60c8ab15af3257ea07b` |
| Restore into a blank stack after destroying the first | Identical to live again (repeated three times) |

**The first restore failed.** My backup script wrote the sign-up trigger on `auth.users` without its schema
name. The restore rolled back completely; the script was fixed and the whole cycle repeated. This matters for
the live backup too: that trigger sits outside the `public` schema, and a dump of `public` alone omits it.

## SQL verification

| Check | Result |
|---|---|
| Pre-check | 0 open digital trips, 2 digital bookings, no name collisions |
| Apply | `COMMIT`, no errors |
| Checklist query (`deployment-rehearsal.md`) | `ok = t` |
| Self-undoing check (`digital-booking-hold.md`) | `ERROR: Booking is on hold…`, then `ROLLBACK`; 0 trips |
| Catalog | Only additions: 2 tables, 4 functions, 2 triggers, 2 policies and their columns, constraints, indexes and grants. Nothing existing removed or changed |
| Data | All existing rows identical; 3 pause rows (gcash, maya, card) |

## Behaviour results on the copy: 99 of 99

Real Auth sign-ins and the real REST/RPC layer.

| Area | Result |
|---|---|
| `200071a2` (card, ₱350) and `5aa2833f` (GCash, ₱1,250): assignment | Refused for dispatcher and administrator by the hold; store keeper, auditor, inactive administrator, anonymous and server key by authorization; direct inserts, including by `postgres`, refused |
| Same bookings: settlement | A trip was forced in with the trigger disabled, then removed. Settlement refused for everyone, including a direct `postgres` insert; wallets, ledger and outbox unchanged |
| Same bookings afterwards | Rows identical |
| New GCash, Maya, card bookings | Stored, including through the demo simulator; assignment refused |
| Cash booking | Assigned and settled with one commission debit; moving its trip onto a held booking refused |
| Unauthorized conversion | Dispatcher, store keeper, auditor, inactive administrator, anonymous, server key refused |
| Conversion bypass attempts | Missing reason or evidence, unknown or cash or assigned booking, writing the record or lifting the pause over REST, editing the payment method: all refused or changed no row |
| Administrator conversion | Records original method, evidence and actor; repeat is a no-op; then assigned as cash and settled once |
| 20 simultaneous assignments of the two bookings | All held |
| 8 simultaneous assignments of one cash booking | Exactly one trip |
| 25 races, conversion against assignment | 7 got a cash trip, 18 were refused first; **no digital trip** |
| Assignment during an uncommitted conversion | Waited, then created a cash trip |
| 15 simultaneous double conversions | One record and one log each |
| Metered taxi | An unconfirmed quoted booking is held. With stand-ins, a confirmation equal to the quote does **not** release it; the same confirmation does release a quoted service (control) |
| Apply during a pending digital insert | Waited, then refused to run and left nothing behind |
| Digital insert arriving during apply | Waited, then refused by the new rule |

An earlier run scored 95 of 97. My test expected row security to refuse an administrator's direct insert of a
held trip, but the hold trigger refuses it first. I corrected the expectation, added a check that row security
alone refuses the same insert for a cash booking, and reran from a fresh restore.

## Duplicate payment confirmation

**Not possible on the copy:** the confirmation function arrives with 000009. Evidence comes from the automated
suite on local PostgreSQL 17.12, with all migrations and stand-ins for Supabase Auth:

| Run | Result |
|---|---|
| `npm run test:pg17` (includes confirmation and concurrency tests) | 96 of 96 |
| `tests/digitalPause.test.ts` alone | 14 of 14 |

Repeated and simultaneous confirmations produced one confirmation, one settlement and one ledger entry.

## Rollback

| Check | Result |
|---|---|
| With 42 test conversions recorded | Refused; nothing removed; hold still enforced |
| After exporting and deleting them (copy only) | Succeeded |
| Schema, grants, policies | Identical to live |
| Clean cycle (apply, roll back, no test activity) | Schema and all rows identical to live |
| Booking rows | Untouched |
| Re-apply | Works |

### What rollback reopens (observed)

| Vulnerability | Observed on the copy |
|---|---|
| Unpaid digital bookings can be assigned | Both existing bookings were assigned |
| Driver credited without payment | `200071a2` settled at ₱350: driver balance ₱2,500.00 → ₱2,797.50 |
| Caller chooses the fare (old function) | `5aa2833f`, quoted ₱1,250, settled at ₱12,500: balance ₱2,500.00 → ₱13,125.00 |
| Team 5 is told to post it | One outbox event per settlement |
| Audited cash conversion disappears | Function gone |
| Conversion history leaves the database | Converted bookings stay `cash`; the record survives only in your export |

The caller-chosen fare is open on the live project today and **stays open for cash trips after 000011**, until
000008.

## Remaining limitations

- Not hosted Supabase: no SQL Editor, hosted roles or network. The copy runs Postgres 17.6; live reports 17.12.
- The copy was rebuilt from catalog queries. It matched in every category compared; storage, vault, project
  settings and Auth configuration were not copied or compared.
- Test accounts were new local users; the four real accounts cannot sign in on the copy.
- No Team 10 backend exists, so no real confirmation was received.
- One driver can still be given two open trips until 000010 (confirmed on the copy).
- Database owners can still disable the rule; server-key holders can record confirmations once 000009 exists.

## Before deployment

1. Take a schema and data dump of the live project, including the `auth.users` trigger, and restore it once.
2. Confirm nobody is assigning trips, and repeat the pre-check.
3. Verify the file checksum above.
4. Apply, run both SQL checks, confirm the two bookings are unchanged and the dashboard loads.
5. Your written approval naming the project and file. **This rehearsal is not that approval.**

## Evidence

In `TNVS team 9\rehearsal-000011\`, outside the repository: `backup\` (the dump, and the failed first one),
`export\` (masked live export), `scripts\` and `results\` (outputs per step).
