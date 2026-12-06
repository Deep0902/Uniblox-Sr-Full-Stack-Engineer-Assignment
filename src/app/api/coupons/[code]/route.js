import { connection } from "next/server";
import { json, withErrorHandling } from "@/lib/http";
import { readState } from "@/lib/store/file-store";
import { normalizeCouponCode } from "@/lib/domain/checkout";
import { validateCouponForCheckout } from "@/lib/domain/coupons";
import { AppError } from "@/lib/errors";

// Lightweight, read-only coupon preview so the shop can tell the customer whether a
// code is valid before they commit to checkout. It never mutates state and makes no
// reservation: the authoritative check still happens under the lock at checkout, so a
// coupon could be redeemed by someone else between this preview and the actual order.
export const GET = withErrorHandling(async (request, { params }) => {
  await connection();
  const { code: rawCode } = await params;
  const code = normalizeCouponCode(decodeURIComponent(rawCode));
  if (code === null) {
    throw new AppError(422, "COUPON_INVALID", "Coupon code is empty.", { couponCode: rawCode });
  }
  const state = await readState();
  const coupon = validateCouponForCheckout(state, code);
  return json({ code: coupon.code, discountPercent: coupon.discountPercent, status: coupon.status });
});
