import fs from "node:fs";
import path from "node:path";

let cached = null;

export function validateConfig(raw) {
  if (!raw || typeof raw !== "object") throw new Error("Config must be an object.");
  const { orderMilestoneN, discountPercentX, currency } = raw;
  if (!Number.isInteger(orderMilestoneN) || orderMilestoneN < 1) {
    throw new Error("Config orderMilestoneN must be an integer >= 1.");
  }
  if (!Number.isInteger(discountPercentX) || discountPercentX < 0 || discountPercentX > 100) {
    throw new Error("Config discountPercentX must be an integer in 0..100.");
  }
  if (typeof currency !== "string" || currency.trim() === "") {
    throw new Error("Config currency must be a non-empty string.");
  }
  return { orderMilestoneN, discountPercentX, currency };
}

export function getConfig() {
  if (cached) return cached;
  const configPath =
    process.env.CONFIG_PATH || path.join(process.cwd(), "data", "seed", "config.json");
  cached = validateConfig(JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ configPath, "utf8")));
  return cached;
}
