import { connection } from "next/server";
import { json, withErrorHandling } from "@/lib/http";
import { readState } from "@/lib/store/file-store";
import { getCartView } from "@/lib/domain/cart";

export const GET = withErrorHandling(async (request, { params }) => {
  await connection();
  const { cartId } = await params;
  const state = await readState();
  return json(getCartView(state, cartId));
});
