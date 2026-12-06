import { nextMilestoneAt } from "./coupons";

export function buildReport(state, config) {
  const byProduct = new Map();
  let grossRevenueCents = 0;
  let totalDiscountCents = 0;
  let netRevenueCents = 0;

  for (const order of state.orders) {
    grossRevenueCents += order.subtotalCents;
    totalDiscountCents += order.discountCents;
    netRevenueCents += order.totalCents;
    for (const line of order.lines) {
      const entry = byProduct.get(line.productId) ?? {
        productId: line.productId,
        name: line.name,
        quantity: 0,
      };
      entry.quantity += line.quantity;
      byProduct.set(line.productId, entry);
    }
  }

  const orderCount = state.orders.length;
  return {
    orderCount,
    quantityByProduct: [...byProduct.values()].sort((a, b) =>
      a.productId.localeCompare(b.productId)
    ),
    grossRevenueCents,
    totalDiscountCents,
    netRevenueCents,
    coupons: {
      generated: state.coupons.length,
      available: state.coupons.filter((c) => c.status === "AVAILABLE").length,
      redeemed: state.coupons.filter((c) => c.status === "REDEEMED").length,
    },
    nextMilestoneAtOrderCount: nextMilestoneAt(orderCount, config.orderMilestoneN),
    currency: config.currency,
  };
}
