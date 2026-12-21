/**
 * Errors thrown inside the receipt log Durable Object reach the worker over RPC, which keeps the message
 * and name but drops custom properties such as `code`. So "not_found" must be read from either.
 */
export function isNotFound(e: unknown): boolean {
  const x = e as { code?: unknown; message?: unknown } | null;
  return x?.code === "not_found" || x?.message === "not_found";
}
