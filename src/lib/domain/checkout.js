import { AppError } from "../errors";
import { newOrderId } from "../ids";
import { computeDiscountCents } from "../money";
import { findProduct } from "./catalog";
import { findCart } from "./cart";
import { validateCouponForCheckout } from "./coupons";

export function normalizeCouponCode(couponCode) {
  if (couponCode === undefined || couponCode === null) return null;
  if (typeof couponCode !== "string") {
    throw new AppError(400, "VALIDATION_ERROR", "couponCode must be a string.", {
      field: "couponCode",
    });
  }
  const trimmed = couponCode.trim().toUpperCase();
  return trimmed === "" ? null : trimmed;
}

// Steps 1-7 only read; step 8 is the only mutation, so any throw leaves no partial state.
export function checkout(
  state,
  { cartId, idempotencyKey, couponCode, now = new Date().toISOString(), config }
) {
  const code = normalizeCouponCode(couponCode);

  const prior = state.orders.find((o) => o.idempotencyKey === idempotencyKey);
  if (prior) {
    if (prior.cartId === cartId) return { nextState: null, result: { replayed: true, order: prior } };
    throw new AppError(
      422,
      "IDEMPOTENCY_KEY_REUSED",
      "Idempotency-Key was already used for a different cart.",
      { cartId }
    );
  }

  const cart = findCart(state, cartId);
  if (cart.status === "CHECKED_OUT") {
    throw new AppError(409, "CART_NOT_OPEN", `Cart ${cartId} is already checked out.`, {
      cartId,
      status: cart.status,
      orderId: cart.orderId,
    });
  }
  if (cart.lines.length === 0) {
    throw new AppError(422, "CART_EMPTY", `Cart ${cartId} has no items.`, { cartId });
  }

  const priced = cart.lines.map((line) => ({ line, product: findProduct(state, line.productId) }));

  const shortages = priced
    .filter(({ line, product }) => line.quantity > product.stock)
    .map(({ line, product }) => ({
      productId: product.id,
      requested: line.quantity,
      available: product.stock,
    }));
  if (shortages.length > 0) {
    throw new AppError(
      409,
      "INSUFFICIENT_INVENTORY",
      `Not enough stock for ${shortages.map((s) => s.productId).join(", ")}.`,
      { items: shortages }
    );
  }

  const coupon = code ? validateCouponForCheckout(state, code) : null;

  const lines = priced.map(({ line, product }) => ({
    productId: product.id,
    name: product.name,
    quantity: line.quantity,
    unitPriceCents: product.priceCents,
    lineTotalCents: product.priceCents * line.quantity,
  }));
  const subtotalCents = lines.reduce((sum, l) => sum + l.lineTotalCents, 0);
  const discountPercent = coupon ? coupon.discountPercent : 0;
  const discountCents = computeDiscountCents(subtotalCents, discountPercent);
  const totalCents = subtotalCents - discountCents;

  const nextState = structuredClone(state);
  for (const l of lines) {
    nextState.products.find((p) => p.id === l.productId).stock -= l.quantity;
  }
  const order = {
    id: newOrderId(),
    idempotencyKey,
    cartId,
    status: "PLACED",
    lines,
    subtotalCents,
    couponCode: coupon ? coupon.code : null,
    discountPercent,
    discountCents,
    totalCents,
    currency: config.currency,
    createdAt: now,
  };
  nextState.orders.push(order);
  if (coupon) {
    const stored = nextState.coupons.find((c) => c.code === coupon.code);
    stored.status = "REDEEMED";
    stored.redeemedAt = now;
    stored.redeemedByOrderId = order.id;
  }
  const nextCart = nextState.carts.find((c) => c.id === cartId);
  nextCart.status = "CHECKED_OUT";
  nextCart.orderId = order.id;

  return { nextState, result: { replayed: false, order } };
}
