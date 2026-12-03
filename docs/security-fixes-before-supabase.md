# Security fixes required before Supabase integration is re-enabled

Status: **open**. Recorded 2026-12-03. Nothing here has been fixed or applied.

Source: reading the application code and the SQL files in this repository. The hosted project was not
contacted, so its actual policies and data are **not verified**.

## 1. Mandatory: Fleet Auditor sees driver mobile numbers

In Supabase mode the **Qualified drivers** queue shows each driver's mobile number to the Fleet Auditor.

- `src/features/dashboard/services/queueService.ts` selects `mobile_number` for every role.
- `src/features/dashboard/queueTables.ts` shows it in a **Mobile** column.

The agreed rule is that the Fleet Auditor receives no unnecessary driver contact information. Mock mode
already follows it; Supabase mode does not.

## 2. A screen change alone will not close it

Row-level security limits which rows a role reads, not which columns.

- `supabase/migrations/20261203000003_authorization_hardening.sql` lets the Fleet Auditor read `drivers`,
  `driver_documents` and `vehicle_documents`. It adds no column restriction, so mobile number, email,
  licence number, notes and document numbers stay readable through the API.
- That migration has not been applied. `schema.sql` alone lets every Team 9 role, the Store Keeper
  included, read `drivers` and `driver_documents`, and lets the Operational Dispatcher write `drivers` and
  `vehicles`.
- Mock mode also limits the Store Keeper to a few vehicle fields. The `vehicles` read policy returns whole rows.

## Required before re-enabling

1. Restrict the columns in the database for each role (for example a view or a function per audience),
   and remove the broader direct read.
2. Make the application queries request only what the signed-in role may see.
3. Confirm the policies actually in force on the project, then test each role against the API directly,
   not only through the screens.

Each step needs the team's approval. See also [access-review-migrations-1-3.md](access-review-migrations-1-3.md).
