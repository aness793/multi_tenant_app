import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";

// One catch-all route serves every Better Auth endpoint:
// /api/auth/sign-in/email, /api/auth/sign-up/email, /api/auth/organization/*, ...
export const { GET, POST } = toNextJsHandler(auth);
