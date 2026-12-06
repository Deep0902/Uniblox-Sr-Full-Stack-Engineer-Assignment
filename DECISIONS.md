# DECISIONS

Invariants, semantics, and trade-offs behind the Checkout and Rewards Service. Code lives in `src/lib/`.

## 1. Invariants

| # | Invariant | Enforced by |
|---|---|---|
| I1 | Stock never goes negative; we never oversell. | `checkout.js` re-checks every line against current stock inside the lock before decrementing. |
| I2 | Each milestone yields at most one coupon. | Generation runs in `transact`; it picks the lowest reached milestone that has no coupon yet. |
| I3 | A coupon is redeemed at most once. | Validation rejects `REDEEMED`; the check and the mark happen in the same locked transaction. |
| I4 | A failed checkout consumes no stock or coupon. | Checkout validates first and mutates a `structuredClone` only at the end; any throw writes nothing. |
| I5 | A cart checks out once; one request → one order. | `OPEN → CHECKED_OUT` is terminal; a required `Idempotency-Key` is matched before anything else. |
| I6 | An order explains its own total forever. | The order stores a full snapshot (names, unit prices, quantities, subtotal, coupon, discount, total). |
| I7 | The report reconciles and never writes. | `report.js` is a pure fold over orders and coupons: `net = gross − discounts`, `generated = available + redeemed`. |

## 2. Chosen semantics (ambiguities resolved)

- **Stack / storage:** existing Next.js 16 + React 19 project, JavaScript. One JSON file `data/store.json` holds everything, so a checkout commits atomically with a single rename. Seed is committed; the store is git-ignored.
- **Money:** integer cents everywhere; `discountCents = floor(subtotal × x / 100)`. e.g. 1999¢ at 10% → 199¢ off, total 1800¢.
- **Price/stock changes after add:** checkout charges the **current** price and re-checks stock. The cart flags `priceChangedSinceAdded`; the order records what was actually charged. Stock is only decremented at checkout (soft check on add, no reservation).
- **Coupons:** one per milestone `m = floor(placedOrders / n)`, single use, whole-order, no expiry, random 10-char code. Admin-triggered; each call generates the lowest unrewarded milestone (so missed milestones catch up, one per call). Any holder of the code may use it. Codes are trimmed/upper-cased; empty means "no coupon".
- **Idempotency:** `Idempotency-Key` header required. Same key + same cart → original order (200). Same key + different cart → 422.
- **Admin:** `/api/admin/*` is administrative and unauthenticated (deferred). Quantities are 1..99 per line.

## 3. Material decisions

**JSON file store** (not SQLite / in-memory). Write-to-temp then `rename` gives all-or-nothing writes with no native dependency and human-readable state. Cost: whole-file rewrite per write and single-process only — but swapping to a DB only touches `file-store.js` since domain functions are pure.

**One state file** (not one per collection). A single rename commits stock, order, coupon, and cart together; separate files could crash mid-way and decrement stock without recording the order.

**Global async mutex** (not optimistic versioning or per-entity locks). Simplest correct option for one process: every write sees the latest committed state. Per-entity locks risk deadlocks; optimistic versioning is the better multi-process design but needs retry + compare-and-swap a plain file can't offer. Trade-off: writes are serialized, and it doesn't span processes (see §7).

**Required idempotency key** (not cart status alone). With only `CHECKED_OUT`, a retrying client can't tell "my request succeeded" from "someone else took this cart", and never gets its order. A required key makes the safe path the only path; keys are bound to the cart so one can't fetch another cart's order.

**Soft stock check at add, authoritative at checkout** (not reservations). Reservations need expiry, cleanup, and release — abandoned carts would lock inventory. The locked check at checkout already guarantees no oversell; the loser gets `INSUFFICIENT_INVENTORY` with every short line.

**Floor rounding on integer cents.** `Math.floor` with `0 ≤ pct ≤ 100` is deterministic, float-error-free, and keeps `total ≥ 0`. The store never gives more than `x%` (discount can be ≤1¢ under the exact value).

**Admin-triggered coupon generation, tracked by milestone number** (not "orders since last coupon"). Matches the requirement and makes generation idempotent and race-free per milestone under the lock.

