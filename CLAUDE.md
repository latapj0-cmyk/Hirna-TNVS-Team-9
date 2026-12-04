# Hirna Fleet & Dispatch — Team 9

> Operational and transactional subsystem for the Hirna Philippine TNVS & Taxi enterprise platform. Read this file first. Keep implementation scoped to the requested feature.

## 1. Stack and non-negotiables

- React 19 + TypeScript (strict) + Vite 6.
- Tailwind CSS v4; use the CSS-first configuration approach supported by v4.
- Supabase: PostgreSQL, Auth, Realtime, REST and Edge Functions.
- Use the installed package versions in `package.json`; do not silently upgrade or replace the stack.
- Use `@supabase/supabase-js`; read credentials from `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Never expose a service-role key in browser code.
- **Authentication rollout:** Prompts 1–5 use standard Supabase email + password (`signInWithPassword`) only. Do not implement email OTP/magic-link login during those phases. Prompt 6 adds Email OTP (`signInWithOtp` / `verifyOtp`) after all modules pass acceptance tests.
- **Idle session timeout:** implement `src/app/useIdleTimeout.ts` (or `.tsx`) and mount it inside the authenticated app shell. Sign out after 15 minutes without user activity, clear protected app state, redirect to `/login`, and show a one-time “Session expired due to inactivity” notice. Reset activity on appropriate user interactions; avoid treating background polling/Realtime events as user activity.
- Use Philippine domain terms: LTO, LTFRB, OR/CR, MVIR, PA/CPC, PAMI/CTPL, TNVS, GCash, Maya, Metro Manila, ₱. Do not use US trucking terminology.

## 2. UI system — Hirna Crimson / Yellow / Slate

- Sidebar: fixed 240px, `#B91C1C` (crimson), white brand.
- Active navigation: `#FACC15` yellow pill with dark text.
- Workspace: `#F8FAFC` slate canvas; white cards; `border-slate-200`; `rounded-xl`.
- Primary actions: `#0F172A` or `#2563EB`; destructive actions use restrained rose/red styling.
- Status: emerald = active/qualified/available; amber = pending/low stock/expiring; rose = blocked/expired/cancelled.
- Persistent sidebar footer shows current user and role (e.g. FLEET ADMINISTRATOR).
- Page header: module title, operational/live status, right-aligned primary action.
- Dashboard: 3–4 KPI cards followed by operational queues, exceptions and recent activity. Module 1 must also include a visual completed-rides and gross-revenue trend chart, plus a rule-based Predictive Insights card for spare-part stock-out risk and vehicle preventive-maintenance milestones.
- Predictive insights are explainable rules, not AI claims: use available historical consumption/stock data and configured reorder thresholds for stock-out warnings; use recorded odometer with verified service intervals and verified last-service records for maintenance milestones (unverified data never produces a milestone). Show the rule, source data and confidence/limitations; label insufficient-data states instead of inventing forecasts.
- Charts must use real database data with date-range filters, empty/loading/error states and accessible labels. Reuse an installed chart library if present; otherwise use a lightweight accessible SVG/CSS chart. Do not add a large chart dependency without approval.
- Operational master-detail pages (Drivers, Fleet, Dispatch): 65% searchable/filterable list or table + 35% sticky right inspector.
- Transactional pages (Wallet, Fuel, Store Room): ledger/catalog beside action/entry panel.
- Responsive behavior is required: stack the inspector below the list on narrow screens. Do not force a 240px sidebar on mobile.

## 3. Architecture and file boundaries

Use feature-first, single-responsibility modules. Keep shared UI primitives generic; keep domain logic inside its feature or `src/lib`.

```text
src/
  app/                 # router, providers, route guards
  components/ui/       # reusable buttons, badges, cards, tables, dialogs, inputs
  features/
    dashboard/
    drivers/
    fleet/
    dispatch/
    wallet/
    fuel/
    inventory/
    users/
    activity-logs/
    reports/
  hooks/               # truly cross-feature hooks only
  lib/
    supabase/           # browser client and typed database helpers
    integrations/       # typed Team 5/6/10 client adapters
    permissions/        # role and capability helpers
  types/               # shared domain and generated Supabase types
  utils/
supabase/
  migrations/
  functions/
```

