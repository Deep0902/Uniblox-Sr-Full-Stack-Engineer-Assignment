import { connection } from "next/server";
import { json, withErrorHandling } from "@/lib/http";
import { readState } from "@/lib/store/file-store";
import { listProducts } from "@/lib/domain/catalog";

export const GET = withErrorHandling(async () => {
  await connection();
  const state = await readState();
  return json({ products: listProducts(state) });
});
