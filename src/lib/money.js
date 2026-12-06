function assertSafeInteger(value, name) {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${name} must be a safe integer.`);
  }
}

// Integer math only; floor rounds toward zero for non-negative inputs (D6).
export function computeDiscountCents(subtotalCents, discountPercent) {
  assertSafeInteger(subtotalCents, "subtotalCents");
  assertSafeInteger(discountPercent, "discountPercent");
  if (subtotalCents < 0) throw new RangeError("subtotalCents must be >= 0.");
  if (discountPercent < 0 || discountPercent > 100) {
    throw new RangeError("discountPercent must be in 0..100.");
  }
  return Math.floor((subtotalCents * discountPercent) / 100);
}

export function formatUsd(cents) {
  assertSafeInteger(cents, "cents");
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  return `${sign}$${dollars}.${rest}`;
}
