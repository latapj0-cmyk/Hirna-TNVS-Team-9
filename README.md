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
- Drivers and vehicles can be browsed and, as administrator, changed. Other screens are read-only.
- The Supabase client module is never loaded, and the Supabase URL and key are blanked out of the app.
- Demo sign-in is not security. Anyone can pick any role.

### Demo records

Driver, vehicle and trip records are saved in this browser's localStorage under `hirna.demo.records`,
as one document with a `schemaVersion`. Do not enter real personal or vehicle data: anyone using the
browser can read it.

- Seed records are written only when the key does not exist yet. Their dates are set on that day.
- **Reset demo data** (Driver Information or Fleet Management, administrator) restores them. The previous
  document is kept under `hirna.demo.records.backup`.
- Damaged data, or data from a newer schema version, is reported and left alone until the administrator resets it.
- Records saved before closed demo trips were added keep working but have no history until a reset.
- To change the stored shape, raise `SCHEMA_VERSION` and add a migration in `mock/storage.ts`.

Demo access, applied to navigation, routes, screens and repositories (not security):

| Role | Drivers | Vehicles |
|---|---|---|
| Fleet Administrator | Everything | Everything |
| Operational Dispatcher | Read-only operational view with mobile number | Read-only operational view |
| Fleet Auditor | Read-only, no contact details | Read-only, plus document status and expiry, maintenance and odometer history |
| Store Keeper | None | Identification, status, odometer and service history only |

- A driver with any trip record cannot be deleted and keeps their driver code; set them to Inactive.
- A driver on an open trip who stops meeting a requirement is flagged for review. The trip is not changed.
- License numbers are unique, compared without whitespace and letter case. No format is enforced.
- Police clearance shows as pending verification and is not counted until the team decides the policy.

Grounding and releasing vehicles are not available. Grounded demo vehicles are shown and locked; who may
release them, and on what evidence, awaits business approval.

## Supabase mode (opt in)

> [!WARNING]
> **Supabase mode can connect to the real hosted project.** The existing `.env` holds real credentials and
> Vite reads it in every mode. A Supabase session saved in the browser is restored without a new sign-in, and
> the dashboard then runs queries against that project.

> [!IMPORTANT]
> **Do not re-enable Supabase integration before the Fleet Auditor privacy fix.** In Supabase mode the
> Qualified drivers queue shows driver mobile numbers to the Fleet Auditor. See
> [docs/security-fixes-before-supabase.md](docs/security-fixes-before-supabase.md).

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
