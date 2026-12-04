# Hirna Fleet & Dispatch (Team 9)

TNVS Operations and Driver Management frontend. Read [CLAUDE.md](CLAUDE.md) for stack, rules and scope.

## Run locally (mock mode, the default)

```sh
npm install
npm run dev
```

Open the printed URL and pick a demo role. No Supabase project, key or `.env` file is needed.

In mock mode:

- A **DEMO MODE** badge is shown on every screen.
- All records are fictional (`src/app/backend/mock/`).
- Drivers and vehicles can be browsed and, as administrator, changed. Bookings and trips can be worked
  by the administrator and the dispatcher. The administrator can see fictional driver wallets, change the
  share rates, and simulate payment events, settlements and their reversals, and top-ups and their corrections. The other modules are read-only or not built.
- The Supabase client module is never loaded, and the Supabase URL and key are blanked out of the app.
- Demo sign-in is not security. Anyone can pick any role, and every rule below runs in the browser only.

### Dispatch and trips (mock mode)

| Screen | Path |
|---|---|
| Dispatch board: unassigned, active, cancelled and expired | `/dispatch` |
| Booking details and assignment | `/dispatch/bookings/:id` |
| Trip details, status changes and event history | `/dispatch/trips/:id` |
| Completed, cancelled and no-show trips | `/dispatch/history` |

- Assignment rechecks driver eligibility, vehicle compliance, vehicle status and open trips when it is
  saved. A driver or vehicle holds at most one open trip.
- Statuses advance one step at a time: assigned, driver en route, arrived, passenger on board, in
  progress, completed.
- Cancellation and no-show are possible only before the passenger boards and need a reason. The booking
  becomes cancelled.
- Completion needs an end odometer reading that is not below the starting one. A trip saved without a
  starting reading is checked against the vehicle's reading, and the event records that it was unavailable.
- A released vehicle without current, verified documents goes to maintenance.
- There is no completed booking status: a completed trip's booking stays assigned.
- A driver or vehicle that stops meeting a requirement during a trip raises a review warning. The trip is
  not changed.
- The quoted fare is shown read-only. No passenger name, contact detail or reference is stored.

### Driver Wallet & Earnings (mock mode, simulated)

| Screen | Path |
|---|---|
| Wallet overview: balances, simulated earnings and ledger | `/wallet` |
| Settlement monitor: payment events, settlement and outbox per completed trip | `/wallet/settlements` |
| Prepaid-load top-ups and their corrections: list and entry | `/wallet/top-ups` |
| Share rates and their history | `/wallet/rates` |

Only the **Fleet Administrator** may open these screens or call the wallet repository. There is no driver
portal: drivers are records and cannot sign in. No money is moved, and nothing here is production financial
processing.

**Balances.** Every driver has one wallet with two separate balances, which are never merged:

- **Earned Payout Balance:** for money owed to the driver from settled GCash, card or Maya trips. Only a reversal can
  take it below zero (see Reversals below).
- **Prepaid Load Balance:** for load kept with the platform, from which the platform fee of cash trips is
  taken at settlement. It is never below zero.

New demo data holds **fictional opening balances** only. They are not trip earnings, top-ups, corrections or settlements, and cannot be reversed.
They are given once, when the demo records are created or upgraded, to seeded demo
drivers who meet the existing eligibility rule on that Manila date:

| Driver | Earned | Load |
|---|---|---|
| Eligible seeded demo driver | ₱2,500.00 | ₱800.00 |
| `demo-driver-6`, if eligible | ₱2,500.00 | ₱20.00 |
| Any other driver, and every driver added later | ₱0.00 | ₱0.00 |

The date used and the drivers who received a balance are saved with the records and never recalculated.
Balances are whole centavos, and each must equal its ledger entries or the records are refused as damaged.

**Share rates.** The driver's share starts at 85% for City Ride, Airport Transfer, Intercity and Parcel
Delivery, and 95% for Metered Taxi. The administrator can change a rate. The old one is closed and kept in
the history. Assigning a trip saves the rate current at that moment with the trip, and later changes do not
reach it. Trips saved before version 3 have no rate, and none is filled in, so they can never be settled.

**Completed is not settled.** Completing a trip ends the ride and posts nothing. Settling takes two separate
actions by the administrator in the settlement monitor. Nothing runs by itself or is retried automatically.

