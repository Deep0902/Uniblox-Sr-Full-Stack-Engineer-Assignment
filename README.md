# Checkout and Rewards Service

A small ecommerce backend built with Next.js App Router route handlers. Customers create carts, add products, and check out; every *n*th successfully placed order unlocks one admin-generated coupon for *x*% off. The focus is predictable behaviour under retries and concurrency: checkout is idempotent, inventory cannot be oversold, and coupons cannot be double-redeemed or lost by a failed checkout. State is persisted to a single JSON file with atomic writes and an in-process mutex. A minimal black-and-white shop (`/`) and admin page (`/admin`) demonstrate the API.

Design rationale, invariants, and trade-offs are in [DECISIONS.md](./DECISIONS.md).

## Requirements

- Node.js 20.9 or newer (required by Next.js 16). Developed on Node 24.
- npm.

## Setup

```powershell
npm install
npm run db:reset
```

`db:reset` writes `data/store.json` from `data/seed/products.json` with empty carts, orders, and coupons. If the file is missing, the server also creates it on first request.

## Run

```powershell
npm run dev      # http://localhost:3000 (shop) and http://localhost:3000/admin
npm test         # Vitest, tests live in tests/
```

Production build: `npm run build` then `npm start`. Run a **single** Node process; the file store is not safe across processes (see DECISIONS.md).

## Configuration

Edit `data/seed/config.json`, then restart the server (and run `npm run db:reset` for a clean state):

```json
{ "orderMilestoneN": 5, "discountPercentX": 10, "currency": "USD" }
```

| Key | Rule |
|---|---|
| `orderMilestoneN` | Integer >= 1. A coupon becomes available after every *n*th placed order. |
| `discountPercentX` | Integer 0..100. Percent off the whole order subtotal. |
| `currency` | Non-empty string, informational. |

Optional environment variables: `DATA_DIR` (directory that holds `store.json`, default `./data`) and `CONFIG_PATH` (default `./data/seed/config.json`).

## Seed products

| ID | Name | Price | Stock |
|---|---|---|---|
| `prod_001` | Classic Tee | $25.00 | 50 |
| `prod_002` | Canvas Tote | $18.00 | 30 |
| `prod_003` | Enamel Mug | $12.99 | **2** (limited) |
| `prod_004` | Steel Water Bottle | $34.99 | 15 |
| `prod_005` | Wool Beanie | $19.99 | **0** (out of stock) |
| `prod_006` | Desk Notebook | $8.99 | 100 |

## API reference

All money values are integer cents (`...Cents`). All bodies are JSON. Timestamps are ISO 8601.

### Error format

```json
{ "error": { "code": "INSUFFICIENT_INVENTORY", "message": "Not enough stock for prod_003.", "details": { "productId": "prod_003", "requested": 3, "available": 2 } } }
```

`details` is optional. Branch on `code`, not on `message`.

| HTTP | code | When |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Bad JSON, wrong type, quantity not an integer in 1..99, missing body field, malformed `Idempotency-Key` |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | Checkout without `Idempotency-Key` header |
| 404 | `CART_NOT_FOUND` | Unknown cart ID |
| 404 | `PRODUCT_NOT_FOUND` | Unknown product ID |
| 404 | `ORDER_NOT_FOUND` | Unknown order ID |
| 404 | `CART_ITEM_NOT_FOUND` | PATCH or DELETE for a product not in the cart |
| 409 | `CART_NOT_OPEN` | Modifying or checking out a `CHECKED_OUT` cart (with a new idempotency key) |
| 409 | `INSUFFICIENT_INVENTORY` | Add or checkout would exceed stock. At checkout `details.items` lists every short product |
| 409 | `COUPON_ALREADY_REDEEMED` | Coupon already used |
| 409 | `NO_ELIGIBLE_MILESTONE` | Admin coupon generation when no unrewarded milestone is reached |
| 422 | `CART_EMPTY` | Checkout of a cart with no lines |
| 422 | `COUPON_INVALID` | Coupon code does not exist |
| 422 | `IDEMPOTENCY_KEY_REUSED` | Same `Idempotency-Key` used for a different cart |
| 500 | `INTERNAL_ERROR` | Unexpected server error (no stack trace is returned) |

### Cart view (returned by every cart endpoint)

```json
{
  "id": "2f1c…",
  "status": "OPEN",
  "orderId": null,
  "createdAt": "2026-12-02T12:00:00.000Z",
  "lines": [
    {
      "productId": "prod_001",
      "name": "Classic Tee",
      "quantity": 2,
      "unitPriceCents": 2500,
      "lineTotalCents": 5000,
      "unitPriceCentsAtAdd": 2500,
      "priceChangedSinceAdded": false,
      "stock": 50
    }
  ],
  "subtotalCents": 5000,
  "itemCount": 2
}
```

`unitPriceCents` is the current price (what checkout will charge). `priceChangedSinceAdded` flags a price change since the line was first added.

### Endpoints