Rules:
- Each feature owns its `components/`, `hooks/`, `services/`, `types/` and page entry as needed. Do not create empty folders without a use.
- Keep components small and single-purpose. Extract business logic into services/hooks.
- Do not duplicate Supabase queries in components. Components call feature services.
- Use strict types; no `any`, unsafe casts, or broad `as unknown as` workarounds. Prefer generated Supabase `Database` types.
- Reuse `src/components/ui/`; do not introduce a second component library without approval.
- Avoid barrel files that cause broad imports or circular dependencies.
- Do not refactor unrelated features or rename existing files unless required.
- For each task, inspect only `CLAUDE.md`, `package.json`, the named feature folder, and directly imported shared files/migrations. Search broader only when a concrete dependency is missing.
- Before editing, report the exact files you intend to touch. After editing, report changed files, checks run, and any blockers in a short summary.

## 4. Domain ownership and core tables

Team 9 owns its operational records. Other teams remain system-of-record owners for their domains; store external IDs and synchronized snapshots rather than silently duplicating ownership.

Core tables in `schema.sql`:
- Identity/RBAC: `profiles`, `role_permissions`.
- Drivers: `drivers`, `driver_documents`, `driver_payout_accounts`.
- Fleet: `vehicles`, `vehicle_documents`, `vehicle_odometer_logs`.
- Dispatch: `bookings`, `trips`, `trip_status_events`.
- Money: `driver_wallets`, `wallet_transactions`, `trip_settlements`.
- Operations: `fuel_logs`, `suppliers`, `inventory_items`, `stock_movements`, `maintenance_requisitions`, `requisition_items`, `purchase_orders`, `purchase_order_items`.
- Administration: `activity_logs`, `integration_logs`, `report_exports`.

Added by `supabase/migrations/` (see `docs/database-contracts.md`): `vehicle_maintenance_records`, `fare_source_rules`, `trip_fare_adjustments`, `trip_meter_readings`, `cash_collections`, `booking_payment_confirmations`.

Use UUID primary keys, `timestamptz`, explicit status enums, `numeric` for money, and foreign keys. Never use floating-point types for currency. Store money in PHP (₱) numeric amounts with `currency='PHP'`.

## 5. Roles and authorization

Roles: `administrator`, `operational_dispatcher`, `store_keeper`, `fleet_auditor`.

- Auth identity comes from `auth.users`; `profiles.id` references `auth.users.id`.
- Enforce access using PostgreSQL RLS, not hidden buttons alone.
- `administrator`: broad Team 9 access and user/role administration.
- `operational_dispatcher`: driver/fleet eligibility read, booking and trip dispatch actions, cash-collection and meter-reading records. Fare adjustments and meter verification are administrator-only.
- `store_keeper`: inventory, suppliers, requisitions and purchase orders.
- `fleet_auditor`: read-only fleet/driver compliance and reports/audit views.
- A role check in the UI is a usability guard only. Every privileged write must be authorized by RLS or a narrowly scoped `SECURITY DEFINER` RPC with explicit checks.
- Never allow users to self-assign an administrator role. Provision roles through a trusted admin process.

## 6. Active operational rules (must be enforced server-side)

### 6.1 Compliance gatekeeping
A driver may be assigned only when their operational status is `qualified`, their professional LTO license and LTFRB driver accreditation are valid, and required NBI/Police clearance and bi-annual drug test records meet policy. A vehicle may be assigned only when active and its required LTO OR/CR, MVIR, PAMI/CTPL and LTFRB PA/CPC documents are current. Missing, expired, suspended, disqualified or otherwise invalid records block assignment. Do not infer legal validity from a UI badge; use document types, `valid_until`, and explicit eligibility checks. Dispatch assignment must call a database RPC that rechecks both driver and vehicle immediately before assignment. A driver holds at most one open trip; the database enforces this.

### 6.2 Trip completion, payment and settlement
Ride, payment, settlement and vehicle availability are separate states (`trips.status`, `trips.payment_status`, `trips.settlement_id`, `vehicles.status`). RPC contracts: `docs/database-contracts.md`.

**Completion** ends the ride and never waits for payment. In one transaction: validate the trip, record the end odometer by validated distance with an odometer log, mark the trip completed and release the vehicle.

**Vehicle release** is independent of payment but subject to operational eligibility: only a vehicle that is `assigned` or `on_trip` with no other open trip is released. A `grounded`, `maintenance` or `inactive` vehicle is never made available by completing, settling or cancelling a trip; a vehicle whose required documents are not current is held.

**Fare** is decided by the database, never by the caller: an audited administrator adjustment, otherwise the source configured per service type (`fare_source_rules`): the confirmed booking quote (City Ride, Airport) or a meter reading verified by a second person (Metered Taxi). Do not invent tariffs, tolerances or percentages.

**Payment**: cash needs an auditable collection record equal to the fare. GCash, card and Maya stay pending until a trusted server-side Team 10 confirmation; a signed-in user cannot create one.

