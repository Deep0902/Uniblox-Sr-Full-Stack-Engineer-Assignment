import { connection } from "next/server";
import { json, withErrorHandling } from "@/lib/http";
import { readState } from "@/lib/store/file-store";
import { getOrder } from "@/lib/domain/orders";

export const GET = withErrorHandling(async (request, { params }) => {
  await connection();
  const { orderId } = await params;
  const state = await readState();
  return json(getOrder(state, orderId));
});
