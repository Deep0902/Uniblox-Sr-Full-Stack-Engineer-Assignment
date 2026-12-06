# Checkout and Rewards: Verification Guide

This is a requirement-oriented checklist for the current implementation. It separates checks that can be performed in the shop/admin UI from checks that need direct API requests. A green UI walkthrough alone does **not** verify retries, invalid input, or concurrent requests.

The chosen behavior to keep in mind while testing is documented in `DECISIONS.md` and the API shapes/status codes are in `README.md`: checkout uses the current product price, cart stock checks are advisory, only a successful checkout consumes stock/coupons, discounts round down to cents, and coupon generation is administrator-triggered.

## 1. Start from a known state

1. Use Node.js 20.9+ and install dependencies with `npm install` if needed.
2. From the repository root, run `npm run db:reset`. **This resets `data/store.json` and deletes test data in that store.** Do this only when you are ready to start a fresh test run.
3. Run `npm run dev` and open `http://localhost:3000`.
4. The default configuration is `orderMilestoneN: 5`, `discountPercentX: 10`, `currency: "USD"`. Seed products include six products; the Enamel Mug (`prod_003`) has 2 units, and the Wool Beanie (`prod_005`) has 0.
5. Open `/admin` in a second tab when instructed below. Admin operations are intentionally unauthenticated in this assignment.

For repeatable scenarios, reset the store between sections where indicated. Do not edit `data/store.json` while the server is running. If you change `data/seed/config.json` for an alternate configuration test, restart the server and reset the store; restore the original configuration afterward.

## 2. Main UI walkthrough

### A. Product list and cart lifecycle

On `/`:

1. Confirm the seeded product names, prices, and stock appear. The Beanie should say **Out of stock**; the Mug should show **2 in stock**.
2. Click **Add 1** for Classic Tee twice. Confirm the cart has one Tee line at quantity 2, line total `$50.00`, subtotal `$50.00`, and item count 2. Adding an existing product merges it into one line.
3. Add a Canvas Tote. Confirm the subtotal becomes `$68.00` and item count 3.
4. Use the Tee `−` / `+` controls and confirm quantity, line total, subtotal, and item count recalculate. At quantity 1, `−` should be disabled.
5. Click **Remove** for the Tote. Confirm it disappears and totals update. Remove the Tee too and confirm the empty-cart message and zero subtotal.
6. Add the Mug once, increase it to 2, and try to increase it to 3. Expect an `INSUFFICIENT_INVENTORY` error and the cart to remain at 2; the add/update failure must not partially change the cart. Remove the Mug afterward.
7. Try **Add 1** for the out-of-stock Beanie. Expect an `INSUFFICIENT_INVENTORY` error and no Beanie line.
8. Reload the page. The current open cart should be recovered from browser storage. Its lines/totals should still match.

The UI only exposes one-at-a-time quantity changes. Quantity boundaries, malformed payloads, unknown IDs, and missing cart lines are in the API-only checklist below.

### B. Successful checkout and milestone coupon

Continue with an empty cart from section A:

1. Add one Desk Notebook (`$8.99`) and click **Checkout** without a coupon.
2. Confirm the success notice shows an order ID, the **Last order** section shows one Notebook, subtotal `$8.99`, discount `$0.00`, and total `$8.99`. The page should switch to a new empty cart and refresh product stock.
3. Repeat the same one-Notebook checkout four more times, using the new cart created after each checkout. These are five successful orders total.
4. Open `/admin`. Confirm **Orders placed** is 5, gross/net revenue are `$44.95`, discounts are `$0.00`, Notebook quantity is 5, and the next milestone is 10.
5. Before generating, click **Generate coupon** once. Expect an error for `NO_ELIGIBLE_MILESTONE`; the report and coupon list should remain unchanged.
6. Click **Generate coupon** again. Expect a generated code at milestone 1 for 10% off. Confirm the coupon appears as `AVAILABLE`; report counts should be generated 1 / available 1 / redeemed 0.
7. Return to `/`, add one Mug (`$12.99`), enter the coupon code, and check out.
8. Confirm the order shows subtotal `$12.99`, discount `$1.29` (10% rounded down to cents), and total `$11.70`. The coupon is one-use and the cart is replaced with a new empty cart.
9. Return to `/admin` and refresh. Expected totals for this clean run: 6 orders, Notebook quantity 5, Mug quantity 1, gross `$57.94`, discounts `$1.29`, net `$56.65`, coupons generated 1 / available 0 / redeemed 1, next milestone 10. The coupon row should say `REDEEMED` and identify the order.
10. Try the redeemed code in a new cart with an item. Expect `COUPON_ALREADY_REDEEMED`; no order should be created and the cart should stay open. Refresh the admin report and confirm its totals did not change.