| Method | Path | Request | Success | Important errors |
|---|---|---|---|---|
| GET | `/api/products` | – | 200 `{ products: [{ id, name, priceCents, stock, inStock }] }` | – |
| POST | `/api/carts` | – | 201 cart view | – |
| GET | `/api/carts/:cartId` | – | 200 cart view | 404 `CART_NOT_FOUND` |
| POST | `/api/carts/:cartId/items` | `{ "productId": "prod_001", "quantity": 2 }` | 201 cart view if a new line was created, 200 if merged into an existing line | 400 `VALIDATION_ERROR`, 404 `CART_NOT_FOUND` / `PRODUCT_NOT_FOUND`, 409 `CART_NOT_OPEN` / `INSUFFICIENT_INVENTORY` |
| PATCH | `/api/carts/:cartId/items/:productId` | `{ "quantity": 3 }` (absolute) | 200 cart view | 400 `VALIDATION_ERROR`, 404 `CART_ITEM_NOT_FOUND`, 409 `CART_NOT_OPEN` / `INSUFFICIENT_INVENTORY` |
| DELETE | `/api/carts/:cartId/items/:productId` | – | 200 cart view | 404 `CART_ITEM_NOT_FOUND`, 409 `CART_NOT_OPEN` |
| POST | `/api/carts/:cartId/checkout` | Header `Idempotency-Key: <1..128 printable chars>`; optional body `{ "couponCode": "ABCDE12345" }` | 201 order (new), 200 order (replay of same key + same cart) | 400 `IDEMPOTENCY_KEY_REQUIRED`, 404 `CART_NOT_FOUND`, 409 `CART_NOT_OPEN` / `INSUFFICIENT_INVENTORY` / `COUPON_ALREADY_REDEEMED`, 422 `CART_EMPTY` / `COUPON_INVALID` / `IDEMPOTENCY_KEY_REUSED` |
| GET | `/api/coupons/:code` | – | 200 `{ code, discountPercent, status }` for an available coupon (read-only preview; code is trimmed/upper-cased) | 409 `COUPON_ALREADY_REDEEMED`, 422 `COUPON_INVALID` |
| GET | `/api/orders/:orderId` | – | 200 order | 404 `ORDER_NOT_FOUND` |
| POST | `/api/admin/coupons` **(admin)** | – | 201 coupon | 409 `NO_ELIGIBLE_MILESTONE` (`details: { orderCount, nextMilestoneAt }`) |
| GET | `/api/admin/coupons` **(admin)** | – | 200 `{ coupons: [...] }` | – |
| GET | `/api/admin/report` **(admin)** | – | 200 report | – |

Admin endpoints have no authentication (deferred, see DECISIONS.md).

#### Order

```json
{
  "id": "ord_9b0e…",
  "idempotencyKey": "test-1",
  "cartId": "2f1c…",
  "status": "PLACED",
  "lines": [ { "productId": "prod_003", "name": "Enamel Mug", "quantity": 1, "unitPriceCents": 1299, "lineTotalCents": 1299 } ],
  "subtotalCents": 1299,
  "couponCode": null,
  "discountPercent": 0,
  "discountCents": 0,
  "totalCents": 1299,
  "currency": "USD",
  "createdAt": "2026-12-02T12:01:00.000Z"
}
```

The order is a snapshot. `discountCents = floor(subtotalCents * discountPercent / 100)` and `totalCents = subtotalCents - discountCents`.

#### Coupon

```json
{ "code": "K7Q2M9XZ1A", "milestone": 1, "discountPercent": 10, "status": "AVAILABLE", "createdAt": "…", "redeemedAt": null, "redeemedByOrderId": null }
```

#### Report

```json
{
  "orderCount": 5,
  "quantityByProduct": [ { "productId": "prod_001", "name": "Classic Tee", "quantity": 3 } ],
  "grossRevenueCents": 12000,
  "totalDiscountCents": 0,
  "netRevenueCents": 12000,
  "coupons": { "generated": 1, "available": 1, "redeemed": 0 },
  "nextMilestoneAtOrderCount": 10,
  "currency": "USD"
}
```

## Example flow (Windows PowerShell, `curl.exe`)

```powershell
$base = "http://localhost:3000/api"

# Create a cart and capture its ID
$cart = curl.exe -s -X POST "$base/carts" | ConvertFrom-Json
$id = $cart.id

# Add an item (201 new line), then try to exceed stock (409 INSUFFICIENT_INVENTORY)
curl.exe -s -X POST "$base/carts/$id/items" -H "Content-Type: application/json" -d '{\"productId\":\"prod_003\",\"quantity\":1}'
curl.exe -s -X POST "$base/carts/$id/items" -H "Content-Type: application/json" -d '{\"productId\":\"prod_003\",\"quantity\":5}'

# Change quantity, view cart
curl.exe -s -X PATCH "$base/carts/$id/items/prod_003" -H "Content-Type: application/json" -d '{\"quantity\":2}'
curl.exe -s "$base/carts/$id"

# Checkout twice with the same key: 201 then 200 with the same order ID
curl.exe -s -i -X POST "$base/carts/$id/checkout" -H "Idempotency-Key: test-1"
curl.exe -s -i -X POST "$base/carts/$id/checkout" -H "Idempotency-Key: test-1"

# Checkout another cart with a coupon (code from the admin endpoint)
# curl.exe -s -X POST "$base/carts/<cartId>/checkout" -H "Idempotency-Key: test-2" -H "Content-Type: application/json" -d '{\"couponCode\":\"K7Q2M9XZ1A\"}'

# Admin: generate a coupon (409 until enough orders), list coupons, report
curl.exe -s -X POST "$base/admin/coupons"
curl.exe -s "$base/admin/coupons"
curl.exe -s "$base/admin/report"
```

In Windows PowerShell 5.1, inner double quotes in `-d` must be escaped as `\"` as shown above.
