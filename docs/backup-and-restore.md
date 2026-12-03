# Backup and restore: Team 9 development project

For the owner of Supabase project `oxxfdpaitbjzemsjakil`. Prepared 3 December 2026.

**No backup of the live project has been taken, and nothing on it was changed.** The scripts were tested
against a local stand-in only. Run them only when you decide to.

## What is backed up

| Item | File | Restored |
|---|---|---|
| `public`: tables, data, constraints, indexes, enums, functions, triggers, row security, policies, grants, default privileges | `public.dump` (readable schema copy: `public-schema.sql`) | Yes |
| Accounts: `auth.users` (with password hashes) and `auth.identities` | `auth-data.sql` | Yes |
| Sign-up trigger on `auth.users`, which a `public` dump omits | `auth-triggers.sql` | Yes |
| Counts and hashes of all of the above, digital bookings, wallet, ledger and settlement totals, extensions | `manifest.txt` | Used to verify |
| Role list without passwords | `roles-reference.sql` | No, reference |
| File checksums | `SHA256SUMS` | Used to verify |

There are no public sequences today. Any added later are in the dump and listed in the manifest.

## What this method cannot restore

| Managed by Supabase | State on 3 December | How to handle |
|---|---|---|
| Auth project settings (sign-up disabled, providers, email, expiry), JWT secret, API keys | Not read | Record the settings from the dashboard; never copy keys into files |
| Database password and role passwords | Not read | Keep in a password manager |
| Auth sessions and refresh tokens | 0 | Excluded; users sign in again |
| MFA factors, SSO providers | 0 | Verification fails if any appear |
| Auth schema itself and its migration history | Hosted 85 migrations, local 77 | The platform creates it. `users` and `identities` columns are identical today |
| Storage buckets and files | 0 | Files would need a separate download |
| Vault secrets | 0 | Cannot be moved as plain data; re-enter |
| Edge Functions and their secrets | None | Kept in the repository when written |
| Realtime publication, event triggers, extensions | 0 published tables; platform triggers | The platform creates them. Extension names are checked, versions are not |
| Network, pooler and API settings; platform logs | | Dashboard. Export logs separately |

Also check **Database → Backups** in the dashboard. Whether your plan keeps platform backups was not
verified.

**Restoring onto a hosted project is not covered or tested.** `restore-verify.ps1` restores only to your own
machine, to prove the backup is usable. A real recovery onto Supabase needs its own reviewed procedure.

## Prerequisites and permissions

| Need | Detail |
|---|---|
| Docker Desktop, running | Uses the `postgres:17` image; no local `pg_dump` needed. Starting it may start your other projects' containers |
| Supabase CLI | Tested with 2.116.0, for the restore check |
| Database password | Of the `postgres` user. If you do not know it, resetting it in the dashboard is a project change you decide on. The app uses the publishable key, not this password |
| Session pooler host | Dashboard → **Connect** → Session pooler. Copy the host only. Port 5432, not 6543 |
| Database rights | `postgres` owns `public`, can read the `auth` tables and bypasses row security (verified) |
| Not needed | Secret or `service_role` key, access token |
| Quiet period | Nobody using the app or dashboard; the script fails if data changes while it runs |
| Disk | Under 10 MB for the backup (database is 13 MB); a few GB for local images, already present |

## Run the backup

In your **own** PowerShell window, not through Claude:

```powershell
Set-Location "C:\Users\Admin\Documents\TNVS team 9\hirna-tnvs-team9"
Set-ExecutionPolicy -Scope Process Bypass          # this window only
.\scripts\db\backup.ps1 -DbHost "<session pooler host>"
```

- The script asks for the password with hidden input, passes it to the container by variable name, and clears
  it afterwards. Do not type it into a command, a file or a chat.
