import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { Accept } from "./accept";

export default async function AcceptInvitation({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth.api.getSession({ headers: await headers() });
  // Not signed in: go sign in (or sign up with the invited email), then come back to this link.
  if (!session) redirect("/login");
  return (
    <>
      <h1>Join organization</h1>
      <p className="muted">Signed in as {session.user.email}. You must use the email the invitation was sent to.</p>
      <Accept invitationId={id} />
    </>
  );
}
