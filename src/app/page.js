"use client";

import { useCallback, useEffect, useState } from "react";
import { callApi, describeError } from "@/lib/api-client";
import { computeDiscountCents, formatUsd } from "@/lib/money";

const CART_KEY = "uniblox.cartId";

async function createCart() {
  const res = await callApi("/api/carts", { method: "POST" });
  if (!res.ok) throw new Error(describeError(res.data, res.status));
  localStorage.setItem(CART_KEY, res.data.id);
  return res.data;
}

async function loadOrCreateCart() {
  const storedId = localStorage.getItem(CART_KEY);
  if (storedId) {
    const res = await callApi(`/api/carts/${storedId}`);
    if (res.ok && res.data.status === "OPEN") return res.data;
  }
  return createCart();
}

function Notice({ notice }) {
  if (!notice) return null;
  return (
    <div
      role={notice.kind === "error" ? "alert" : "status"}
      className={`rounded-lg border border-black p-3 ${notice.kind === "error" ? "font-bold" : ""}`}
    >
      {notice.kind === "error" ? "Error: " : ""}
      {notice.text}
    </div>
  );
}

export default function ShopPage() {
  const [products, setProducts] = useState([]);
  const [cart, setCart] = useState(null);
  const [notice, setNotice] = useState(null);
  const [couponCode, setCouponCode] = useState("");
  const [couponCheck, setCouponCheck] = useState(null);
  const [checkingCoupon, setCheckingCoupon] = useState(false);
  const [pendingKey, setPendingKey] = useState(null);
  const [lastOrder, setLastOrder] = useState(null);
  const [busy, setBusy] = useState(false);

  const refreshProducts = useCallback(async () => {
    const res = await callApi("/api/products");
    if (res.ok) setProducts(res.data.products);
    else
      setNotice({ kind: "error", text: describeError(res.data, res.status) });
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([callApi("/api/products"), loadOrCreateCart()])
      .then(([productsRes, loadedCart]) => {
        if (cancelled) return;
        if (productsRes.ok) setProducts(productsRes.data.products);
        setCart(loadedCart);
      })
      .catch((err) => {
        if (!cancelled) setNotice({ kind: "error", text: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function runCartAction(request) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await request();
      if (res.ok) setCart(res.data);
      else
        setNotice({ kind: "error", text: describeError(res.data, res.status) });
    } catch (err) {
      setNotice({ kind: "error", text: err.message });
    } finally {
      setBusy(false);
    }
  }

  const addItem = (productId) =>
    runCartAction(() =>
      callApi(`/api/carts/${cart.id}/items`, {
        method: "POST",
        body: { productId, quantity: 1 },
      }),
    );

  const setQuantity = (productId, quantity) =>
    runCartAction(() =>
      callApi(`/api/carts/${cart.id}/items/${productId}`, {
        method: "PATCH",
        body: { quantity },
      }),
    );

  const removeItem = (productId) =>
    runCartAction(() =>
      callApi(`/api/carts/${cart.id}/items/${productId}`, { method: "DELETE" }),
    );

  // Preview the coupon against the live catalog before checkout. This is a read-only
  // hint: the binding check still happens under the lock when the order is placed.
  const checkCoupon = useCallback(async (code) => {
    const normalized = code.trim().toUpperCase();
    if (!normalized) {
      setCouponCheck(null);
      return;
    }
    setCheckingCoupon(true);
    try {
      const res = await callApi(
        `/api/coupons/${encodeURIComponent(normalized)}`,
      );
      if (res.ok) {
        setCouponCheck({ kind: "valid", percent: res.data.discountPercent });
      } else {
        setCouponCheck({
          kind: "invalid",
          text: describeError(res.data, res.status),
        });
      }
    } catch (err) {
      setCouponCheck({ kind: "invalid", text: err.message });
    } finally {
      setCheckingCoupon(false);
    }
  }, []);

  const previewDiscountCents =
    couponCheck?.kind === "valid" && cart
      ? computeDiscountCents(cart.subtotalCents, couponCheck.percent)
      : 0;

  async function checkout(event) {
    event.preventDefault();
    // Reuse the key across retries of the same attempt so the server can deduplicate.
    const key = pendingKey ?? crypto.randomUUID();
    setPendingKey(key);
    setBusy(true);
    setNotice(null);
    try {
      const body = couponCode.trim()
        ? { couponCode: couponCode.trim() }
        : undefined;
      const res = await callApi(`/api/carts/${cart.id}/checkout`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body,
      });
      setPendingKey(null);
      if (!res.ok) {
        setNotice({ kind: "error", text: describeError(res.data, res.status) });
        return;
      }
      setLastOrder(res.data);
      setCouponCode("");
      setCouponCheck(null);
      setNotice({
        kind: "success",
        text: `Order ${res.data.id} placed${res.status === 200 ? " (replayed)" : ""}.`,
      });
      setCart(await createCart());
      await refreshProducts();
    } catch (err) {
      setNotice({
        kind: "error",
        text: `${err.message}. Retrying will reuse the same Idempotency-Key.`,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Notice notice={notice} />

      <section className="rounded-lg border border-black p-4">
        <h1 className="mb-3 text-xl font-bold">Products</h1>
        <ul className="divide-y divide-gray-300">
          {products.map((p) => (
            <li
              key={p.id}
              className="flex items-center justify-between gap-4 py-2"
            >
              <div>
                <div className="font-medium">{p.name}</div>
                <div className="text-sm text-gray-700">
                  {p.id} · {formatUsd(p.priceCents)} ·{" "}
                  {p.inStock ? `${p.stock} in stock` : "Out of stock"}
                </div>
              </div>
              <button
                type="button"
                onClick={() => addItem(p.id)}
                disabled={busy || !cart}
                className="rounded-md border border-black px-3 py-1 hover:bg-black hover:text-white disabled:opacity-50"
              >
                Add 1
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-lg border border-black p-4">
        <h2 className="mb-3 text-xl font-bold">Cart</h2>
        {!cart ? (
          <p className="text-gray-500">Loading cart…</p>
        ) : (
          <>
            <p className="mb-2 font-mono text-xs text-gray-500">
              Cart {cart.id}
            </p>
            {cart.lines.length === 0 ? (
              <p className="text-gray-500">Your cart is empty.</p>
            ) : (
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-black">
                    <th className="py-1">Product</th>
                    <th className="py-1">Unit</th>
                    <th className="py-1">Qty</th>
                    <th className="py-1">Line total</th>
                    <th className="py-1" />
                  </tr>
                </thead>
                <tbody>
                  {cart.lines.map((line) => (
                    <tr
                      key={line.productId}
                      className="border-b border-gray-300"
                    >
                      <td className="py-1">
                        {line.name ?? line.productId}
                        {line.priceChangedSinceAdded && (
                          <span className="ml-2 rounded border border-black px-1 text-xs font-bold">
                            Price changed (was{" "}
                            {formatUsd(line.unitPriceCentsAtAdd)})
                          </span>
                        )}
                      </td>
                      <td className="py-1">{formatUsd(line.unitPriceCents)}</td>
                      <td className="py-1">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            aria-label={`Decrease ${line.productId}`}
                            disabled={busy || line.quantity <= 1}
                            onClick={() =>
                              setQuantity(line.productId, line.quantity - 1)
                            }
                            className="rounded-md border border-black px-2 disabled:opacity-50"
                          >
                            −
                          </button>
                          <span className="w-6 text-center">
                            {line.quantity}
                          </span>
                          <button
                            type="button"
                            aria-label={`Increase ${line.productId}`}
                            disabled={busy}
                            onClick={() =>
                              setQuantity(line.productId, line.quantity + 1)
                            }
                            className="rounded-md border border-black px-2 disabled:opacity-50"
                          >
                            +
                          </button>
                        </div>
                      </td>
                      <td className="py-1">{formatUsd(line.lineTotalCents)}</td>
                      <td className="py-1 text-right">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => removeItem(line.productId)}
                          className="underline disabled:opacity-50"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-3 font-bold">
              Subtotal: {formatUsd(cart.subtotalCents)} ({cart.itemCount} items)
            </p>

            <form onSubmit={checkout} className="mt-4 flex flex-col gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col text-sm">
                  Coupon code (optional)
                  <div className="mt-1 flex items-center gap-2">
                    <input
                      value={couponCode}
                      onChange={(e) => {
                        setCouponCode(e.target.value);
                        setCouponCheck(null);
                      }}
                      onBlur={(e) => checkCoupon(e.target.value)}
                      className="rounded-md border border-black px-2 py-1 font-mono uppercase"
                      placeholder="ABCDE12345"
                    />
                    <button
                      type="button"
                      onClick={() => checkCoupon(couponCode)}
                      disabled={busy || checkingCoupon || !couponCode.trim()}
                      className="rounded-md border border-black px-4 py-1 hover:bg-black hover:text-white disabled:opacity-50"
                    >
                      {checkingCoupon ? "Checking…" : "Check"}
                    </button>
                    <button
                      type="submit"
                      disabled={busy || cart.lines.length === 0}
                      className="rounded-md border border-black bg-black px-4 py-1 text-white hover:bg-white hover:text-black disabled:opacity-50"
                    >
                      {pendingKey ? "Retry checkout" : "Checkout"}
                    </button>
                  </div>
                </label>
              </div>
              {couponCheck?.kind === "valid" && (
                <p
                  role="status"
                  className="rounded-md border border-black bg-gray-100 px-3 py-2 text-sm"
                >
                  Valid coupon — {couponCheck.percent}% off.{" "}
                  {cart.subtotalCents > 0 && (
                    <>
                      You will save{" "}
                      <strong>{formatUsd(previewDiscountCents)}</strong>, new
                      total{" "}
                      <strong>
                        {formatUsd(cart.subtotalCents - previewDiscountCents)}
                      </strong>
                      .
                    </>
                  )}
                </p>
              )}
              {couponCheck?.kind === "invalid" && (
                <p
                  role="alert"
                  className="rounded-md border border-black px-3 py-2 text-sm font-bold"
                >
                  {couponCheck.text}
                </p>
              )}
            </form>
          </>
        )}
      </section>

      {lastOrder && (
        <section className="rounded-lg border border-black p-4">
          <h2 className="mb-2 text-xl font-bold">Last order</h2>
          <p className="font-mono text-xs text-gray-500">{lastOrder.id}</p>
          <ul className="my-2 text-sm">
            {lastOrder.lines.map((l) => (
              <li key={l.productId}>
                {l.quantity} × {l.name} @ {formatUsd(l.unitPriceCents)} ={" "}
                {formatUsd(l.lineTotalCents)}
              </li>
            ))}
          </ul>
          <p>Subtotal: {formatUsd(lastOrder.subtotalCents)}</p>
          <p>
            Discount
            {lastOrder.couponCode
              ? ` (${lastOrder.couponCode}, ${lastOrder.discountPercent}%)`
              : ""}
            : −{formatUsd(lastOrder.discountCents)}
          </p>
          <p className="font-bold">Total: {formatUsd(lastOrder.totalCents)}</p>
        </section>
      )}
    </div>
  );
}