- Output goes to `%USERPROFILE%\hirna-backups\<date-time>\`, readable only by your Windows account. The script
  refuses folders inside `TNVS team 9`.
- The files are **unmasked**. Do not copy them into the workspace, upload them, attach them or ask an
  assistant to open them. Keep one extra copy on an encrypted drive, and delete copies you no longer need.
- The connection is encrypted (`sslmode=require`); the server certificate is not verified.

## Verify the backup file

The script ends with each file's SHA-256 and the SHA-256 of `SHA256SUMS`. Write the last value down somewhere
else. To check it later:

```powershell
Get-FileHash "<backup folder>\SHA256SUMS" -Algorithm SHA256
```

A checksum proves the files have not changed. **Only the restore proves they work.**

## Restore and verify

```powershell
.\scripts\db\restore-verify.ps1 -BackupDir "<backup folder>"
```

It checks every file checksum, starts a blank local Supabase stack (`hirna-restore`, ports 573xx), restores
in one transaction, compares, and deletes the local copy. Add `-Keep` to inspect it, then delete it with the
command it prints.

| Verified | How |
|---|---|
| Tables, columns, relationships | Columns, constraints (including foreign keys, validated) and indexes, compared by count and hash |
| Functions, row security, policies, grants | Same, including default privileges and function bodies |
| Sign-up trigger | Compared, and fired by a test insert that is rolled back |
| Row counts and contents | Every `public` table, `auth.users`, `auth.identities` |
| Digital bookings | One line each: short ID, method, status, fare, trip count |
| Wallets, ledger, settlements | Counts and totals |
| Extensions | Names |
| Coverage | Fails if MFA, SSO, storage or vault data exists |

Success ends with `RESTORE VERIFIED`. Expect these lines, if nothing has changed since 3 December:

```text
booking|200071a2|card|new|350.00|trips=0
booking|5aa2833f|gcash|queued|1250.00|trips=0
money|ledger|0|amount=0
money|settlements|0|gross=0
rows|auth.users|4|...
```

The output holds no personal data and can be shared. The files cannot.

### Tests of these scripts (local stand-in)

| Test | Result |
|---|---|
| Backup, then restore into a blank stack | Verified: manifest identical, trigger fires |
| Same with a `storage` schema in the source, as hosted has | Verified |
| Changed backup file | Rejected at the checksum step |
| Port 6543; output folder inside the workspace | Refused |

Not tested: the session pooler, TLS, and the hosted database's permissions during `pg_dump`.

## Migration 000011 checksum

```powershell
(Get-FileHash .\supabase\migrations\20261203000011_pause_digital_dispatch.sql -Algorithm SHA256).Hash.ToLower()
```

Must be `1c8f6ed578e42038e16e80ed0cbb12d44b87e9debcf96daabb3fc6517ec865f9`. Checked 3 December: **matches**. The
file was not modified.

## Restricting the old settlement path (proposed, not applied)

Today a signed-in administrator or dispatcher can call `assign_booking` and `complete_trip_and_settle`
directly. The second takes the fare from the caller, for **cash as well as digital** trips: in the rehearsal a
₱1,250 booking settled at ₱12,500. Migration 000011 closes the digital case only.

The smallest restriction removes one privilege from both functions:

```sql
begin;
revoke execute on function public.assign_booking(uuid,uuid,uuid),
  public.complete_trip_and_settle(uuid,numeric,numeric,text) from authenticated;
commit;

-- check: both columns must be false
select has_function_privilege('authenticated', 'public.assign_booking(uuid,uuid,uuid)', 'execute'),
  has_function_privilege('authenticated', 'public.complete_trip_and_settle(uuid,numeric,numeric,text)', 'execute');

-- undo
grant execute on function public.assign_booking(uuid,uuid,uuid),
  public.complete_trip_and_settle(uuid,numeric,numeric,text) to authenticated;
```

| Effect | |
|---|---|
| Closes | Assignment and settlement for every signed-in user, cash included. Keeps the two bookings unassigned. Signed-in users have no direct write access to trips, wallets, ledger or settlements |
| Cost | No trip can be dispatched or completed. There are 0 trips today and the app has no screen calling either function |
| Does not stop | The database owner (SQL Editor). Make no manual wallet, trip or settlement edits |
| Tested | Local stand-in: both calls refused with "permission denied"; undo restores the grants |

**It does not survive the later migrations by itself:**

| Step | Effect on the restriction |
|---|---|
| 000011, 000001, 000002, 000004 | None |
| **000003** | **Grants both functions back.** Run the revoke again straight after it |
| 000008 | Retires `complete_trip_and_settle` for good. Lift the `assign_booking` restriction only after this and 000007 |
| Rolling back 000003 or 000008 | Can grant them back. Run the check after any rollback |

If you approve it, it should become a tracked migration with a rollback, and 000003 should be adjusted so it
no longer reopens the path. Neither change has been made. Take the backup first.

## Remaining operational risks

| Risk | Until |
|---|---|
| The two digital bookings can be assigned and settled unpaid | 000011 or the restriction |
| Caller-chosen fare, including cash | Restriction, or 000007 and 000008 |
| No live backup | You run it and the restore passes |
| One driver can hold two open trips | 000010 |
| Broad table privileges, including `TRUNCATE` for `anon`, `authenticated` and `service_role` | 000003 narrows `anon` and `authenticated` |
| Owner access bypasses every rule | Always: limit who has it |
| Backup files hold password hashes and personal data | Delete or encrypt them |

## Your actions, in order

1. Decide whether to approve the restriction now. Until then, keep the two bookings unassigned and make no
   manual wallet edits.
2. Choose a quiet time and start Docker Desktop.
3. Run the checksum command for 000011.
4. Run `backup.ps1`; record the `SHA256SUMS` hash.
5. Run `restore-verify.ps1`; confirm `RESTORE VERIFIED` and the expected lines.
6. Share only the restore output, if you want it reviewed.
7. Decide separately whether to approve applying 000011. **A passed restore is not that approval.**
