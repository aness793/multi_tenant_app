import { pool } from "@/lib/db";
import { redis } from "@/lib/redis";

// Readiness: "can this instance serve traffic right now?". Checks the dependencies.
// A load balancer should stop sending traffic here while this returns 503.
export const dynamic = "force-dynamic";
export async function GET() {
  const checks = { postgres: false, redis: false };
  try {
    await pool.query("SELECT 1");
    checks.postgres = true;
  } catch {}
  try {
    checks.redis = (await redis.ping()) === "PONG";
  } catch {}
  const ok = checks.postgres && checks.redis;
  return Response.json({ ok, checks }, { status: ok ? 200 : 503 });
}
