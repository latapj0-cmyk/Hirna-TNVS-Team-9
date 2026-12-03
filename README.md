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
- All records are fictional, read-only and built in memory (`src/app/backend/mock/`).
- The Supabase client module is never loaded, and the Supabase URL and key are blanked out of the app.
- Demo sign-in is not security. Anyone can pick any role.

## Supabase mode (opt in)

> [!WARNING]
> **Supabase mode can connect to the real hosted project.** The existing `.env` holds real credentials and
> Vite reads it in every mode. A Supabase session saved in the browser is restored without a new sign-in, and
> the dashboard then runs queries against that project.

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
| `src/app/backend/` | Mode selection, Supabase adapter, mock backend |
| `src/features/` | Feature logic, services and screens |
| `src/components/ui/` | Shared interface components |
| `supabase/` | Prepared migrations and rollbacks (not applied) |
