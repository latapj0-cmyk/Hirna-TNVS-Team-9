# Account activity investigation: 2 December 2026 (UTC)

For the owner of Supabase project `oxxfdpaitbjzemsjakil`. Read-only. No key, token or password was retrieved.
Internal: it describes administrative activity on the project.

## Conclusion

- **Correction.** An earlier report said a Node script holding an admin server key created and deleted the
  users. **That was wrong.** All 10 requests came from Supabase's own management API
  (`@supabase-infra/mgmt-api`), which serves the dashboard and other platform tools. The `supabase-js … node`
  header was that service's internal client.
- **No evidence of unauthorized activity** in the logs, and no secret or `service_role` key was presented by
  any logged client.
- The 3 deletions are **owner-confirmed**. The 10 actions cannot be tied to an individual from project logs.

## Sources and limits

| Source | Use |
|---|---|
| Auth audit log stream (22 events) | Creations, deletions, sign-ins |
| API gateway logs | Request IDs, user agents, network metadata |
| Database logs, connection pooler logs | SQL editor statements, database clients |
| `auth.audit_log_entries` table | **Empty**; not stored in the database |
| This repository | No script that creates or deletes users, and no server key |

- The project was created **2 December 13:23 UTC**. Logs start at 13:23 and were read about 23:20 the same
  day, so they cover the project's life so far. Retention is limited: **export them now** if you need them.
- Manila time is UTC+8, so the account activity was between 02:43 and 04:51 on **3 December** locally.
- Not available here: the Supabase organization's audit log, your dashboard session history, and any
  deployment logs (none exist in this repository).

## Timeline

All ten: management API user agent, HTTP 200, actor recorded as `service_role`, from cloud addresses in
Singapore (the platform, not the person who asked). Accounts are shown by the first 8 characters of their ID.
"Address A, B" mean the same email address was used again.

| UTC | Action | Account | Request ID | Status of attribution |
|---|---|---|---|---|
| 18:43:26 | Create | `a3f6f81b` (address A) | `01a23811-96e2-7fed-b2e7-416a2abf65f5` | Unattributed |
| 20:27:27 | Create | `f0859c13` (address B) | `01a23870-d03c-7ab8-ab41-f854a3ebb6ec` | Unattributed |
| 20:35:06 | Delete | `f0859c13` | `01a23877-d446-798e-a02d-3f2f1670ea51` | **Owner-confirmed** |
| 20:35:32 | Create | `afe98375` (address B) | `01a23878-392c-792e-b08d-73a2baea29aa` | Unattributed |
| 20:48:37 | Delete | `afe98375` | `01a23884-3294-770b-9c0c-91fdd5a9345b` | **Owner-confirmed** |
| 20:49:29 | Delete | `a3f6f81b` | `01a23884-fe4b-78cd-aafd-5e67ce10e472` | **Owner-confirmed** |
| 20:50:15 | Create | `b79569c3` administrator (address A) | `01a23885-af89-7cab-88a7-665677c92bac` | **Owner-confirmed** |
| 20:50:38 | Create | `386670dc` dispatcher | `01a23886-0a01-77b9-8ae7-baa4cd2d87bc` | **Owner-confirmed** |
| 20:50:59 | Create | `c2975611` store keeper | `01a23886-5c91-7228-a91d-00c67886afd6` | **Owner-confirmed** |
| 20:51:17 | Create | `914a4775` auditor | `01a23886-a29f-7917-8015-36dd2e836cfa` | **Owner-confirmed** |

## Questions

**Seven creations, three deletions: one process?** One channel, ten separate requests, gaps from 23 seconds
to 1 hour 44 minutes. This looks like manual, one-at-a-time work rather than a batch script. That is an
inference.

**The three additional creations** are `a3f6f81b`, `f0859c13` and `afe98375`: exactly the three later
deleted. None of them ever signed in. The owner has confirmed deleting them, not creating them.

**Was a Node script used for the account setup?** No evidence of any script.

**Does the order match the owner's account?** Yes: all three deletions precede the four role accounts.

**Consistent with dashboard use?** A browser on `supabase.com` called the project between 20:23 and 20:48,
from the same network address as the later app sign-ins, in the Philippines. SQL editor use is logged from
17:48. This is consistent with the owner using the dashboard. It does not prove who made each request.

## Other administrative operations

| UTC | Channel | Operation |
|---|---|---|
| 17:45 | Management API | Statement changing default privileges |
| 17:48, 17:51 | Dashboard SQL editor | Schema setup, then seed data |
| 20:45 | Dashboard SQL editor | New-user trigger locked down |
| 21:02 | Dashboard SQL editor | Maintenance records table |
| 21:29 | Dashboard SQL editor | Grants to signed-in users |
| Various | Management API database sessions | Includes this review's read-only queries |

No invitations, sign-up events or other user administration. No direct database connection from outside the
platform.

## Other API traffic

All browser, `curl` and Node requests came from that one network address. The `curl` requests at 19:49 and
21:17 and one Node request at 21:21 used the publishable key; the table reads among them were refused. One
further request, at 13:39, had no user agent and came from the United States, during project creation.

## Attribution limits

Project logs record the platform service, not the dashboard user or access token behind it. So **which person
performed each action cannot be established from this evidence**. The organization's audit log (if your plan
includes it) and your own records are the places to check.

## Recommended precautions

Nothing here calls for emergency rotation. **Nothing has been rotated or changed.**

1. Export the Auth and API logs for 2 December.
2. Review organization members, personal access tokens and connected applications. Any of these can run SQL
   as `postgres`, including the Supabase connection used for this review.
3. Turn on multi-factor sign-in for every dashboard account; one account per person.
4. Confirm who holds the secret and legacy `service_role` keys. If none can be shown to be needed, plan to
   retire the legacy key.
5. If a key was ever shared in chat, a repository or a file: create a new secret key, move each consumer to
   it, confirm in the logs, then revoke the old one. Rotating the legacy JWT secret also signs everyone out.
6. If you find any action above that nobody on the team did, treat it as an incident: remove that access,
   rotate, and review the database for changes.
