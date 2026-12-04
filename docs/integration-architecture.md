# Team 9 integration architecture (Teams 5, 6 and 10)

For the Team 9 owner and the engineers of Teams 5, 6 and 10. State as of 2026-12-04. **Nothing described as
proposed exists yet, and no integration is connected.**

## Boundary

- Team 9 has its **own** Supabase project (development). No other team uses its database.
- Other subsystems also use Supabase, in their own projects. That does not give any access to each other.
- Partners never receive Team 9 database passwords, table access, or the secret or `service_role` key.
- Data crosses only through authenticated, versioned interfaces.

```text
partner  --HTTPS-->  Team 9 Edge Function  --narrow database function-->  Team 9 database
Team 9 database  -->  outbox (integration_logs)  -->  Team 9 worker  --HTTPS-->  partner
```

Inside Team 9, signed-in users stay limited by row-level security and role-checked functions. Edge Functions
use the server key, which bypasses row security, so each one must authenticate its caller, validate the input
and call one narrow function.

## Data exchange

Minimum fields follow `CLAUDE.md` section 7. Every message carries `schema_version`, `source_team`,
`target_team`, `event_type`, `correlation_id`, `idempotency_key`, `occurred_at` and `payload`.

### Team 10: booking, payments, customer experience

| Direction | Event | Data | State today |
|---|---|---|---|
| In | `booking.created` | External booking ID, service type, pickup and drop-off labels and coordinates, minimal passenger reference, payment method, quoted fare, currency, requested time | **Not built.** Only the demo simulator creates bookings |
| In | `booking.cancelled` | External IDs, state, timestamp | **Not built** |
| In | `payment.confirmed` | External booking ID, amount, `PHP`, provider reference, timestamp | Database function written (000009); **no Edge Function**. Simulated in mock mode (below) |
| In | `payment.cash_collected` | In the demo: external booking ID, amount, `PHP`, payment reference, timestamp | **Provisional, not in the contract.** Mock mode only; awaiting Team 10 contract approval |
| Out | `driver.assigned`, `trip.status_changed`, `trip.completed` | Team 9 booking and trip IDs, external booking ID, driver and vehicle references, status, timestamps, allowed telemetry summary | **Not built; nothing queued** |
| Out | Final fare for metered or adjusted trips | Trip, external booking ID, amount, currency | **Not in the contract.** Proposed; needs agreement |

Never send driver documents or wallet account numbers.

### Team 5: financial management

| Direction | Event | Data | State today |
|---|---|---|---|
| Out | `trip.settlement.posted` | Trip and booking references, gross fare, driver share, platform fee, method, wallet ledger reference, settlement time | **Queued** by settlement; no worker. The current live function's message lacks the ledger reference and time; 000008 includes them. Also queued by the mock, marked `simulated` |
| Out | `wallet.adjustment.posted` | In the demo: correction, original top-up and its amount, direction, amount, net and effective amount, driver and wallet ledger reference | **Provisional, not in the contract.** Mock mode only, queued and never sent; awaiting Team 5 contract approval |
| Out | `trip.settlement.reversed` | In the demo: reversal, settlement and its event, trip and booking references, driver, method, original amounts, amounts of this reversal and of all so far, wallet effect and ledger references, time | **Provisional, not in the contract.** Mock mode only, queued and never sent; awaiting Team 5 contract approval |
| Out | `driver.payout.requested` | Driver reference, amount, currency, payout token (never raw credentials), idempotency key | **Not built** |
| In | Acknowledgement | Our reference, their reference, status | **Not built** |

Team 9 does not claim Team 5 has posted anything until an acknowledgement arrives.

### Team 6: supply chain

| Direction | Event | Data required | State today |
|---|---|---|---|
| Out | `inventory.reorder.requested` / `purchase_order.created` | PO ID, SKU, description, quantity, unit, preferred supplier, requested by, reason | **Queued, but incomplete**: the message has PO ID, SKU, item name, supplier and reason, **not quantity, unit or requester**. `purchase_order.created` is not built |
| In | Acknowledgement and status | Our PO ID, their reference, status | **Not built** |

