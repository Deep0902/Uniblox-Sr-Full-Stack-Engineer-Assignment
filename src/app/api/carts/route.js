import { json, withErrorHandling } from "@/lib/http";
import { transact } from "@/lib/store/file-store";
import { createCart } from "@/lib/domain/cart";

export const POST = withErrorHandling(async () => {
  const cart = await transact((state) => createCart(state));
  return json(cart, 201);
});
