import { json, readJsonBody, withErrorHandling } from "@/lib/http";
import { transact } from "@/lib/store/file-store";
import { addItem } from "@/lib/domain/cart";

export const POST = withErrorHandling(async (request, { params }) => {
  const { cartId } = await params;
  const { productId, quantity } = await readJsonBody(request);
  const { created, cart } = await transact((state) => addItem(state, cartId, productId, quantity));
  return json(cart, created ? 201 : 200);
});
