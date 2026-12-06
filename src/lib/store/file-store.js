import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";

const RENAME_RETRIES = 3;
const RENAME_RETRY_DELAY_MS = 20;

// Read on every call so tests can point DATA_DIR at a temp directory.
export function getDataDir() {
  return process.env.DATA_DIR || path.join(process.cwd(), "data");
}

function storePath() {
  return path.join(getDataDir(), "store.json");
}

function seedProductsPath() {
  return path.join(process.cwd(), "data", "seed", "products.json");
}

async function buildSeedState() {
  const products = JSON.parse(await fs.readFile(seedProductsPath(), "utf8"));
  return { version: 1, products, carts: [], orders: [], coupons: [] };
}

async function tryReadStore() {
  let text;
  try {
    text = await fs.readFile(storePath(), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  // A corrupt store is fatal; silently resetting would lose orders.
  return JSON.parse(text);
}

// Caller must hold the lock, otherwise seeding could overwrite a concurrent write.
async function readOrInitLocked() {
  const existing = await tryReadStore();
  if (existing) return existing;
  const seeded = await buildSeedState();
  await writeStateAtomic(seeded);
  return seeded;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function writeStateAtomic(state) {
  const dir = getDataDir();
  await fs.mkdir(dir, { recursive: true });
  const target = storePath();
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  await fs.writeFile(tmp, JSON.stringify(state, null, 2));

  // rename() replaces the target atomically, so lock-free readers see old or new, never partial.
  // On Windows it can fail transiently with EPERM/EBUSY (antivirus, indexer).
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, target);
      return;
    } catch (err) {
      const transient = err.code === "EPERM" || err.code === "EBUSY";
      if (!transient || attempt >= RENAME_RETRIES) {
        await fs.rm(tmp, { force: true });
        throw err;
      }
      await sleep(RENAME_RETRY_DELAY_MS);
    }
  }
}

// Kept on globalThis so Next.js dev hot reload cannot create a second, independent lock.
const g = globalThis;
g.__uniblox_store_lock ??= Promise.resolve();

export function withLock(fn) {
  const run = g.__uniblox_store_lock.then(fn, fn);
  g.__uniblox_store_lock = run.catch(() => {});
  return run;
}

export async function readState() {
  const existing = await tryReadStore();
  if (existing) return existing;
  return withLock(readOrInitLocked);
}

// The only write path. A throwing mutator writes nothing.
export function transact(mutator) {
  return withLock(async () => {
    const state = await readOrInitLocked();
    const { nextState, result } = await mutator(state);
    if (nextState) await writeStateAtomic(nextState);
    return result;
  });
}