1. **Simulate Payment Event** records the event Team 10 would send. It changes no balance, and never settles.
   - Cash trips: `payment.cash_collected`. This event type is **provisional, awaiting Team 10 contract
     approval**, and exists in mock mode only.
   - Digital trips: `payment.confirmed`, for `demo-booking-10` only.
2. **Settle trip** posts, in one transaction, the settlement, the ledger entry, the new balance and one queued
   `trip.settlement.posted` event for Team 5. All of them are saved, or none.

| State | Meaning |
|---|---|
| Awaiting payment event | Completed, and no payment event is recorded |
| Ready to settle | The event is recorded |
| Insufficient prepaid load | The event is recorded and kept, but the load does not cover the fee of a cash trip. Nothing else is posted. The administrator can retry |
| Awaiting verified fare | Metered Taxi, which needs a verified meter reading that cannot be entered yet, or an unusable fare |
| Cannot be settled | No linked booking or no saved rate. Nothing is reconstructed |
| Settled (simulated) | Posted, and never changed or settled again. A reversal is recorded beside it, and the list then also says Partly reversed or Fully reversed |

**Amounts.** The fare is the booking's and the rate is the one saved at assignment; no amount can be typed. The
driver share is rounded to the centavo, half up, and the platform fee is the rest, so the two always add up to
the fare. A fare with more than two decimals, or above the ₱9,999,999,999.99 that the database column holds, is
unusable. Examples at 85%:

| Trip | Fare | Driver share | Platform fee | Effect |
|---|---|---|---|---|
| `demo-booking-10`, GCash | ₱280.00 | ₱238.00 | ₱42.00 | Earned Payout Balance +₱238.00 |
| `demo-booking-5`, cash | ₱180.00 | ₱153.00 | ₱27.00 | Prepaid Load Balance −₱27.00 |
| `demo-booking-4`, cash, `demo-driver-6` | ₱160.00 | ₱136.00 | ₱24.00 | Blocked: the load is ₱20.00 |

- On a cash trip the driver already holds the cash, so the share is shown as earned but is in no balance.
- If the amount to credit or deduct is zero, no ledger entry is written. The settlement and the Team 5 event
  still carry the exact amounts.
- A driver who is suspended or made inactive after the ride can still be settled for.

**Top-ups** add to a driver's Prepaid Load Balance. They are simulated: no payment is received, and Team 5 is not
told.

- From ₱1.00 to ₱50,000.00 each, in whole centavos. There is no limit per day or in total.
- Every driver on record can be topped up, whatever their status. A top-up changes no driver or vehicle status, makes
  nobody eligible for dispatch, and leaves the Earned Payout Balance alone.
- A reason is required. An external reference is optional and can be used once per driver; spacing around and between
  words, and letter case, make no difference.
- The top-up (with its transaction ID, time and the role that recorded it), one ledger entry and the new balance are
  saved in one transaction. They cannot be edited or deleted; a mistake is put right by a correction (below).
- The form keeps one request ID until the top-up is recorded, so double clicks and retries record it once. If another
  top-up of the driver was recorded since the screen was loaded, the administrator has to look at it and confirm again.
- A cash trip that was blocked for insufficient load is not settled by a top-up. The administrator retries it.

**Corrections** put right a top-up that was recorded wrongly. They are simulated, like the top-up, and recorded by the
administrator after selecting it in the list. Nothing else can be corrected: no opening balance, settlement, payment event
or correction, and there is no adjustment without a top-up.

- The top-up and its ledger entry stay as they are. A correction adds load or takes it away with an entry of its own, and
  names the top-up and the earlier corrections of it. A wrong correction is put right by another one.
- A correction can be partial or full, from ₱0.01. Together, the corrections of one top-up may take away at most its
  original amount and add at most its original amount, and may not raise it above ₱50,000.00:

  | Original top-up | Lowest after corrections | Highest after corrections |
  |---|---|---|
  | ₱1,000.00 | ₱0.00 | ₱2,000.00 |
  | ₱30,000.00 | ₱0.00 | ₱50,000.00 |
  | ₱50,000.00 | ₱0.00 | ₱50,000.00 |

- A correction never takes more than the driver's current Prepaid Load Balance. One that is too large is refused in full, not
  made smaller. It may leave too little load for a cash trip, which then waits like any other.
- A reason and an issue reference are required. The issue reference names the mistake and can be used once per driver, also
  after the correction was undone; spacing around and between words, and letter case, make no difference. Corrections and
  reversals share these references: one that a reversal of the driver has is refused here, and the other way round.
