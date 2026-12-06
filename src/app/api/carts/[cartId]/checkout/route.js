import { json, readJsonBody, requireIdempotencyKey, withErrorHandling } from "@/lib/http";
import { transact } from "@/lib/store/file-store";
import { getConfig } from "@/lib/config";
import { checkout } from "@/lib/domain/checkout";

export const POST = withErrorHandling(async (request, { params }) => {
  const { cartId } = await params;
  const idempotencyKey = requireIdempotencyKey(request);
  const { couponCode } = await readJsonBody(request, { allowEmpty: true });
  const config = getConfig();
  const { replayed, order } = await transact((state) =>
    checkout(state, { cartId, idempotencyKey, couponCode, config })
  );
  return json(order, replayed ? 200 : 201);
});