### C. Coupon code normalization and report stability

After generating a fresh available coupon (reset first if necessary):

1. Enter the code in lowercase and with leading/trailing spaces. Checkout should accept it; the order should contain the normalized uppercase code.
2. Visit `/admin`, note all report values, click **Refresh report** several times, and confirm neither the report nor coupon statuses/counts change just from reads.
3. Confirm `generated = available + redeemed`; confirm gross revenue minus total discounts equals net revenue.

For an untouched initial state, an empty cart cannot be checked out from the UI because the Checkout button is disabled. Verify `CART_EMPTY` through the API instead.

## 3. API-only cases (required for meaningful coverage)

Use the request examples in `README.md` (PowerShell `curl.exe`) or send requests from the browser's developer console. API base is `http://localhost:3000/api`. Inspect the HTTP status as well as `error.code`; the stable error code is more useful than the human-readable message. Reset the store between independent cases if they depend on specific stock/order counts.

| Scenario | Request/setup | Expected result and invariant |
|---|---|---|
| Cart creation/retrieval | `POST /carts`, then `GET /carts/:cartId` | 201 then 200; same open cart ID, empty lines, zero totals. Unknown cart GET is 404 `CART_NOT_FOUND`. |
| Add, merge, update, remove | Add a valid product; add it again; PATCH its quantity; DELETE it | New line is 201, merge is 200; PATCH/DELETE return updated cart. Missing line PATCH/DELETE is 404 `CART_ITEM_NOT_FOUND`. |
| Invalid cart inputs | POST with missing/wrong-type product or quantity; try quantity 0, negative, fractional, or 100; PATCH likewise; try merged quantity >99 | 400 `VALIDATION_ERROR`; existing cart remains unchanged. Unknown product is 404 `PRODUCT_NOT_FOUND`. |
| Empty checkout | Create an empty cart and POST checkout with an idempotency key | 422 `CART_EMPTY`; no order, stock, or coupon changes. |
| Checkout header/body validation | Omit `Idempotency-Key`; try empty, non-printable, or >128-character key; send malformed JSON/wrong body shape | Missing key is 400 `IDEMPOTENCY_KEY_REQUIRED`; invalid key/body is 400 `VALIDATION_ERROR`. |
| Idempotent replay | Add an item, checkout with key `repeat-1`, then repeat the exact request with that same key and cart | First response 201; replay 200 with the exact same order ID and totals. Stock/order count change only once. |
| Key bound to cart | Create two carts and use the same key to check out each | First succeeds; second is 422 `IDEMPOTENCY_KEY_REUSED`; it creates no order and consumes no stock/coupon. |
| Closed cart | After successful checkout, try add, PATCH, DELETE, or checkout with a new key on that cart | 409 `CART_NOT_OPEN`; no second order or inventory change. Replaying the original key/cart must still return the original order. |
| Current stock at checkout | Two carts each add the same available limited Mug quantity while its stock is still 2; check out one cart for 2, then the other | First succeeds, second is 409 `INSUFFICIENT_INVENTORY` with shortage details. Inventory never drops below 0; failed cart remains open. |
| Checkout all shortage details | Construct a cart with multiple product lines whose stock becomes insufficient before checkout | 409 `INSUFFICIENT_INVENTORY`; `details.items` includes every insufficient line. No line stock is decremented and no order is written. |
| Invalid coupon | Checkout a non-empty cart with an unknown coupon code | 422 `COUPON_INVALID`; cart/order/stock unchanged. Coupon strings are trimmed and uppercased; empty string means no coupon. |
| Coupon preserved after failure | Have an available coupon and a non-empty cart that will fail checkout (for example, make another cart consume the last Mug after the first cart added it). Submit the available coupon with the failing checkout, then inspect `GET /admin/coupons` | Failed checkout returns `INSUFFICIENT_INVENTORY`; coupon remains `AVAILABLE`, no order is created, and no stock is consumed by the failed request. |
| Coupon eligibility/uniqueness | Try `POST /admin/coupons` before order N; then after N successful orders, call it twice | Before N: 409 `NO_ELIGIBLE_MILESTONE`. At N: first call 201 and exactly one coupon for that milestone; next call 409. Failed orders do not count toward N. |
| Catch-up milestones | On a clean run with N=5, place 10 successful orders without generating coupons, then call generation three times | First two calls generate milestones 1 and 2, one coupon per call; third returns 409. No milestone is skipped or duplicated. |
| Coupon calculation/one-use | Redeem an available coupon on a subtotal such as `$12.99` at 10%; then use it on a second cart | First discount is 129 cents and total 1170 cents; second checkout is 409 `COUPON_ALREADY_REDEEMED`. No total is negative (also reason through/configure 100% as a boundary). |
| Order snapshot and lookup | Checkout, then change product catalog data in a controlled dev test and GET the order | `GET /orders/:orderId` returns the original product name/quantity/charged unit price/line total/subtotal/discount/total/currency, unchanged by later catalog updates. Unknown order is 404 `ORDER_NOT_FOUND`. |
| Report reconciliation | Place orders with and without coupons; request `GET /admin/report` repeatedly | Product quantities sum from placed order lines; gross is sum of order subtotals; discount is sum of order discounts; net is sum of order totals and equals gross minus discounts; coupon counts reconcile; GET does not mutate state. |
| Persistence | Create an open cart and place an order, stop and restart the single dev server without resetting, then retrieve them and refresh admin | Cart/order/report persist. Do not run multiple server processes: the file store/mutex only protects writes within one process. |

