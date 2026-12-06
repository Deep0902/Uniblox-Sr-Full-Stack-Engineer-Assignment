import { json, readJsonBody, withErrorHandling } from "@/lib/http";
import { transact } from "@/lib/store/file-store";
import { removeItem, setItemQuantity } from "@/lib/domain/cart";

export const PATCH = withErrorHandling(async (request, { params }) => {
  const { cartId, productId } = await params;
  const { quantity } = await readJsonBody(request);
  const cart = await transact((state) => setItemQuantity(state, cartId, productId, quantity));
  return json(cart);
});

export const DELETE = withErrorHandling(async (request, { params }) => {
  const { cartId, productId } = await params;
  const cart = await transact((state) => removeItem(state, cartId, productId));
  return json(cart);
});
