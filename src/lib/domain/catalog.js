import { AppError } from "../errors";

export function listProducts(state) {
  return state.products.map(({ id, name, priceCents, stock }) => ({
    id,
    name,
    priceCents,
    stock,
    inStock: stock > 0,
  }));
}

export function findProduct(state, productId) {
  const product = state.products.find((p) => p.id === productId);
  if (!product) {
    throw new AppError(404, "PRODUCT_NOT_FOUND", `Product ${productId} not found.`, { productId });
  }
  return product;
}