- Double clicks, retries and screens that are out of date are handled as for top-ups. If the computer's clock shows a time
  before the top-up or its last correction, the correction is refused.
- The correction, its ledger entry, the new balance and one queued `wallet.adjustment.posted` event for Team 5 are saved in
  one transaction. This event type is **provisional, awaiting Team 5 contract approval**, exists in mock mode only and is
  never sent. It leaves out the reason and the issue reference, and says that Team 5 was not told of the top-up.

**Reversals** put right a settlement, or part of it. They are simulated and recorded by the administrator after selecting a
settled trip in the settlement monitor. No passenger is refunded, no money moves, and Team 10 is not told.

- The settlement, its ledger entry and its Team 5 event stay as they are. A reversal adds an entry of its own, and names the
  settlement and the earlier reversals of it. A reversal cannot be reversed or undone.
- Only the amount of the fare is entered, from ₱0.01 up to what was not reversed yet, or all of that. One that is too large is
  refused in full. A fully reversed trip can be neither reversed nor settled again.
- The driver share and platform fee of the amount are worked out from the posted amounts, not from the rate. The share of
  everything reversed so far is rounded to the centavo, half up, and this reversal gets the difference to the one before, so
  that the parts always add up to the settlement. The fee is the rest.
- The trip, booking, driver, payment event, ledger entry and Team 5 event of the settlement are checked again when a reversal
  is saved. If one is missing or differs, it is refused. The driver can have any status.

| | Digital trip (GCash, card, Maya) | Cash trip |
|---|---|---|
| Driver share | Taken back from the Earned Payout Balance | For information only: the driver keeps the cash |
| Platform fee | Reported in the Team 5 event only | Given back to the Prepaid Load Balance, never more than was taken |
| Other balance | Prepaid Load Balance not touched | Earned Payout Balance not touched |

| Trip | Reversed | Driver share | Platform fee | Balance |
|---|---|---|---|---|
| `demo-booking-10`, GCash, ₱280.00 | ₱100.00, then ₱33.33, then ₱146.67 | ₱85.00, ₱28.33, ₱124.67 | ₱15.00, ₱5.00, ₱22.00 | Earned ₱2,738.00 → ₱2,653.00 → ₱2,624.67 → ₱2,500.00 |
| `demo-booking-5`, cash, ₱180.00 | ₱50.00, then ₱50.01, then ₱79.99 | ₱42.50, ₱42.51, ₱67.99 | ₱7.50, ₱7.50, ₱12.00 | Load ₱773.00 → ₱780.50 → ₱788.00 → ₱800.00 |

- If a reversal changes no balance, such as ₱0.01 of a cash trip, no ledger entry is written. The reversal and its event
  still carry the exact amounts.
- **A negative Earned Payout Balance** is possible only through a reversal. The wallet then shows the negative amount and
  **Payouts blocked**. Later earned credits first reduce it, and the prepaid load is never used for it. Payouts are not built,
  so nothing yet takes earned money out, and no reversal can lead there in this demo: one never takes more than its settlement added.
- A reason and an issue reference are required. The reference can be used once per driver, in corrections and reversals
  together, and each partial reversal needs its own.
- Double clicks and retries are recorded once. If another reversal or correction of the driver was recorded since the screen
  was loaded, the administrator has to look at it and confirm again. If the computer's clock shows a time before the
  settlement or its last reversal, the reversal is refused.
- The reversal, its ledger entry, the new balance and one queued `trip.settlement.reversed` event for Team 5 are saved in one
  transaction. This event type is **provisional, awaiting Team 5 contract approval**, exists in mock mode only and is never
  sent. It leaves out the reason, the issue reference and the request ID.
- **Remaining risk.** The same mistake can still be put right twice under two different references. The app cannot know that
  they mean one mistake, and does not compare amounts. It shows the other corrections and reversals of the driver beside
  both forms, so the administrator has to check them.

**Payment events** are checked field by field. An unknown booking, a trip that is not completed, another payment
method, or an amount that differs from the fare is refused and nothing is saved. Repeating an event changes
nothing; using its key or payment reference with other content is refused.

**Order of times.** An event cannot be recorded before the payment happened, and a trip cannot be settled before its
event was recorded; the same moment is allowed. If the computer's clock went back, settling is refused until it is
right. Saved records that break this order are reported as damaged and are never corrected.