**Settlement** happens only for a completed trip whose verified payment equals the fare, and is one database transaction:
1. Calculate `driver_net_share` and `platform_fee` from the rate stored on the trip.
2. GCash/card/Maya: credit the driver's Earned Payout Balance. Cash: deduct the commission from Prepaid Load; leave settlement pending if the load is insufficient unless an approved credit policy exists.
3. Insert the immutable wallet ledger entry and the unique `trip_settlements` row.
4. Add the outbound Team 5 outbox event.

Driver wallets change only through verified settlement, an audited Administrator reversal of a settlement, an audited Administrator top-up, or an audited Administrator correction of a top-up. A top-up (mock mode only) credits Prepaid Load, requires a reason, and saves the balance, an immutable ledger entry and the top-up record together; repeating it must never credit twice.

A correction (mock mode only) applies to an existing top-up and to nothing else, and never changes the top-up or its ledger entry:
- It adds or takes away Prepaid Load with its own immutable ledger entry, and references the top-up and every earlier correction of it. It requires a reason and an issue reference.
- All corrections of one top-up together may add or take away at most its original amount, and may not raise it above ₱50,000. Limits are worked out from the saved records, never from totals the caller sends. A correction that is too large, or takes more than the current Prepaid Load, is refused in full.
- An issue reference is used once per driver, across all corrections and settlement reversals, ignoring letter case and extra whitespace, even after the correction was undone.
- The correction, ledger entry, balance and queued Team 5 event are saved together or not at all; repeating a request must never post twice.

A settlement reversal (mock mode only) applies to a settled trip and to nothing else, and never changes the settlement, its ledger entry or its Team 5 event:
- It is partial or full, references the settlement and every earlier reversal of it, and requires a reason and an issue reference from the same set as corrections. The settlement is first verified against its trip, booking, driver, payment event, ledger entry and Team 5 event. All reversals of one settlement together never exceed its fare; one that is too large is refused in full.
- Only the gross amount is entered. The driver share is the difference between two running totals, each worked out from the posted amounts and rounded to the centavo, half up, with exact integers; the platform fee is the rest. A full reversal returns exactly the posted amounts.
- GCash/card/Maya: debit the driver share from the Earned Payout Balance; the platform fee is only reported. Cash: give the platform commission back to Prepaid Load; the driver share is only reported. One wallet never makes up for the other.
- Only this debit may take the Earned Payout Balance below zero. A driver with a negative balance is blocked from payouts, and future earned credits first reduce it. Prepaid Load is never negative.
- The reversal, ledger entry, balance and queued Team 5 event are saved together or not at all; repeating a request must never post twice. A reversal cannot be reversed, and a reversed trip cannot be settled again. No passenger is refunded.

Not implemented: adjustments that do not correct a top-up, passenger refunds, reversing a reversal, and payouts.

Completion, cash collection, payment confirmation and settlement must be safe to repeat and must never create a second ledger entry, settlement or outbox event.
Do not call Team 5 directly from a browser transaction. Persist an outbox event and let a server-side Edge Function/worker deliver and retry it.

### 6.3 Closed-loop maintenance and stock requisition
Grounding a vehicle must be an explicit authorized action with a reason. When a vehicle is grounded, the system creates a parts requisition and records the corresponding activity log. Maintenance history is maintained separately and may only be updated using verified service evidence. In one transaction, create a maintenance requisition and its required parts, reserve/deduct available stock through stock movements, and set vehicle status to `grounded`. If an item's available stock reaches or falls below its reorder threshold, create a draft purchase order (or append to an eligible open draft PO) for Team 6 and record the outbound integration event. Never allow stock below zero. Use a transaction/row lock to prevent concurrent overselling. The Team 6 API delivery is asynchronous and retryable.

## 7. Cross-team integration contracts

All contracts are versioned JSON, authenticated server-to-server, validated at the boundary, and recorded in `integration_logs`. Include `correlation_id`, `idempotency_key`, `schema_version`, `source_team`, `target_team`, `event_type`, `occurred_at`, and payload. Do not trust client-supplied totals or status changes.

### Team 10 — Booking / Payments / Customer Experience
Inbound events:
- `booking.created`: external booking ID, requested service type, pickup/drop-off labels and coordinates, passenger reference (minimize personal data), payment method, quoted fare, currency, requested time.
- `booking.cancelled` / `payment.confirmed`: external IDs, state, amount, provider reference, timestamp. `payment.confirmed` enters only through `record_team10_payment_confirmation` (`service_role`).
- `payment.cash_collected`: **provisional, mock mode only, awaiting Team 10 contract approval.** It is not part of the agreed contract; do not implement it outside the mock.
Outbound events:
- `driver.assigned`, `trip.status_changed`, `trip.completed`: Team 9 booking/trip IDs, external booking ID, driver/vehicle references, status, timestamps and allowed telemetry summary.
Never expose driver private documents or wallet account numbers to Team 10.

