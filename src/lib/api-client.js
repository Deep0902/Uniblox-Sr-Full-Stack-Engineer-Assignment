export async function callApi(path, { method = "GET", body, headers } = {}) {
  const res = await fetch(path, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

export function describeError(data, status) {
  const err = data?.error;
  if (!err) return `Request failed with status ${status}.`;
  return `${err.code}: ${err.message}`;
}
