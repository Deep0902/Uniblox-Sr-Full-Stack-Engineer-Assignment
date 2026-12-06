# Implementation Plan: Checkout and Rewards Service

Source of truth for requirements: [requirements.md](./requirements.md).
This plan is written so an AI coding assistant can execute it step by step. Each phase lists exact file paths, rules, and acceptance checks. Do not skip the acceptance checks.

---

## 0. Decisions Locked for This Plan

Change any of these before implementation starts. Everything below assumes these values.

| # | Topic | Choice |
|---|---|---|
| D1 | Stack | Existing Next.js 16.4.6 + React 19 + Tailwind 4.3.3 project. Keep **JavaScript** (no TypeScript migration). Use App Router route handlers under `src/app/api/`. |
| D2 | Storage | **No MongoDB, no SQL.** Plain JSON files on disk, read and written only by `src/lib/store/file-store.js`. |
| D3 | Runtime state file | One file: `data/store.json` (products with stock, carts, orders, coupons). One file so a checkout (stock + order + coupon) commits atomically with a single rename. |
| D4 | Seed files | `data/seed/products.json` and `data/seed/config.json` are committed. `data/store.json` is generated from seed when missing and is git-ignored. |
| D5 | Money | Integer cents everywhere. No floats in money math. Currency code `USD` (from config). |
| D6 | Discount rounding | `discountCents = floor(subtotalCents * x / 100)`. Rounds toward zero. Example: subtotal 1999 cents, x = 10 gives discount 199, total 1800. |
| D7 | Price changes | Checkout charges the **current** unit price. Cart view flags lines whose current price differs from the price at add time (`priceChangedSinceAdded: true`). Order stores the price used at checkout. |
| D8 | Inventory | Stock is checked when adding or changing a cart item (soft check, no reservation). Stock is **decremented only at checkout**, inside the locked transaction. |
| D9 | Coupon semantics | One coupon per milestone `m = floor(successfulOrderCount / n)`. Single use. Applies to the whole order subtotal. No expiry. Coupon code is random, uppercase, 10 chars. Only one coupon may be applied per order. |
| D10 | Coupon generation | Admin-triggered only (no auto-generation on checkout). Generates the **lowest** eligible unrewarded milestone per call. Returns 409 if none is eligible. |
| D11 | Checkout idempotency | `Idempotency-Key` header is **required** on checkout. Same key + same cart returns the original order with HTTP 200. Same key + different cart returns 422. |
| D12 | Cart lifecycle | `OPEN` then `CHECKED_OUT` (terminal). A checked-out cart is never reusable. |
| D13 | Concurrency control | One in-process async mutex (promise chain) wraps every write. Reads are lock-free and rely on atomic file replacement. Single Node process only (documented limit). |
| D14 | Admin scope | `/api/admin/*` is administrative. No auth implemented, documented as deferred. |
| D15 | Testing | Vitest. Tests call the service layer directly (same code the routes call) against a temp `DATA_DIR`. |
| D16 | Frontend | Optional and minimal: a shop page and an admin page, both black and white Tailwind, calling the API with `fetch`. |
| D17 | Quantity limits | Integer 1 to 99 per cart line. Product IDs are strings such as `prod_001`. Cart IDs are UUID v4. Order IDs are `ord_` plus UUID v4. |

---

## 1. Conventions for All Code

- Language: JavaScript (ES modules). Files end in `.js` or `.mjs`.
- Node runtime for all route handlers (default in Next.js App Router). Do not use the Edge runtime (it has no `fs`).
- Next.js 16 changed APIs. Before writing route handlers, read the relevant docs in `node_modules/next/dist/docs/`. In dynamic routes, `params` is a **Promise**: write `const { cartId } = await params;`.
- All money values are integer cents named with the suffix `Cents` (for example `priceCents`, `totalCents`).
- All timestamps are ISO 8601 strings from `new Date().toISOString()`.
- Domain functions are **pure over a state object** (`state -> { nextState, result }` or they throw `AppError`). They do not touch the file system. Only `file-store.js` touches the file system. This split is what makes the tests simple.
- Errors are thrown as `AppError` (defined in `src/lib/errors.js`) and converted to HTTP responses in one place (`src/lib/http.js`).
- Comments: only where logic needs clarification (for example the lock, the atomic rename, and the rounding rule). No comments that restate code.
- Styling: Tailwind classes only. No inline colour styles and no CSS modules.

### 1.1 Error Response Shape (all endpoints)

