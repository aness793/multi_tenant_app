// Liveness: "is the process up?". Must NOT touch the database, otherwise a DB blip
// makes the orchestrator restart healthy app containers.
export const dynamic = "force-dynamic";
export function GET() {
  return Response.json({ ok: true });
}