### Team 5 — Financial Management
Outbound events:
- `driver.payout.requested`: driver reference, amount, currency, payout method/account token (never raw credentials), idempotency key.
- `trip.settlement.posted`: trip/booking references, gross fare, driver net share, platform fee, payment method, wallet ledger references and settlement timestamp.
- `wallet.adjustment.posted`: **provisional, mock mode only, awaiting Team 5 contract approval.** Queued by a top-up correction and never delivered; do not implement its delivery. It carries `original_notified_to_team5: false`, because a top-up itself queues no event, and never the typed reason or issue reference.
- `trip.settlement.reversed`: **provisional, mock mode only, awaiting Team 5 contract approval.** Queued by a settlement reversal and never delivered; do not implement its delivery. It references the settlement and its `trip.settlement.posted` event, with the original, reversed and cumulative amounts and the wallet effect, and never the typed reason, issue reference or request ID. It is not a refund and nothing is sent to Team 10.
Team 5 owns AP/disbursement and General Ledger posting. Team 9 records delivery status and external references; it does not claim Team 5 has posted until an acknowledgement arrives.

### Team 6 — Supply Chain
Outbound events:
- `inventory.reorder.requested` / `purchase_order.created`: Team 9 PO ID, item SKU, description, quantity, unit, preferred supplier, requested-by and reorder reason.
Team 6 owns enterprise procurement approval and purchasing execution. Team 9 tracks its request and acknowledgements.

Integration reliability:
- Use an outbox pattern, retries with bounded backoff, dead-letter/error state, and idempotency.
- Never put service-role keys or partner secrets in Vite environment variables.
- Log payloads with secrets and unnecessary personal data redacted. Keep request/response, HTTP status, attempts, timestamps and error summary.
- Realtime is for UI freshness, not a replacement for durable database state or server-side validation.

## 8. Data and implementation conventions

- Use UTC `timestamptz`; format dates/times for `Asia/Manila` in the UI.
- Use `numeric(12,2)` for PHP amounts; store `currency='PHP'`.
- Coordinates are latitude/longitude decimal values; validate ranges.
- Keep document metadata and expiry dates; do not store raw sensitive document images in public buckets.
- Use private Supabase Storage buckets and short-lived signed URLs for restricted documents.
- Add indexes for foreign keys, statuses, dates, external IDs and queue lookups.
- Add migrations for every schema change; do not edit a deployed migration.
- Prefer RPCs for multi-row operational/financial transactions. Use database constraints for uniqueness and invariants.
- Use Supabase Realtime selectively for booking/trip queue and operational status changes.
- CSV exports must enforce the same authorization and data minimization as the source screen.
- Module 10 reports must support date-range and applicable status filters, CSV download, and a clean print/PDF layout using `@media print` (hide navigation/actions, repeat table headers where supported, avoid clipped columns, show report title/filters/period/generated timestamp). PDF export may use the browser's Print → Save as PDF workflow; do not add a PDF-generation dependency without approval.
- Authentication rollout must remain phase-gated: email/password only in Prompts 1–5; Email OTP is added only by final Prompt 6. Configure the Supabase Auth email OTP expiry to 120 seconds in the Supabase project settings and verify the effective setting; client-side countdown alone does not enforce token expiry.

## 9. Definition of done

A feature is not complete if it only displays mock data or changes local React state. It must include:
- typed data access/service layer and loading/empty/error states;
- authorization and server-side validation for writes;
- auditable database mutation and integration outbox event where applicable;
- input validation, confirmation for destructive/financial actions, and clear success/failure feedback;
- responsive Hirna UI and accessible labels;
- focused tests for business rules and a successful production build.

## 10. Claude task protocol

For every task:
1. Read this file.
2. Read only the named feature and direct dependencies.
3. Identify existing conventions before adding new ones.
4. List files to change; implement only the requested scope.
5. Do not generate placeholder integrations that pretend to deliver data. Clearly mark demo/simulation paths.
6. Preserve the authentication rollout gate: do not introduce Email OTP before Prompt 6.
7. Run the narrowest relevant checks (`tsc`, lint, tests, build as available).
8. Return a concise summary: changed files, behavior implemented, checks, unresolved assumptions.

Do not rewrite this file unless explicitly asked. When requirements conflict, stop and state the conflict instead of silently choosing.