```json
{ "error": { "code": "INSUFFICIENT_INVENTORY", "message": "Not enough stock for prod_003.", "details": { "productId": "prod_003", "available": 2 } } }
```

`details` is optional. `code` is a stable UPPER_SNAKE string that clients can branch on.

### 1.2 Error Code Table

| HTTP | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad JSON, wrong type, quantity not an integer in 1..99, missing body field |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | Checkout without `Idempotency-Key` header |
| 404 | `CART_NOT_FOUND` | Unknown cart ID |
| 404 | `PRODUCT_NOT_FOUND` | Unknown product ID |
| 404 | `ORDER_NOT_FOUND` | Unknown order ID |
| 404 | `CART_ITEM_NOT_FOUND` | PATCH or DELETE for a product not in the cart |
| 409 | `CART_NOT_OPEN` | Modifying or checking out a cart in `CHECKED_OUT` state (a different idempotency key was used) |
| 409 | `INSUFFICIENT_INVENTORY` | Add or checkout would exceed stock. `details.items` lists every short product at checkout |
| 409 | `COUPON_ALREADY_REDEEMED` | Coupon already used |
| 409 | `NO_ELIGIBLE_MILESTONE` | Admin coupon generation when no unrewarded milestone is reached |
| 422 | `CART_EMPTY` | Checkout of a cart with no lines |
| 422 | `COUPON_INVALID` | Coupon code does not exist |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Same key used with a different cart |

Status code rules: 201 for create (cart, cart item add that creates a line, order, coupon). 200 for reads, updates, deletes (these return the updated cart view), and idempotent replays. Do not use 204 anywhere.

---

## 2. Target Folder Structure

```
data/
  seed/
    products.json          (committed, 6 products, one with stock 2)
    config.json            (committed, { "orderMilestoneN": 5, "discountPercentX": 10, "currency": "USD" })
  store.json               (generated, git-ignored)
scripts/
  reset-store.mjs          (copies seed into data/store.json)
src/
  lib/
    errors.js              (AppError class)
    config.js              (loads and validates config.json)
    money.js               (computeDiscountCents, formatUsd)
    http.js                (json helpers, withErrorHandling wrapper, readJsonBody)
    ids.js                 (uuid, order id, coupon code generators)
    store/
      file-store.js        (DATA_DIR, readState, writeState atomic, withLock, transact)
    domain/
      catalog.js           (listProducts, getProduct)
      cart.js              (createCart, getCartView, addItem, setItemQuantity, removeItem)
      checkout.js          (checkout with idempotency and coupon)
      coupons.js           (eligibleMilestone, generateCoupon)
      orders.js            (getOrder)
      report.js            (buildReport, pure read)
  app/
    page.js                (REPLACE scaffold: shop page)
    admin/page.js          (admin page: generate coupon, show report)
    globals.css            (REPLACE: Tailwind v4 black and white theme)
    layout.js              (keep, remove non-B&W font or colour classes if any)
    api/
      products/route.js                          GET
      carts/route.js                             POST
      carts/[cartId]/route.js                    GET
      carts/[cartId]/items/route.js              POST
      carts/[cartId]/items/[productId]/route.js  PATCH, DELETE
      carts/[cartId]/checkout/route.js           POST
      orders/[orderId]/route.js                  GET
      admin/coupons/route.js                     POST (generate), GET (list)
      admin/report/route.js                      GET
tests/
  money.test.js
  cart.test.js
  coupons.test.js
  checkout.concurrency.test.js
  report.test.js
vitest.config.mjs
DECISIONS.md
README.md                  (setup, run, full API reference)
```

Do not create extra folders or abstractions (no repositories, no DI container, no ORM layer).

---

## 3. Phase Order and Dependencies

```
P0 repo setup -> P1 data and config -> P2 core lib -> P3 store -> P4 domain -> P5 API routes
  -> P6 tests -> P7 UI (optional) -> P8 docs -> P9 final verification
```

Each phase ends with a commit (see section 12).

---

## 4. Phase P0: Repository Setup

Goal: a Git repo with a clean baseline.

1. The folder is not a Git repo. Run `git init` in `c:\Deep\Code\NextJS\uniblox-assignment`. Set the default branch to `main`.
2. Update `.gitignore` to add these lines (keep existing lines):
   ```
   data/store.json
   data/store.json.tmp*
   .env*.local
   ```
   `.env` is already present. Do not read it, do not commit it, and do not put secrets in code. The app needs no secrets.
