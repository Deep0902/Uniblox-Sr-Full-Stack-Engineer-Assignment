import { connection } from "next/server";
import { json, withErrorHandling } from "@/lib/http";
import { readState, transact } from "@/lib/store/file-store";
import { getConfig } from "@/lib/config";
import { generateCoupon, listCoupons } from "@/lib/domain/coupons";

export const POST = withErrorHandling(async () => {
  const { orderMilestoneN, discountPercentX } = getConfig();
  const coupon = await transact((state) =>
    generateCoupon(state, orderMilestoneN, discountPercentX)
  );
  return json(coupon, 201);
});

export const GET = withErrorHandling(async () => {
  await connection();
  const state = await readState();
  return json({ coupons: listCoupons(state) });
});
