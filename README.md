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
  by the administrator and the dispatcher. The other modules are read-only or not built.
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

### Dashboard figures (mock mode)

- **Dispatch monitoring** counts the saved bookings and trips, of any date, with the same definitions as
  the dispatch board: unassigned is new or queued; active is assigned through in progress; completed,
  cancelled and no-show are trip statuses.
- **Completed rides** charts saved completed trips by their Manila completion date. Completed trips with no
  completion date, such as the starting history and migrated records, are counted but never charted.
- **Gross revenue is not shown**: no fare is settled in demo mode.
- **Today's bookings** counts bookings of any status requested today, so it differs from unassigned.
- Low stock, integration events and predictive insights for parts still use fixed sample data.

### Mock payment confirmation

Digital (GCash, Maya, card) bookings stay on hold until confirmed, and **nothing in the app can confirm
one**. One booking, `demo-booking-10`, carries a mock confirmation written into the seed data so that a
confirmed digital booking can be shown. No payment was made, received or verified, and nothing talks to
Team 10. There is no cash conversion.

### Demo records

Drivers, vehicles, bookings, trips and trip events are saved in this browser's localStorage under
`hirna.demo.records`, as one document with `schemaVersion` 2. Do not enter real personal or vehicle data:
anyone using the browser can read and edit it.

- Seed records are written only when the key does not exist yet. Their dates are set on that day.
  Opening the app again does not overwrite saved records.
- **Version 1 data** (no bookings or events) is migrated on first read. The original is first copied,
  unchanged, to `hirna.demo.records.v1`; if that copy fails, nothing is changed. Six starting bookings are
  added. No booking link, time, odometer reading or event is invented for existing trips.
- Saved data without the mock-confirmed booking gets it once, matched by its id.
- **Reset demo data** (administrator; Driver Information, Fleet Management or Dispatch) restores drivers,
  vehicles, bookings, trips and trip events. The previous document is kept under
  `hirna.demo.records.backup`.
- Damaged data, or data from a newer schema version, is reported and left alone until the administrator resets it.
- Records saved before closed demo trips were added keep working but have none of them until a reset.
- Two tabs saving at the same moment can overwrite each other. Screens do not refresh on their own.
- To change the stored shape, raise `SCHEMA_VERSION` and add a migration in `mock/storage.ts`.

### Demo access

Applied to navigation, routes, screens and repositories (not security):

| Role | Drivers | Vehicles | Dispatch |
|---|---|---|---|
| Fleet Administrator | Everything | Everything | Everything, and reset |
| Operational Dispatcher | Read-only operational view with mobile number | Read-only operational view | Assign, change status, cancel, no-show, complete |
| Fleet Auditor | Read-only, no contact details | Read-only, plus document status and expiry, maintenance and odometer history | Read-only, restricted (below) |
| Store Keeper | None | Identification, status, odometer and service history only | None, including dashboard figures |

The Fleet Auditor's dispatch screens, queues and dashboard **never include** passenger information,
quoted fare, payment method, payment state, payment hold reasons, cancellation or no-show reasons, or any
event note. They include pickup and drop-off labels, driver names, plates, odometer readings, event type,
status, time, the role that made a change, and review warnings (document type and status).

- A driver with any trip record cannot be deleted and keeps their driver code; set them to Inactive.
- License numbers are unique, compared without whitespace and letter case. No format is enforced.
- Police clearance shows as pending verification and is not counted until the team decides the policy.

Grounding and releasing vehicles are not available. Grounded demo vehicles are shown and locked; who may
release them, and on what evidence, awaits business approval.

### Where the mock differs from the SQL in this repository

"SQL" means `schema.sql` with the prepared migrations applied. Those migrations have not been applied to
the hosted project. See [docs/database-contracts.md](docs/database-contracts.md).

| Subject | Mock | SQL |
|---|---|---|
| Fare split rule | Not needed to assign | Assignment is refused without an active rule for the service type |
| Status order | One step at a time | Forward only; steps can be skipped |
| Completion | From in progress only | From passenger on board or in progress |
| Cancellation and no-show | Before boarding only, reason required | Any open trip, note optional |
| End odometer | Required | Optional; refused if the trip has no starting reading |
| Digital payment | Cannot be confirmed or converted to cash | Server-only Team 10 confirmation, or administrator conversion to cash |
| After completion | No money, trip count or activity log | Attempts settlement, raises the driver's trip count, logs the activity |
| Document dates | Manila calendar date | `current_date` of the database |
| Enforcement | Browser only | Database functions and row-level security |

### Not implemented

- Reassigning a trip, or cancelling a booking that has no trip.
- Cash collection, meter readings, fare adjustment, settlement, wallets, earnings and fare splitting.
- Real payment confirmation, and any call to Team 5, Team 6 or Team 10.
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

`npm run test:live` reads `.env` and contacts the hosted project. Do not run it without approval.

## Layout

| Path | Contents |
| --- | --- |
| `src/app/` | Routes, shell, guards, authentication |
| `src/app/backend/` | Mode selection, Supabase adapter, mock backend and its storage |
| `src/features/` | Feature logic, services and screens |
| `src/components/ui/` | Shared interface components |
| `supabase/` | Prepared migrations and rollbacks (not applied) |