3. Remove unused scaffold assets from `public/` only if they are unused. Keep `favicon.ico`.
4. Install test tooling (dependency change, so allowed): `npm install -D vitest`. Add script `"test": "vitest run"` to `package.json`. Add script `"db:reset": "node scripts/reset-store.mjs"`.
5. Create `vitest.config.mjs` with `test.include: ["tests/**/*.test.js"]` and `environment: "node"`.

Acceptance:
- `git status` shows a clean tree after the first commit.
- `npm run build` succeeds on the untouched scaffold.

Commit: `chore: set up repo, test runner, and ignore runtime data`

---

## 5. Phase P1: Data and Configuration

### 5.1 `data/seed/products.json`

Array of at least 5 products. Use exactly this shape:

```json
[
  { "id": "prod_001", "name": "Classic Tee", "priceCents": 2500, "stock": 50 },
  { "id": "prod_002", "name": "Canvas Tote", "priceCents": 1800, "stock": 30 },
  { "id": "prod_003", "name": "Enamel Mug", "priceCents": 1299, "stock": 2 },
  { "id": "prod_004", "name": "Steel Water Bottle", "priceCents": 3499, "stock": 15 },
  { "id": "prod_005", "name": "Wool Beanie", "priceCents": 1999, "stock": 0 },
  { "id": "prod_006", "name": "Desk Notebook", "priceCents": 899, "stock": 100 }
]
```

`prod_003` is the limited-inventory product. `prod_005` is intentionally out of stock to test rejection.

### 5.2 `data/seed/config.json`

```json
{ "orderMilestoneN": 5, "discountPercentX": 10, "currency": "USD" }
```

### 5.3 `scripts/reset-store.mjs`

Copies `data/seed/products.json` into a fresh `data/store.json` with empty `carts`, `orders`, `coupons`. Overwrites the file. Used by `npm run db:reset`.

State file shape:

```json
{
  "version": 1,
  "products": [],
  "carts": [],
  "orders": [],
  "coupons": []
}
```

Acceptance: `npm run db:reset` creates `data/store.json` with 6 products and empty arrays.

Commit: `feat: add seed data, config, and reset script`

---

## 6. Phase P2: Core Library

### 6.1 `src/lib/errors.js`

```js
export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
```

### 6.2 `src/lib/config.js`

- Reads `data/seed/config.json` by default. Path can be overridden with `CONFIG_PATH` (optional).
- Validates: `orderMilestoneN` is an integer >= 1; `discountPercentX` is an integer in 0..100; `currency` is a non-empty string.
- Throws at startup if invalid.

### 6.3 `src/lib/money.js`

```js
export function computeDiscountCents(subtotalCents, discountPercent) {
  return Math.floor((subtotalCents * discountPercent) / 100);
}
```

- Inputs must be safe integers. Use `Number.isSafeInteger` checks.
- `totalCents = subtotalCents - discountCents`. Because `discountPercent <= 100`, the total is never negative.
- `formatUsd(cents)` returns `"$18.00"` using integer math (`Math.trunc(cents / 100)` and `cents % 100` padded to 2 digits). Use this only for display.

### 6.4 `src/lib/ids.js`

- `newCartId()` returns `crypto.randomUUID()`.
- `newOrderId()` returns `"ord_" + crypto.randomUUID()`.
- `newCouponCode()` returns 10 chars from `A-Z0-9` using `crypto.randomInt`. Uniqueness is enforced by the caller under the lock.

### 6.5 `src/lib/http.js`

- `json(data, status = 200)` returns `NextResponse.json(data, { status })`.
- `errorResponse(err)`:
  - If `err instanceof AppError`: return its status, code, message, details.
  - Otherwise: log the error on the server and return 500 `{ code: "INTERNAL_ERROR", message: "Unexpected error." }`. Never leak stack traces.
- `withErrorHandling(handler)` wraps a route handler and converts thrown errors.
- `readJsonBody(request)` parses JSON. Malformed JSON or a non-object body throws `AppError(400, "VALIDATION_ERROR", ...)`.
- `requireIdempotencyKey(request)` reads the `Idempotency-Key` header. It must be 1 to 128 printable characters. Missing or invalid throws 400 `IDEMPOTENCY_KEY_REQUIRED` or `VALIDATION_ERROR`.

Commit: `feat: add errors, config, money, ids, and http helpers`

---

## 7. Phase P3: File Store and Concurrency Control

This is the most important file. Get it exactly right.

### 7.1 `src/lib/store/file-store.js`

