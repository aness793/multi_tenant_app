"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";

export function AuthForm({ googleEnabled }: { googleEnabled: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email"));
    const password = String(f.get("password"));
    const res =
      mode === "in"
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({ email, password, name: String(f.get("name")) });
    setBusy(false);
    if (res.error) return setError(res.error.message ?? "Something went wrong");
    router.push("/dashboard");
    router.refresh();
  }

  return (
    <>
      <h1>{mode === "in" ? "Sign in" : "Create account"}</h1>
      <p className="muted">Multi-tenant starter. Passwords need at least 12 characters.</p>
      <div className="card">
        <form onSubmit={onSubmit}>
          {mode === "up" && <input name="name" placeholder="Your name" required autoComplete="name" />}
          <input name="email" type="email" placeholder="Email" required autoComplete="email" />
          <input
            name="password"
            type="password"
            placeholder="Password"
            required
            minLength={12}
            autoComplete={mode === "in" ? "current-password" : "new-password"}
          />
          <button className="primary" disabled={busy}>{mode === "in" ? "Sign in" : "Sign up"}</button>
          {googleEnabled && (
            <button type="button" onClick={() => authClient.signIn.social({ provider: "google", callbackURL: "/dashboard" })}>
              Continue with Google
            </button>
          )}
        </form>
        {error && <p className="error">{error}</p>}
      </div>
      <p className="muted">
        {mode === "in" ? "No account? " : "Already registered? "}
        <button type="button" onClick={() => { setMode(mode === "in" ? "up" : "in"); setError(null); }}>
          {mode === "in" ? "Create one" : "Sign in"}
        </button>
      </p>
    </>
  );
}