## 4. Concurrency & idempotency

Every write goes through `transact(mutator)`: acquire mutex → read latest state (seed under the lock if missing) → run a pure domain function → write `nextState` via temp-file + atomic rename. A throw writes nothing. Reads use lock-free `readState()` — the atomic rename means a reader sees old or new state, never a partial file.

Checkout reads everything first (idempotency replay → cart open → not empty → products exist → stock → coupon available → totals), then mutates in one step, so a failure at any check consumes nothing. Idempotency is checked **first** so a retry after success returns the order rather than `CART_NOT_OPEN`.

Resulting concurrent outcomes: last unit → one 201, one 409 `INSUFFICIENT_INVENTORY`; same coupon twice → one 201, one 409 `COUPON_ALREADY_REDEEMED`; N same-key requests → one order, N−1 replays (200); concurrent generation at one milestone → one 201, rest 409.

## 5. Error model

One shape: `{ error: { code, message, details? } }`. `code` is a stable UPPER_SNAKE string clients branch on; `details` carries context (`available`, `items`, `nextMilestoneAt`). Thrown as `AppError` and converted once in `http.js`; unknown errors become 500 `INTERNAL_ERROR` with no stack trace. Status map: **400** malformed input, **404** unknown resource, **409** conflict with current state, **422** well-formed but invalid (empty cart, unknown coupon, key reused). 201 for creates, 200 otherwise.

## 6. Implemented vs deferred

**Implemented:** products; carts (create/view/add/update/remove); idempotent checkout with optional coupon; a read-only coupon preview (`GET /api/coupons/:code`) so the shop can confirm a code before checkout; order retrieval; admin coupon generation, listing, and report; atomic file persistence; minimal UI. The preview is advisory — it reuses checkout's validation but takes no lock, so the binding check still happens in `transact`.

**Deferred:** auth; real payment (checkout = payment success); stock reservations; coupon expiry / per-customer coupons; pagination; audit log; idempotency-key expiry and caching failed responses; abandoned-cart cleanup; multi-process safety.

## 7. Scaling to multiple instances

The in-process mutex is the production gap: two processes writing one file would race. Keep the domain rules, move the store to **PostgreSQL** with `transact` as a DB transaction:

- **Inventory:** `UPDATE ... SET stock = stock - $1 WHERE id = $2 AND stock >= $1`, require row count 1.
- **Coupons:** `UNIQUE(milestone)` blocks duplicate generation; redeem via conditional `UPDATE ... WHERE status='AVAILABLE'` with a row-count check.
- **Idempotency:** unique index on `orders(idempotency_key)`; on conflict load the row and compare `cart_id`.
- **Isolation:** one transaction per checkout — `SERIALIZABLE` with retry, or `READ COMMITTED` + `SELECT ... FOR UPDATE` on cart/products/coupon in a stable order.
- **Scale-out:** stateless instances behind a load balancer; idempotency keys with TTL; payment authorized before commit with its own provider key.

## 8. AI usage

AI drafted the plan and initial code; I reviewed and ran all of it. Three places I changed its output:

1. **Caught a race.** The plan had lock-free `readState()` seed the file when missing — a lost-write race (a reader could overwrite a concurrently committed cart with plain seed). I moved seeding under the mutex so a read never writes.
2. **Redirected the model.** It first tracked coupons by "orders since last coupon," which is ambiguous for catch-up and awkward under concurrency. I switched to numbered milestones, making generation idempotent per milestone.
3. **Cut scope creep.** It suggested coupon expiry and per-customer coupons; neither is required, so I deferred them instead of building extra state.

## 9. Time spent

About 5 hours: design and invariants first, then domain, store, API, UI, and tests — this document written alongside the code.

## 10. With two more hours

1. Run multiple processes (or move to Postgres) and verify the invariants under real cross-process concurrency.
2. Revisit the coupon rule — whether milestones should skip coupon-bearing orders, whether coupons expire, and bulk catch-up.
3. Cache idempotency outcomes for failed checkouts so a retry after a 409 gets the same error.