Responsibilities:
1. Resolve data directory: `process.env.DATA_DIR` if set, else `<cwd>/data`. Read the env var on every call (do not cache at module load) so tests can change it.
2. `readState()`:
   - If `store.json` is missing, create it from `data/seed/products.json` with empty arrays, then return it.
   - Parse JSON and return it. Parse errors are fatal (throw). Do not silently reset.
3. `writeStateAtomic(state)`:
   - Write to `store.json.tmp-<pid>-<random>` in the same directory.
   - Then `fs.rename(tmp, store.json)`.
   - On Windows, `rename` can fail with `EPERM` or `EBUSY` because of antivirus or indexing. Retry up to 3 times with a 20 ms delay, then rethrow.
4. `withLock(fn)`: a module-level promise chain. Store the chain on `globalThis` so Next.js dev hot reload cannot create a second lock.

```js
const g = globalThis;
g.__uniblox_store_lock ??= Promise.resolve();

export function withLock(fn) {
  const run = g.__uniblox_store_lock.then(fn, fn);
  g.__uniblox_store_lock = run.catch(() => {});
  return run;
}
```

5. `transact(mutator)` is the **only** write path:

```js
export function transact(mutator) {
  return withLock(async () => {
    const state = await readState();
    const { nextState, result } = await mutator(state);
    if (nextState) await writeStateAtomic(nextState);
    return result;
  });
}
```

Rules:
- If the mutator throws, nothing is written. This is how failed checkouts leave coupons and stock untouched.
- A mutator that does not change anything returns `{ nextState: null, result }` so it does not write. This keeps repeated report and read requests from mutating state.
- Read-only endpoints call `readState()` directly (no lock). This is safe because writes are atomic renames.

Acceptance (unit-tested in P6):
- A thrown error inside `transact` leaves `store.json` byte-identical.
- 20 concurrent `transact` calls that each increment a counter end at exactly 20.

Commit: `feat: add file-backed store with atomic writes and mutex`

---

## 8. Phase P4: Domain Logic

All functions take `state` (plain object) and return `{ nextState, result }` or throw `AppError`. Clone with `structuredClone(state)` before mutating, so a thrown error cannot leave partial changes in memory.

### 8.1 `src/lib/domain/catalog.js`

- `listProducts(state)` returns `[{ id, name, priceCents, stock, inStock }]`. Use `stock > 0` for `inStock`.
- `findProduct(state, productId)` throws 404 `PRODUCT_NOT_FOUND` if missing.

### 8.2 `src/lib/domain/cart.js`

Cart shape:

```json
{
  "id": "uuid",
  "status": "OPEN",
  "orderId": null,
  "createdAt": "...",
  "lines": [ { "productId": "prod_001", "quantity": 2, "unitPriceCentsAtAdd": 2500 } ]
}
```

Functions:
- `createCart(state)`: 201 path. Returns the new cart.
- `getCartView(state, cartId)`: returns
  ```json
  {
    "id": "...", "status": "OPEN", "orderId": null,
    "lines": [ { "productId", "name", "quantity", "unitPriceCents", "lineTotalCents", "unitPriceCentsAtAdd", "priceChangedSinceAdded", "stock" } ],
    "subtotalCents": 0, "itemCount": 0
  }
  ```
  `unitPriceCents` is the current price. `lineTotalCents = unitPriceCents * quantity`.
- `addItem(state, cartId, productId, quantity)`:
  - Validate `quantity` is an integer 1..99 (400 `VALIDATION_ERROR`).
  - Cart must be `OPEN` (409 `CART_NOT_OPEN`).
  - Product must exist (404 `PRODUCT_NOT_FOUND`).
  - If the line exists, the new total is `existing + quantity`. Otherwise it is `quantity`.
  - New total must be <= 99 (400 `VALIDATION_ERROR`) and <= `product.stock` (409 `INSUFFICIENT_INVENTORY` with `details: { productId, available: stock }`).
  - Existing line keeps its original `unitPriceCentsAtAdd`. New line stores the current price.
- `setItemQuantity(state, cartId, productId, quantity)`: PATCH. Same validation. Must already have the line (404 `CART_ITEM_NOT_FOUND`). Quantity must be <= stock.
- `removeItem(state, cartId, productId)`: DELETE. Missing line returns 404 `CART_ITEM_NOT_FOUND`. A cart in `CHECKED_OUT` returns 409.

Note: `addItem` with `quantity` 0 or negative is rejected by validation. Remove uses DELETE, not quantity 0.

### 8.3 `src/lib/domain/coupons.js`

