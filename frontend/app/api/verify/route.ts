// Vercel serverless route: verifies the Turnstile token with Cloudflare (Vercel
// has normal egress, unlike the HF Space) and mints a session token that the HF
// backend validates by HMAC. Both sides must share the same SESSION_SECRET.
//
// Vercel env vars needed (Project > Settings > Environment Variables):
//   TURNSTILE_SECRET            = your Cloudflare Turnstile secret key (required
//                                 outside local development)
//   SESSION_SECRET              = the SAME value you set on the HF Space, at
//                                 least 32 characters (e.g. `openssl rand -hex 32`)
//   TURNSTILE_ALLOWED_HOSTNAMES = optional, comma separated hostnames a Turnstile
//                                 solve may come from (defaults below)
// (NEXT_PUBLIC_TURNSTILE_SITEKEY is already set for the widget.)
//
// Error responses are deliberately generic; details go to the server log only.

import crypto from "crypto";

export const runtime = "nodejs"; // Node runtime so `crypto` is available

const SESSION_TTL = 2 * 60 * 60; // seconds, must match the backend's SESSION_TTL
const MAX_TOKEN_LENGTH = 2048;
const DEFAULT_ALLOWED_HOSTNAMES = "fgcu-speach-ai.vercel.app,localhost";

function makeSession(secret: string): string {
  const exp = String(Math.floor(Date.now() / 1000) + SESSION_TTL);
  const sig = crypto.createHmac("sha256", secret).update(exp).digest("hex");
  return `${exp}.${sig}`;
}

// Normalise "https://host:port/path" or "host" to a bare lowercase hostname.
function hostOnly(value: string): string {
  const v = value.trim().toLowerCase();
  if (!v) return "";
  try {
    return new URL(v.includes("://") ? v : `https://${v}`).hostname;
  } catch {
    return "";
  }
}

function allowedHostnames(): Set<string> {
  const list = (process.env.TURNSTILE_ALLOWED_HOSTNAMES || DEFAULT_ALLOWED_HOSTNAMES).split(",");
  if (process.env.VERCEL_URL) list.push(process.env.VERCEL_URL);
  if (process.env.VERCEL_BRANCH_URL) list.push(process.env.VERCEL_BRANCH_URL);
  return new Set(list.map(hostOnly).filter(Boolean));
}

// A browser always sends Origin on a cross-site POST. When present it must be
// this site, so other pages cannot mint sessions through a visitor's browser.
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    if (origin === new URL(req.url).origin) return true;
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
    return !!host && new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

function clientIp(req: Request): string {
  const real = (req.headers.get("x-real-ip") || "").trim();
  if (real) return real;
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim();
}

export async function POST(req: Request) {
  const sessionSecret = process.env.SESSION_SECRET || "";
  if (sessionSecret.length < 32) {
    console.error("verify: SESSION_SECRET is missing or shorter than 32 characters");
    return Response.json({ detail: "Server misconfigured" }, { status: 500 });
  }

  const contentType = (req.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return Response.json({ detail: "Bad request" }, { status: 415 });
  }
  if (!sameOrigin(req)) {
    return Response.json({ detail: "Forbidden" }, { status: 403 });
  }

  let token: unknown = "";
  try {
    const body = await req.json();
    token = body?.token ?? "";
  } catch {
    return Response.json({ detail: "Bad request" }, { status: 400 });
  }
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) {
    return Response.json({ detail: "Bad request" }, { status: 400 });
  }

  const secret = process.env.TURNSTILE_SECRET || "";
  if (!secret) {
    // Local development only: no Turnstile configured, so issue a session.
    // Anywhere else this is a misconfiguration and must fail closed.
    if (process.env.NODE_ENV === "development") {
      return Response.json({ session: makeSession(sessionSecret) });
    }
    console.error("verify: TURNSTILE_SECRET is not set");
    return Response.json({ detail: "Verification unavailable" }, { status: 503 });
  }
  if (!token) {
    return Response.json({ detail: "Verification failed" }, { status: 400 });
  }

  let data: { success?: boolean; hostname?: string; "error-codes"?: unknown };
  try {
    const params = new URLSearchParams({ secret, response: token });
    const ip = clientIp(req);
    if (ip) params.set("remoteip", ip);
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
      signal: AbortSignal.timeout(5000),
    });
    data = await r.json();
  } catch (e) {
    console.error("verify: siteverify request failed", e);
    return Response.json({ detail: "Verification unavailable" }, { status: 503 });
  }

  if (!data?.success) {
    console.error("verify: Turnstile rejected the token", data?.["error-codes"]);
    return Response.json({ detail: "Verification failed" }, { status: 403 });
  }
  const solvedOn = hostOnly(String(data.hostname || ""));
  if (!solvedOn || !allowedHostnames().has(solvedOn)) {
    console.error("verify: Turnstile hostname not allowed", data.hostname);
    return Response.json({ detail: "Verification failed" }, { status: 403 });
  }
  return Response.json({ session: makeSession(sessionSecret) });
}
