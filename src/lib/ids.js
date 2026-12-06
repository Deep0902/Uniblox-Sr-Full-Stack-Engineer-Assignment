import crypto from "node:crypto";

const COUPON_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export function newCartId() {
  return crypto.randomUUID();
}

export function newOrderId() {
  return "ord_" + crypto.randomUUID();
}

export function newCouponCode() {
  let code = "";
  for (let i = 0; i < 10; i++) {
    code += COUPON_ALPHABET[crypto.randomInt(COUPON_ALPHABET.length)];
  }
  return code;
}
