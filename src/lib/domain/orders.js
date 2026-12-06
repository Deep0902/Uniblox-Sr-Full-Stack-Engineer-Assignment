import { AppError } from "../errors";

export function getOrder(state, orderId) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order ${orderId} not found.`, { orderId });
  }
  return order;
}
