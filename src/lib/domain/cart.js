import { AppError } from "../errors";
import { newCartId } from "../ids";
import { findProduct } from "./catalog";

export const MAX_LINE_QUANTITY = 99;

export function validateQuantity(quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_LINE_QUANTITY) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `quantity must be an integer from 1 to ${MAX_LINE_QUANTITY}.`,
      { field: "quantity" }
    );
  }
}

export function validateProductId(productId) {
  if (typeof productId !== "string" || productId.trim() === "") {
    throw new AppError(400, "VALIDATION_ERROR", "productId must be a non-empty string.", {
      field: "productId",
    });
  }
}

export function findCart(state, cartId) {
  const cart = state.carts.find((c) => c.id === cartId);
  if (!cart) {
    throw new AppError(404, "CART_NOT_FOUND", `Cart ${cartId} not found.`, { cartId });
  }
  return cart;
}

function assertOpen(cart) {
  if (cart.status !== "OPEN") {
    throw new AppError(409, "CART_NOT_OPEN", `Cart ${cart.id} is ${cart.status}.`, {
      cartId: cart.id,
      status: cart.status,
      orderId: cart.orderId,
    });
  }
}

function assertStock(product, requested) {
  if (requested > product.stock) {
    throw new AppError(
      409,
      "INSUFFICIENT_INVENTORY",
      `Not enough stock for ${product.id}.`,
      { productId: product.id, requested, available: product.stock }
    );
  }
}

function findLine(cart, productId) {
  const line = cart.lines.find((l) => l.productId === productId);
  if (!line) {
    throw new AppError(
      404,
      "CART_ITEM_NOT_FOUND",
      `Product ${productId} is not in cart ${cart.id}.`,
      { cartId: cart.id, productId }
    );
  }
  return line;
}

export function buildCartView(state, cart) {
  const lines = cart.lines.map((line) => {
    const product = state.products.find((p) => p.id === line.productId);
    const unitPriceCents = product ? product.priceCents : line.unitPriceCentsAtAdd;
    return {
      productId: line.productId,
      name: product ? product.name : null,
      quantity: line.quantity,
      unitPriceCents,
      lineTotalCents: unitPriceCents * line.quantity,
      unitPriceCentsAtAdd: line.unitPriceCentsAtAdd,
      priceChangedSinceAdded: unitPriceCents !== line.unitPriceCentsAtAdd,
      stock: product ? product.stock : 0,
    };
  });
  return {
    id: cart.id,
    status: cart.status,
    orderId: cart.orderId,
    createdAt: cart.createdAt,
    lines,
    subtotalCents: lines.reduce((sum, l) => sum + l.lineTotalCents, 0),
    itemCount: lines.reduce((sum, l) => sum + l.quantity, 0),
  };
}

export function createCart(state, now = new Date().toISOString()) {
  const nextState = structuredClone(state);
  const cart = { id: newCartId(), status: "OPEN", orderId: null, createdAt: now, lines: [] };
  nextState.carts.push(cart);
  return { nextState, result: buildCartView(nextState, cart) };
}

export function getCartView(state, cartId) {
  return buildCartView(state, findCart(state, cartId));
}

export function addItem(state, cartId, productId, quantity) {
  validateProductId(productId);
  validateQuantity(quantity);
  const nextState = structuredClone(state);
  const cart = findCart(nextState, cartId);
  assertOpen(cart);
  const product = findProduct(nextState, productId);

  const existing = cart.lines.find((l) => l.productId === productId);
  const newQuantity = (existing ? existing.quantity : 0) + quantity;
  if (newQuantity > MAX_LINE_QUANTITY) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      `Line quantity cannot exceed ${MAX_LINE_QUANTITY}.`,
      { field: "quantity", currentQuantity: existing ? existing.quantity : 0 }
    );
  }
  assertStock(product, newQuantity);

  if (existing) {
    existing.quantity = newQuantity;
  } else {
    cart.lines.push({ productId, quantity, unitPriceCentsAtAdd: product.priceCents });
  }
  return { nextState, result: { created: !existing, cart: buildCartView(nextState, cart) } };
}

export function setItemQuantity(state, cartId, productId, quantity) {
  validateQuantity(quantity);
  const nextState = structuredClone(state);
  const cart = findCart(nextState, cartId);
  assertOpen(cart);
  const line = findLine(cart, productId);
  const product = findProduct(nextState, productId);
  assertStock(product, quantity);
  line.quantity = quantity;
  return { nextState, result: buildCartView(nextState, cart) };
}

export function removeItem(state, cartId, productId) {
  const nextState = structuredClone(state);
  const cart = findCart(nextState, cartId);
  assertOpen(cart);
  findLine(cart, productId);
  cart.lines = cart.lines.filter((l) => l.productId !== productId);
  return { nextState, result: buildCartView(nextState, cart) };
}
