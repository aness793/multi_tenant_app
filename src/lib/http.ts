import { ZodError } from "zod";
import { logger } from "./logger";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

/**
 * Wraps a route handler so every route gets the same behavior:
 *  - a request id (set by proxy.ts) attached to every log line
 *  - HttpError  -> JSON with the right status
 *  - ZodError   -> 400 with the field errors
 *  - anything else -> logged in full, but the client only sees a generic 500
 *    (never leak stack traces or SQL errors to the client)
 */
export function route<A extends unknown[]>(handler: (req: Request, ...args: A) => Promise<Response>) {
  return async (req: Request, ...args: A): Promise<Response> => {
    const requestId = req.headers.get("x-request-id") ?? crypto.randomUUID();
    const log = logger.child({ requestId, method: req.method, path: new URL(req.url).pathname });
    const respond = (body: unknown, status: number, extra: Record<string, string> = {}) =>
      Response.json(body, { status, headers: { "x-request-id": requestId, ...extra } });
    try {
      const res = await handler(req, ...args);
      res.headers.set("x-request-id", requestId);
      return res;
    } catch (err) {
      if (err instanceof HttpError) {
        log.warn({ status: err.status, reason: err.message }, "request rejected");
        return respond({ error: err.message }, err.status, err.headers);
      }
      if (err instanceof ZodError) {
        return respond({ error: "Invalid input", fields: err.flatten().fieldErrors }, 400);
      }
      log.error({ err }, "unhandled error");
      return respond({ error: "Internal error", requestId }, 500);
    }
  };
}