The missing reorder fields must be added before Team 6 is connected.

### Simulation in the app's mock mode

The demo app creates these messages in the browser, keeps them in its local demo records and sends nothing. It is
not an integration, and no partner has approved its details:

- It has `payment.confirmed` and the provisional `payment.cash_collected` as received messages, and
  `trip.settlement.posted` and the provisional `wallet.adjustment.posted` and `trip.settlement.reversed` as queued ones
  with 0 delivery attempts.
- A top-up creates no message. Team 5 is not told of it.
- A correction of a top-up creates one `wallet.adjustment.posted`. Because Team 5 does not know the top-up, the message
  describes it and has `original_notified_to_team5: false`. It leaves out the typed reason and issue reference. Whether
  Team 5 wants this message, or top-ups as well, is still to be agreed.
- A reversal of all or part of a settlement creates one `trip.settlement.reversed`, which names the settlement message it
  belongs to. `driver_share_effect` is `debited` for a digital trip and `informational` for a cash trip, where only the
  platform fee returns to the prepaid load. It leaves out the typed reason, the issue reference and the request ID. It is no
  refund request: no passenger is refunded and no message for Team 10 exists.
- Every message carries `simulated: true`. The cash, adjustment and reversal events are also marked `provisional: true`.
- Booking and payment references are made up (`DEMO-T10-…`, `DEMO-PAY-…`, `DEMO-CASH-…`).
- Amounts are whole centavos. The unit for real messages is still to be agreed.

## Configuration, one set per partner

Proposed names only. No URL or credential is defined; each partner supplies its own. Values live in Edge
Function secrets, never in the repository, `VITE_` variables or database rows.

| Purpose | Team 10 | Team 5 | Team 6 |
|---|---|---|---|
| Their base address (outbound) | `TEAM10_API_BASE_URL` | `TEAM5_API_BASE_URL` | `TEAM6_API_BASE_URL` |
| Credential we present | `TEAM10_OUTBOUND_CREDENTIAL` | `TEAM5_OUTBOUND_CREDENTIAL` | `TEAM6_OUTBOUND_CREDENTIAL` |
| Secret we verify them with (inbound) | `TEAM10_INBOUND_SECRET` | `TEAM5_INBOUND_SECRET` | `TEAM6_INBOUND_SECRET` |
| Delivery switch, off by default | `TEAM10_ENABLED` | `TEAM5_ENABLED` | `TEAM6_ENABLED` |

Each partner can be enabled, rotated or disabled without touching the others. A missing setting means the
integration is off and messages stay queued.

## Rules for every interface (proposed)

- Authentication agreed per partner (for example signed requests with a timestamp, or OAuth client
  credentials). Reject unsigned, stale or replayed requests.
- Validate schema version, types, currency and size; never trust a client-supplied total or status.
- Idempotency: a repeat returns the first result.
- Outbound: bounded retries with backoff, then a dead-letter state.
- Log every exchange in `integration_logs`, secrets and unneeded personal data redacted. A rejected message,
  such as a payment for a booking converted to cash, must still be recorded by the function.

## To agree with each team

| Team | Needed from them |
|---|---|
| All | Contact, authentication method, endpoints, credentials exchange, schema versions, error and retry behaviour, test environment |
| 10 | Booking payloads; whether `payment.cash_collected` exists, and who records cash; amount unit; when payment is final; refunds and cancellation after payment; hiding digital methods while paused; how they receive the final fare |
| 5 | Settlement payload fields; whether and how corrected top-ups and reversed settlements are reported; acknowledgement format; payout process; reconciliation |
| 6 | Reorder payload; supplier identifiers (theirs against ours); acknowledgement and status values |

Until Team 10 confirmation works end to end, digital bookings stay held (migration 000011).

## Effect on the migrations

With a dedicated project, no outside consumer is affected by the permission changes in 000001 and 000003, or by
the trip rules in 000010 and 000011. What they change matters only to Team 9's own app, users and future server
code.