- `milestoneFor(successfulOrderCount, n)` returns `Math.floor(count / n)`.
- `eligibleMilestone(state, n)`:
  - `m = milestoneFor(state.orders.length, n)`.
  - For `k` from 1 to `m`, return the first `k` with no coupon where `coupon.milestone === k`.
  - If none, return `null`.
- `generateCoupon(state, n, discountPercent)`:
  - Find `eligibleMilestone`. If null, throw 409 `NO_ELIGIBLE_MILESTONE` with `details: { orderCount, nextMilestoneAt }`.
  - Create coupon: `{ code, milestone, discountPercent, status: "AVAILABLE", createdAt, redeemedAt: null, redeemedByOrderId: null }`.
  - Code must be unique in `state.coupons`. Retry generation up to 5 times on collision.
- `validateCouponForCheckout(state, code)`:
  - Not found: 422 `COUPON_INVALID`.
  - `status === "REDEEMED"`: 409 `COUPON_ALREADY_REDEEMED`.
  - Otherwise return the coupon.

Coupon states: `AVAILABLE` then `REDEEMED`. Terminal. No other transitions.

### 8.4 `src/lib/domain/checkout.js`

`checkout(state, { cartId, idempotencyKey, couponCode, now, config })`. Steps, in this exact order. Order matters.

1. **Idempotency replay:** if any `state.orders` entry has `idempotencyKey === key`:
   - If its `cartId === cartId`, return `{ replayed: true, order }` (no state change).
   - Else throw 422 `IDEMPOTENCY_KEY_REUSED`.
2. **Cart checks:** cart must exist (404 `CART_NOT_FOUND`). If `status === "CHECKED_OUT"`, throw 409 `CART_NOT_OPEN`.
3. **Cart not empty:** no lines means 422 `CART_EMPTY`.
4. **Load current products** for each line. Missing product means 404 `PRODUCT_NOT_FOUND`.
5. **Inventory:** for each line, if `quantity > product.stock`, collect it. If any are collected, throw 409 `INSUFFICIENT_INVENTORY` with `details.items = [{ productId, requested, available }]`. Report all short lines, not just the first.
6. **Coupon (optional):** if `couponCode` is present, call `validateCouponForCheckout`. Errors thrown here leave the coupon AVAILABLE because nothing is written.
7. **Compute totals:**
   - `lines[i] = { productId, name, quantity, unitPriceCents: product.priceCents, lineTotalCents }`.
   - `subtotalCents = sum(lineTotalCents)`.
   - `discountPercent = coupon ? coupon.discountPercent : 0`.
   - `discountCents = computeDiscountCents(subtotalCents, discountPercent)`.
   - `totalCents = subtotalCents - discountCents`.
8. **Commit (only after all checks pass):**
   - Decrement `product.stock` by quantity for each line.
   - Create order: `{ id, idempotencyKey, cartId, status: "PLACED", lines, subtotalCents, couponCode, discountPercent, discountCents, totalCents, currency, createdAt }`. This is a snapshot. It does not reference live product data.
   - Mark the coupon `REDEEMED` with `redeemedByOrderId` and `redeemedAt`.
   - Set cart `status = "CHECKED_OUT"` and `orderId`.
9. Return `{ replayed: false, order }`.

The route layer maps `replayed` to HTTP 200 and `replayed: false` to HTTP 201.

Steps 1 to 7 only read, and step 8 is the only mutation, so a thrown error means no partial state. This is the core invariant for "failed checkout consumes nothing."

### 8.5 `src/lib/domain/orders.js`

- `getOrder(state, orderId)` returns the stored order snapshot or 404 `ORDER_NOT_FOUND`.

### 8.6 `src/lib/domain/report.js`

`buildReport(state, config)` is **pure** and read-only:

```json
{
  "orderCount": 0,
  "quantityByProduct": [ { "productId": "prod_001", "name": "Classic Tee", "quantity": 3 } ],
  "grossRevenueCents": 0,
  "totalDiscountCents": 0,
  "netRevenueCents": 0,
  "coupons": { "generated": 0, "available": 0, "redeemed": 0 },
  "nextMilestoneAtOrderCount": 5,
  "currency": "USD"
}
```

- `quantityByProduct` sums quantities from `state.orders[].lines`. Use the snapshot name, not current product data.
- `grossRevenueCents = sum(order.subtotalCents)`.
- `totalDiscountCents = sum(order.discountCents)`.
- `netRevenueCents = sum(order.totalCents)`. Must equal `gross - discount` (assert it in tests).
- `coupons.generated = coupons.length`, `available = status AVAILABLE`, `redeemed = status REDEEMED`.
- `nextMilestoneAtOrderCount = (floor(orderCount / n) + 1) * n`.