### Concurrency cases

The browser UI is not a reliable way to create overlapping requests. Use two carts prepared before the test and issue their requests at the same time (for example, `Promise.all` in the browser developer console or a small local script):

1. **Competing for stock:** start with a reset store. Create two carts, add 2 Mugs to each while stock is 2, then submit both checkouts concurrently with different idempotency keys. Exactly one should create an order; the other should get 409 `INSUFFICIENT_INVENTORY`. Final Mug stock is 0, not negative.
2. **Competing for one coupon:** generate one eligible coupon, prepare two non-empty carts, and submit both coupon checkouts concurrently with distinct keys. Exactly one should redeem the coupon; the other gets 409 `COUPON_ALREADY_REDEEMED`. Coupon status points to exactly one order.
3. **Same-key retries overlapping:** submit the same cart checkout several times concurrently with the same key. All successful responses identify the same order (one 201, replay responses 200); stock is consumed once and there is one order.
4. **Coupon generation overlap:** at an eligible milestone, issue multiple `POST /admin/coupons` requests concurrently. Exactly one should generate that milestone; the rest should report `NO_ELIGIBLE_MILESTONE`.

These are guarantees for the documented single Node process only. Running concurrent requests against multiple app processes is outside the current file-store design and is not a passing expectation.

## 4. Price/availability changes and boundary configuration

There is no UI or API operation for changing product prices or inventory. To verify these cases in a local-only controlled test, stop the dev server, back up `data/store.json`, make the specific test edit, restart, and restore/reset afterward. Never edit the store while the server is active.

- **Price changes after add:** add an item to an open cart, stop the server, update that product's `priceCents` in the store, restart and reload `/`. Cart should flag “Price changed” and show current price/totals. Checkout charges current price; the resulting order snapshot records that charged price.
- **Stock changes after add:** add a quantity while stock is sufficient, then lower stock below that cart quantity using the stopped-server procedure. Checkout must fail with `INSUFFICIENT_INVENTORY`, leaving cart open and creating no order.
- **Rounding/config:** the default 10% coupon on 1299 cents should be 129 cents (floor). If testing `discountPercentX: 0` or `100`, change the seed config, restart and reset; verify 0% produces no discount and 100% produces a zero (never negative) total. Restore the default `5` / `10` / `USD` config and reset after this test.

## 5. Error/status quick reference

- 400: `VALIDATION_ERROR`, `IDEMPOTENCY_KEY_REQUIRED`
- 404: `CART_NOT_FOUND`, `PRODUCT_NOT_FOUND`, `ORDER_NOT_FOUND`, `CART_ITEM_NOT_FOUND`
- 409: `CART_NOT_OPEN`, `INSUFFICIENT_INVENTORY`, `COUPON_ALREADY_REDEEMED`, `NO_ELIGIBLE_MILESTONE`
- 422: `CART_EMPTY`, `COUPON_INVALID`, `IDEMPOTENCY_KEY_REUSED`
- 500: `INTERNAL_ERROR` (unexpected failures should not expose a stack trace in the API response)

For every failed mutation, check both the error and the resulting state: cart, inventory, order count, coupon status, and report must not show a partial checkout.

## 6. Automated coverage / submission follow-up

The project scripts define `npm test` and Vitest is configured to discover `tests/**/*.test.js`, but a `tests/` directory was not present during this review. Add and run focused automated tests before treating this checklist as proof of correctness. Highest-value cases are: same-key replay, same-key/different-cart rejection, failed checkout leaves stock/coupon untouched, two checkouts competing for the last stock, two redemptions competing for one coupon, milestone generation uniqueness/catch-up, and report reconciliation. Include at least one concurrent or repeated-operation test as required by the assignment.

The manual UI walkthrough demonstrates the customer/admin experience, but it does not substitute for API assertions or automated concurrency tests. The project is explicitly single-process; multi-instance safety, admin authentication, real payment, and UI controls for editing catalog data are not implemented requirements for this demo.