**Order of the ledger and the events.** Entries and events count in the order in which they are stored, not by their times,
which can be equal. An opening balance has to be the first entry of its driver and balance; drivers without one start at zero.
The entry of a reversal has to stand after the entry that it reverses: the credit of a digital trip, or the
commission debit of a cash trip. The entry of a correction has to stand after the entry of its top-up. Among the events,
`trip.settlement.posted` has to stand after the payment event that it was settled with (`payment.confirmed` or
`payment.cash_collected`), and `trip.settlement.reversed` after the `trip.settlement.posted` that it refers to. Saved records that
break this are reported as damaged too, also if every amount and balance adds up, and are never sorted.

**What cannot change.** Ledger entries, payment events, settlements, queued events, top-ups, corrections and reversals are only ever added. Once
a booking has a trip, its fare, currency, payment method, service type and payment confirmation are fixed, and so
are the trip's ID, booking, driver, vehicle, assignment time, rate and, once set, completion time. A completed,
cancelled or no-show trip keeps its status. Records that do not agree with each other are refused as damaged.

| Figure | In this demo |
|---|---|
| Quoted fare | The booking's quote, where a booking is linked. Used as the fare when the trip is settled |
| Collected payment | None. A simulated event and the mock confirmation on `demo-booking-10` are not payments |
| Driver share, platform fee, settled earnings | Simulated, from settled trips only. The wallet shows the original, the reversed and the net driver share |

**Missing:** real cash collection and payment confirmation, meter readings, fare adjustments, real top-up payments,
adjustments without a top-up, passenger refunds, reversing a reversal, payouts, and delivery of the queued events.

**Team 5 dependencies** (not connected): delivery of `trip.settlement.posted`, which stays queued here, the contracts for
`wallet.adjustment.posted` and `trip.settlement.reversed`, `driver.payout.requested`, the acknowledgement format, the payout process and reconciliation. See
[docs/integration-architecture.md](docs/integration-architecture.md).

### Dashboard figures (mock mode)

- **Dispatch monitoring** counts the saved bookings and trips, of any date, with the same definitions as
  the dispatch board: unassigned is new or queued; active is assigned through in progress; completed,
  cancelled and no-show are trip statuses.
- **Completed rides** charts saved completed trips by their Manila completion date. Completed trips with no
  completion date, such as the starting history and migrated records, are counted but never charted.
- **Gross revenue is not shown**: settlements in demo mode are simulated, so no fare is really received.
- **Today's bookings** counts bookings of any status requested today, so it differs from unassigned.
- Low stock, integration events and predictive insights for parts still use fixed sample data.

### Mock payment confirmation

Digital (GCash, Maya, card) bookings stay on hold until confirmed, and **nothing in the app can release
one**. The simulated payment event comes after the ride and releases nothing. One booking, `demo-booking-10`, carries a mock confirmation written into the seed data so that a
confirmed digital booking can be shown. No payment was made, received or verified, and nothing talks to
Team 10. There is no cash conversion.

### Demo records

Drivers, vehicles, bookings, trips, trip events, wallets, ledger entries, share rates, payment events,
settlements, top-ups, corrections and reversals are one document with `schemaVersion` 7, in this browser's IndexedDB (database `hirna.demo`,
opened at database version 5, store `documents`, key `records`). Do
not enter real personal or vehicle data: anyone using the browser can read and edit it. Only the demo sign-in
and the idle timer use localStorage.

- **Changes** go through `store.update` in `mock/storage.ts`: the records are read, changed, checked and saved
  in one database transaction, so two tabs of the same browser profile cannot overwrite each other's saved
  changes. Success is reported after the commit.
- **No fallback.** If IndexedDB is missing, blocked or full, the app says so and saves nothing elsewhere.
- Screens do not refresh on their own. A driver or vehicle form saves the whole record, so a form left open in
  one tab still replaces a newer edit of the same record made in another.
- Seed records are written only when there are none. Their dates are set on that day.
- **Version 1 and 2 data** was kept in localStorage under `hirna.demo.records`. It is upgraded on first use and
  **never changed or removed there**.
- **Version 3 to 6 data** is upgraded in place on first use. Empty lists are added, for events and settlements
  (version 3), for top-ups (3 and 4), for corrections (3 to 5) and for reversals (all four), and no record changes. Data that
  already has a list its version did not have is reported as damaged.