Commit: `feat: add domain logic for cart, checkout, coupons, and reporting`

---

## 9. Phase P5: API Routes

Every handler is wrapped with `withErrorHandling`. Every mutation calls `transact`. Every read calls `readState()`.

| Method | Path | Behavior | Success |
|---|---|---|---|
| GET | `/api/products` | list products | 200 `{ products: [...] }` |
| POST | `/api/carts` | create cart | 201 cart view |
| GET | `/api/carts/:cartId` | cart view | 200 |
| POST | `/api/carts/:cartId/items` | body `{ productId, quantity }`, merges into an existing line | 201 if new line, 200 if merged. Return cart view |
| PATCH | `/api/carts/:cartId/items/:productId` | body `{ quantity }`, sets absolute quantity | 200 cart view |
| DELETE | `/api/carts/:cartId/items/:productId` | remove line | 200 cart view (use 200, not 204, so the client gets the updated cart) |
| POST | `/api/carts/:cartId/checkout` | header `Idempotency-Key`, optional body `{ couponCode }` | 201 new order, or 200 replay. Body is the order |
| GET | `/api/orders/:orderId` | order snapshot | 200 |
| POST | `/api/admin/coupons` | generate eligible coupon | 201 coupon |
| GET | `/api/admin/coupons` | list coupons (admin) | 200 `{ coupons: [...] }` |
| GET | `/api/admin/report` | summary report | 200 report |

Route rules:
- `transact` is called with a mutator that calls the domain function. The domain function returns `{ nextState, result }`.
- Config is loaded once via `config.js`.
- `checkout` route reads `couponCode` from the optional JSON body. An empty body is allowed. Invalid JSON returns 400.
- Do not return the internal `replayed` flag in the response body. Use the status code only.

Smoke check after P5 (manual, PowerShell with `curl.exe`):
```powershell
npm run dev
curl.exe http://localhost:3000/api/products
curl.exe -X POST http://localhost:3000/api/carts
```

Commit: `feat: add REST API route handlers`

---

## 10. Phase P6: Automated Tests

Rules: a few focused tests that would fail on a wrong implementation. Do not test constants, exports, or framework behaviour. Put test helpers in the test files, not in a new folder.

Test setup: each test file sets `process.env.DATA_DIR` to a fresh temp directory in `beforeEach` (use `fs.mkdtemp`) and calls `readState()` to seed it. Import domain functions and `transact` directly.

### 10.1 `tests/money.test.js`
- `computeDiscountCents(1999, 10) === 199` and total is `1800`. Proves no float rounding.
- `computeDiscountCents(x, 100) === x`, so total is 0 and never negative.
- `computeDiscountCents(x, 0) === 0`.

### 10.2 `tests/cart.test.js`
- Adding quantity 0, -1, 1.5, 100 is rejected with `VALIDATION_ERROR`. Cart unchanged.
- Adding unknown product returns `PRODUCT_NOT_FOUND`.
- Adding more than stock returns `INSUFFICIENT_INVENTORY` with `details.available`.
- Price change after add: `priceChangedSinceAdded` is true, and checkout charges the new price.

### 10.3 `tests/coupons.test.js`
- With n = 5: 4 orders then generate returns `NO_ELIGIBLE_MILESTONE`. 5 orders then generate returns a coupon with milestone 1. Generate again returns `NO_ELIGIBLE_MILESTONE`.
- A failed checkout that uses a coupon (for example insufficient stock) leaves the coupon `AVAILABLE`.
- A successful checkout marks the coupon `REDEEMED` and a second use returns `COUPON_ALREADY_REDEEMED`.

### 10.4 `tests/checkout.concurrency.test.js` (required by the assignment)
Each test uses `Promise.all` and real `transact` calls.
1. **No oversell:** product `prod_003` with stock 2. Ten carts each add 1 unit, then all ten checkout concurrently with distinct idempotency keys. Expect exactly 2 successes, 8 `INSUFFICIENT_INVENTORY`, final stock 0 (never negative).
2. **Repeated request:** one cart with 1 unit. Five concurrent checkouts with the **same** `Idempotency-Key`. Expect exactly one order ID returned across all responses, stock decremented once, one order in `state.orders`.
3. **Coupon race:** two carts, same coupon code, concurrent checkouts. Expect exactly one `PLACED` order with the coupon, the other fails with `COUPON_ALREADY_REDEEMED`, coupon status `REDEEMED`.
4. **Concurrent coupon generation:** 5 concurrent `generateCoupon` calls at the same milestone. Expect exactly one coupon for that milestone.
5. **Retry after timeout:** checkout succeeds, then the same request (same key, same cart) is repeated. Expect 200 replay, same order ID, no second order.
6. **Cart reuse:** after checkout with key A, a checkout with key B on the same cart returns `CART_NOT_OPEN`.

