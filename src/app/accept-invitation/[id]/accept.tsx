"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";

export function Accept({ invitationId }: { invitationId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card">
      <button
        className="primary"
        onClick={async () => {
          const r = await authClient.organization.acceptInvitation({ invitationId });
          if (r.error) return setError(r.error.message ?? "Could not accept");
          router.push("/dashboard");
          router.refresh();
        }}
      >
        Accept invitation
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