- Every upgrade saves an exact copy of the old text (`records.v1-1`, and so on up to `records.v6-1`) and the new
  records in one transaction, so there is never one without the other. A failed upgrade changes nothing and is
  tried again on next use. No booking link, time, reading, event, rate, settlement, top-up, correction or reversal is invented for existing
  trips. Six starting bookings are added to version 1 data, and the mock-confirmed booking to data without it.
- **Older builds.** A build that saved version 3 to 6 asks for a lower database version, so the browser refuses it: it
  can neither read, change nor reset version 7 data. It reports newer data, or that the browser does not allow access
  to the database; use the current build. Builds from before version 3 still use their own copy in localStorage, and
  changes made there do not reach this data.
- **Reset demo data** (administrator; Driver Information, Fleet Management or Dispatch) replaces all of the
  above, including wallets, ledger, rates, payment events, settlements, top-ups, corrections and reversals. The previous document is kept as `records.reset-1`, `-2` and so
  on. If that copy cannot be saved, nothing is reset. Backups are never replaced, and there is no restore screen.
- Damaged data is reported and left alone until the administrator resets it. **Data from a newer version is
  reported and can be neither changed nor reset.**
- To change the stored shape, raise `SCHEMA_VERSION` and add a step in `mock/storage.ts`. Raise
  `DATABASE_VERSION` in `mock/documentStore.ts` with it, so that older builds cannot touch the new data.

### Demo access

Applied to navigation, routes, screens and repositories (not security):

| Role | Drivers | Vehicles | Dispatch | Wallet |
|---|---|---|---|---|
| Fleet Administrator | Everything | Everything | Everything, and reset | Balances, share rates, payment events, settlement, reversals, top-ups and corrections |
| Operational Dispatcher | Read-only operational view with mobile number | Read-only operational view | Assign, change status, cancel, no-show, complete | None |
| Fleet Auditor | Read-only, no contact details | Read-only, plus document status and expiry, maintenance and odometer history | Read-only, restricted (below) | None |
| Store Keeper | None | Identification, status, odometer and service history only | None, including dashboard figures | None |

The Fleet Auditor's dispatch screens, queues and dashboard **never include** passenger information,
quoted fare, payment method, payment state, payment hold reasons, cancellation or no-show reasons, or any
event note. They include pickup and drop-off labels, driver names, plates, odometer readings, event type,
status, time, the role that made a change, and review warnings (document type and status).

- A driver with any trip record, wallet entry or balance other than zero cannot be deleted and keeps their
  driver code; set them to Inactive. Deleting any other driver removes their empty wallet too.
- License numbers are unique, compared without whitespace and letter case. No format is enforced.
- Police clearance shows as pending verification and is not counted until the team decides the policy.

Grounding and releasing vehicles are not available. Grounded demo vehicles are shown and locked; who may
release them, and on what evidence, awaits business approval.

### Where the mock differs from the SQL in this repository

"SQL" means `schema.sql` with the prepared migrations applied. Those migrations have not been applied to
the hosted project. See [docs/database-contracts.md](docs/database-contracts.md).

| Subject | Mock | SQL |
|---|---|---|
| Fare split rule | One current rule per service type, always; the change takes effect at once | The active rule whose effective dates include that moment; assignment is refused without one |
| Wallet amounts and rates | Whole centavos and basis points (8500 = 85%) | `numeric` pesos, and the share as a fraction (0.8500) |
| Top-up | Recorded by the administrator in its own list, with a reference that is unique per driver | Only the ledger type `top_up` exists; no function writes it |
| Correction of a top-up | `correction_credit` or `correction_debit`, in its own list, with limits, an issue reference and a provisional Team 5 event | Only a general ledger type `adjustment` exists; no function writes it, and there is no table or event for it |
| Reversal of a settlement | `settlement_reversal_debit` or `commission_restoration_credit`, in its own list, partial or full, with an issue reference and a provisional Team 5 event | No table, ledger type, function or event. The unique index on trip, wallet and type (000008) would also refuse a second partial reversal of a trip |
| Earned payout below zero | Possible through a reversal only; payouts are then blocked | Refused by the checks on the wallet and ledger amounts |
| Ledger | `opening_balance`, `top_up`, `correction_credit`, `correction_debit`, `trip_credit`, `cash_commission_debit`, `settlement_reversal_debit` and `commission_restoration_credit`, with a direction; no entry of zero | No opening balance type; the transaction type implies the direction |
| Settlement | A separate action by the administrator | Attempted by the database when a trip is completed or paid |
| Cash payment | Provisional `payment.cash_collected` event | Collection recorded by Team 9 staff |
| Fare of a metered or adjusted trip | Cannot be settled | Verified meter reading, or an audited adjustment |
| Status order | One step at a time | Forward only; steps can be skipped |
| Completion | From in progress only | From passenger on board or in progress |
| Cancellation and no-show | Before boarding only, reason required | Any open trip, note optional |
| End odometer | Required | Optional; refused if the trip has no starting reading |
| Digital payment | Simulated for `demo-booking-10` after the ride; a held booking cannot be confirmed or converted to cash | Server-only Team 10 confirmation, or administrator conversion to cash |
| After completion | No money, trip count or activity log | Attempts settlement, raises the driver's trip count, logs the activity |
| Document dates | Manila calendar date | `current_date` of the database |
| Enforcement | Browser only | Database functions and row-level security |

