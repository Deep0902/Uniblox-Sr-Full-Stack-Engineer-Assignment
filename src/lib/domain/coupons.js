import { AppError } from "../errors";
import { newCouponCode } from "../ids";

const MAX_CODE_ATTEMPTS = 5;

export function milestoneFor(successfulOrderCount, n) {
  return Math.floor(successfulOrderCount / n);
}

export function nextMilestoneAt(orderCount, n) {
  return (milestoneFor(orderCount, n) + 1) * n;
}

export function eligibleMilestone(state, n) {
  const reached = milestoneFor(state.orders.length, n);
  for (let k = 1; k <= reached; k++) {
    if (!state.coupons.some((c) => c.milestone === k)) return k;
  }
  return null;
}

export function generateCoupon(state, n, discountPercent, now = new Date().toISOString()) {
  const milestone = eligibleMilestone(state, n);
  if (milestone === null) {
    const orderCount = state.orders.length;
    throw new AppError(409, "NO_ELIGIBLE_MILESTONE", "No unrewarded order milestone is eligible.", {
      orderCount,
      nextMilestoneAt: nextMilestoneAt(orderCount, n),
    });
  }

  let code = null;
  for (let i = 0; i < MAX_CODE_ATTEMPTS && code === null; i++) {
    const candidate = newCouponCode();
    if (!state.coupons.some((c) => c.code === candidate)) code = candidate;
  }
  if (code === null) throw new Error("Could not generate a unique coupon code.");

  const coupon = {
    code,
    milestone,
    discountPercent,
    status: "AVAILABLE",
    createdAt: now,
    redeemedAt: null,
    redeemedByOrderId: null,
  };
  const nextState = structuredClone(state);
  nextState.coupons.push(coupon);
  return { nextState, result: coupon };
}

export function validateCouponForCheckout(state, code) {
  const coupon = state.coupons.find((c) => c.code === code);
  if (!coupon) {
    throw new AppError(422, "COUPON_INVALID", `Coupon ${code} does not exist.`, { couponCode: code });
  }
  if (coupon.status === "REDEEMED") {
    throw new AppError(409, "COUPON_ALREADY_REDEEMED", `Coupon ${code} was already redeemed.`, {
      couponCode: code,
    });
  }
  return coupon;
}

export function listCoupons(state) {
  return state.coupons;
}
