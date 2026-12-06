import { connection } from "next/server";
import { json, withErrorHandling } from "@/lib/http";
import { readState } from "@/lib/store/file-store";
import { getConfig } from "@/lib/config";
import { buildReport } from "@/lib/domain/report";

export const GET = withErrorHandling(async () => {
  await connection();
  const state = await readState();
  return json(buildReport(state, getConfig()));
});
