import fs from "node:fs/promises";
import path from "node:path";

const dataDir = process.env.DATA_DIR || path.join(process.cwd(), "data");
const seedPath = path.join(process.cwd(), "data", "seed", "products.json");
const storePath = path.join(dataDir, "store.json");

const products = JSON.parse(await fs.readFile(seedPath, "utf8"));
const state = { version: 1, products, carts: [], orders: [], coupons: [] };

await fs.mkdir(dataDir, { recursive: true });
await fs.writeFile(storePath, JSON.stringify(state, null, 2));
console.log(`Reset ${storePath} with ${products.length} products.`);