### Not implemented

- Reassigning a trip, or cancelling a booking that has no trip.
- Real cash collection, meter readings, fare adjustment, top-up payments, adjustments without a top-up, passenger
  refunds, reversing a reversal, and payouts. Settlement, reversals, earnings, top-ups and their corrections are simulated (above).
- Real payment confirmation, delivery of queued events, and any call to Team 5, Team 6 or Team 10.
- GPS, maps and realtime updates.
- Activity log entries for dispatch actions, and trip lists on driver and vehicle profiles.
- Grounding workflow, fuel records, store room actions, user management and system reports.
- Gross revenue and the other dashboard areas listed under "Not yet on this dashboard".

## Supabase mode (opt in)

> [!WARNING]
> **Supabase mode can connect to the real hosted project.** The existing `.env` holds real credentials and
> Vite reads it in every mode. A Supabase session saved in the browser is restored without a new sign-in, and
> the dashboard then runs queries against that project.

> [!IMPORTANT]
> **Do not re-enable Supabase integration before the open privacy fixes.** In Supabase mode the Fleet
> Auditor sees driver mobile numbers, and the database would let that role read passenger references,
> payment details and trip notes. See
> [docs/security-fixes-before-supabase.md](docs/security-fixes-before-supabase.md).

Supabase mode has no dispatch screens: it keeps the read-only queues, and its dashboard has no dispatch
monitoring.

Database work is paused. **Get the team's approval before connecting to the hosted project**, and read the
documents in `docs/` first: the prepared migrations have not been applied.

Two settings are required, so that neither one alone switches the app over:

1. Create `.env.local` (ignored by git), using `.env.example` as the template:

   ```
   VITE_APP_MODE=supabase
   VITE_ENABLE_SUPABASE=true
   VITE_SUPABASE_URL=...
   VITE_SUPABASE_ANON_KEY=...
   ```

   Check which project the last two point to. If you leave them out, the values in `.env` are used.

2. Restart the dev server (or rebuild).

The app shows a startup error, and never falls back to mock data, when:

- `VITE_APP_MODE` is not `mock` or `supabase`;
- `VITE_APP_MODE=supabase` without `VITE_ENABLE_SUPABASE=true`;
- the URL or key is missing in confirmed Supabase mode.

To return to mock mode, remove `VITE_APP_MODE` and `VITE_ENABLE_SUPABASE`. Variables set in your shell
override the env files.

`VITE_ENABLE_SUPABASE` guards against accidents only. It is **not a security boundary**: data access must be
enforced by the database (RLS and permissions).

## Checks

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

`node tests/browser/tabs.mjs` checks the demo records in two real tabs of an installed browser: simultaneous
changes, settlements, reversals, top-ups and corrections, upgrades, older clients and storage failures. It is not part of `npm test`, runs in mock mode with a new browser
profile and reaches localhost only. Set `BROWSER_EXE` to use another Chromium browser than Edge.

`npm run test:live` reads `.env` and contacts the hosted project. Do not run it without approval.

## Layout

| Path | Contents |
| --- | --- |
| `src/app/` | Routes, shell, guards, authentication |
| `src/app/backend/` | Mode selection, Supabase adapter, mock backend and its storage |
| `src/features/` | Feature logic, services and screens |
| `src/components/ui/` | Shared interface components |
| `supabase/` | Prepared migrations and rollbacks (not applied) |
