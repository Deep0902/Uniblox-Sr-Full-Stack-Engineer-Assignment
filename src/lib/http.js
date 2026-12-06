import { NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { AppError } from "./errors";

export function json(data, status = 200) {
  return NextResponse.json(data, { status });
}

export function errorResponse(err) {
  if (err instanceof AppError) {
    const error = { code: err.code, message: err.message };
    if (err.details !== undefined) error.details = err.details;
    return json({ error }, err.status);
  }
  console.error(err);
  return json({ error: { code: "INTERNAL_ERROR", message: "Unexpected error." } }, 500);
}

export function withErrorHandling(handler) {
  return async (request, context) => {
    try {
      return await handler(request, context);
    } catch (err) {
      unstable_rethrow(err);
      return errorResponse(err);
    }
  };
}

export async function readJsonBody(request, { allowEmpty = false } = {}) {
  const text = await request.text();
  if (text.trim() === "") {
    if (allowEmpty) return {};
    throw new AppError(400, "VALIDATION_ERROR", "Request body is required.");
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AppError(400, "VALIDATION_ERROR", "Request body is not valid JSON.");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError(400, "VALIDATION_ERROR", "Request body must be a JSON object.");
  }
  return body;
}

export function requireIdempotencyKey(request) {
  const key = request.headers.get("idempotency-key");
  if (key === null || key === "") {
    throw new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", "Idempotency-Key header is required.");
  }
  if (!/^[\x20-\x7E]{1,128}$/.test(key)) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      "Idempotency-Key must be 1 to 128 printable ASCII characters."
    );
  }
  return key;
}