### 10.5 `tests/report.test.js`
- After several orders with discounts: `netRevenueCents === grossRevenueCents - totalDiscountCents`.
- Coupon counts reconcile: `generated === available + redeemed`.
- Calling `buildReport` twice produces identical output, and `store.json` bytes are unchanged by the read (compare file contents before and after).

Run: `npm test`. All tests must pass, and the concurrency tests must pass repeatedly. Run `npm test` 3 times to check for flakiness.

Commit: `test: add business rule and concurrency tests`

---

## 11. Phase P7: Frontend (Optional, Keep Small)

Purpose: demonstrate backend behaviour, not to add features. Only start this after P6 passes.

### 11.1 Styling rules (Tailwind v4)
- Replace `src/app/globals.css` with:
  ```css
  @import "tailwindcss";

  @theme {
    --color-*: initial;
    --color-black: #000000;
    --color-white: #ffffff;
    --color-gray-100: #f5f5f5;
    --color-gray-300: #d4d4d4;
    --color-gray-500: #737373;
    --color-gray-700: #404040;
  }

  body {
    background: var(--color-white);
    color: var(--color-black);
  }
  ```
  `--color-*: initial` removes the default palette, so colour utilities like `bg-red-500` do not exist. Remove any `prefers-color-scheme: dark` block from the scaffold.
- Use only `black`, `white`, and `gray-*` utilities. Show errors with bold text and a black border, not red. Show success with a black border, not green.
- Layout: centered `max-w-4xl`, `border border-black`, `rounded-none` or `rounded-md`. No shadows of colour.
- Check `src/app/layout.js` for any coloured classes and remove them.

### 11.2 `src/app/page.js` (shop, client component)
- On load: `GET /api/products`, create cart with `POST /api/carts`, store `cartId` in `localStorage`.
- Show product list with stock. Buttons call `POST /api/carts/:id/items`.
- Show cart with `GET /api/carts/:id`. Show price-change flag and totals.
- Checkout form: optional coupon input, button sends `POST /api/carts/:id/checkout` with a `Idempotency-Key` generated once per attempt (`crypto.randomUUID()`), stored in state until the response arrives, so a retry reuses it.
- After a successful order, create a new cart.

### 11.3 `src/app/admin/page.js`
- Button "Generate coupon" calls `POST /api/admin/coupons`. Show the code or the `NO_ELIGIBLE_MILESTONE` message.
- Button "Refresh report" calls `GET /api/admin/report` and shows a table.

Validation: open `http://localhost:3000` and `/admin`, and complete the full flow once. Check the browser console for errors. Use the browser tools (openBrowserPage, screenshotPage) to verify the page renders and uses only black and white.

Commit: `feat: add minimal black and white shop and admin pages`

---

## 12. Phase P8: Documentation

### 12.1 `README.md` (replace scaffold content)
Sections, in order:
1. What this is (one paragraph).
2. Requirements: Node version (use the version that `next@16` supports; check `package.json` engines and `node -v`).
3. Setup: `npm install`, `npm run db:reset`.
4. Run: `npm run dev`, then `npm test`.
5. Configuration: edit `data/seed/config.json`, then run `npm run db:reset`.
6. API reference: each endpoint with method, path, request example, success response, error codes (table from section 1.2).
7. Admin endpoints are marked **(admin)**.
8. Example `curl.exe` commands (Windows PowerShell) for a full flow: create cart, add item, checkout with idempotency key, generate coupon, report.

### 12.2 `DECISIONS.md`
Required sections (from requirements.md). Use the decision template from requirements.md. Cover at least:
1. Invariants: stock never negative; each milestone yields at most one coupon; coupon redeemed at most once; cart checked out at most once; order totals equal the snapshot; report equals sum of orders and coupons.
2. Ambiguities and chosen semantics: section 0 table D1 to D17.
3. Material decisions (at least 5, with alternatives): JSON file store vs SQLite; single file vs many files; mutex vs optimistic versioning; idempotency key required vs cart-status only; soft stock check at add vs reservation at add; price change policy; floor rounding; admin-triggered coupon generation vs automatic.
4. Transaction, concurrency, idempotency strategy: section 7 and 8.4.
5. Money and rounding rules: section 6.3 and D5 and D6.
6. Error model: section 1.
7. Deferred work: auth, payment, reservations with expiry, expiring coupons, multiple coupons per order, pagination, audit log, Idempotency key expiry, cart expiry.
8. Multi-instance and production evolution: replace file store with PostgreSQL. Use `UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1` for atomic inventory. Store coupons with a unique `(milestone)` constraint and `UPDATE coupons SET status='REDEEMED' WHERE code=$1 AND status='AVAILABLE'` with row count check. Idempotency key unique index on orders. Checkout in one DB transaction at `SERIALIZABLE` or with explicit row locks (`SELECT ... FOR UPDATE`). Keep the domain functions; swap only the store.
9. AI usage: record one real example where AI output was rejected or changed. Do not paste transcripts.
10. Time spent: state the approximate time honestly.
11. What to examine first with 2 more hours: concurrency under real multiple processes, and the coupon milestone counting rule.

Commit: `docs: add README and DECISIONS`

---

## 13. Phase P9: Final Verification

Run in this order. Stop at the first failure and fix it.

1. `npm run db:reset`
2. `npm test` (run 3 times, all green)
3. `npm run lint`
4. `npm run build`
5. `npm run dev`, then in a second PowerShell:
   - `curl.exe http://localhost:3000/api/products`: 6 products, `prod_003` stock 2.
   - Create cart, add `prod_003` quantity 3: expect 409 `INSUFFICIENT_INVENTORY`.
   - Add `prod_003` quantity 1, checkout with `Idempotency-Key: test-1` twice: first 201, second 200 with same order ID.
   - Admin report: `orderCount` 1, `netRevenueCents === grossRevenueCents - totalDiscountCents`.
6. Confirm no colour utilities in source: grep `src/` for `red-|green-|blue-|yellow-|amber-|emerald-|indigo-|purple-|orange-|pink-` (must return no matches).
7. Confirm `data/store.json` is not tracked: `git ls-files data/store.json` returns nothing.
8. Clean up temp directories created by tests and any `*.tmp*` files in `data/`.

Final commit if anything changed: `chore: final verification fixes`

---

## 14. Commit Plan

| # | Message |
|---|---|
| 1 | `chore: set up repo, test runner, and ignore runtime data` |
| 2 | `feat: add seed data, config, and reset script` |
| 3 | `feat: add errors, config, money, ids, and http helpers` |
| 4 | `feat: add file-backed store with atomic writes and mutex` |
| 5 | `feat: add domain logic for cart, checkout, coupons, and reporting` |
| 6 | `feat: add REST API route handlers` |
| 7 | `test: add business rule and concurrency tests` |
| 8 | `feat: add minimal black and white shop and admin pages` |
| 9 | `docs: add README and DECISIONS` |

Each commit message should end with the trailer:
`Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`

---

## 15. Known Limits (state these in DECISIONS.md)

- The file store and mutex work only for **one Node process**. Two `next start` processes writing the same `data/store.json` would race. This is the main production gap and is addressed in DECISIONS.md section 8.
- Whole-file rewrite per write. Fine for this assignment's data size, not for production.
- No authentication on admin endpoints.
- No payment integration. Successful checkout is treated as payment success.
- Price-change policy: checkout charges the current price (D7).
- Stock is not reserved while a cart is open (D8). Two carts can both show an item, and only the first checkout wins.

---

## 16. Quick Reference: Checkout Algorithm (for AI prompts)

```
transact(state =>
  if idempotencyKey matches an existing order:
      same cart -> return order (replayed)
      other cart -> 422 IDEMPOTENCY_KEY_REUSED
  cart missing -> 404
  cart CHECKED_OUT -> 409 CART_NOT_OPEN
  cart empty -> 422 CART_EMPTY
  each line: product missing -> 404; collect shortages
  any shortage -> 409 INSUFFICIENT_INVENTORY (all items listed)
  couponCode given -> must exist (422) and be AVAILABLE (409)
  compute subtotal, discount = floor(subtotal * pct / 100), total = subtotal - discount
  decrement stock; push order snapshot; mark coupon REDEEMED; close cart
  return new state + order (201)
)
```

Any throw before the final line means nothing is written.
