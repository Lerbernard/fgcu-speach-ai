import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development";
const vercelEnv = process.env.VERCEL_ENV || "";

// Origin of the HF backend, used in the CSP connect-src so the browser can only
// send data to this site, the backend and Cloudflare Turnstile. A production
// Vercel build must have NEXT_PUBLIC_API_BASE set to an https URL; local and
// preview builds fall back to the local backend so `next build` still works.
function apiOrigin(): string {
  const raw = (process.env.NEXT_PUBLIC_API_BASE || "").trim();
  if (!raw) {
    if (vercelEnv === "production") {
      throw new Error("NEXT_PUBLIC_API_BASE must be set for production builds (e.g. https://your-space.hf.space).");
    }
    return "http://localhost:8080";
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    if (vercelEnv === "production") {
      throw new Error("NEXT_PUBLIC_API_BASE is not a valid URL.");
    }
    console.warn("NEXT_PUBLIC_API_BASE is not a valid URL; using http://localhost:8080 in the CSP.");
    return "http://localhost:8080";
  }
  if (vercelEnv === "production" && url.protocol !== "https:") {
    throw new Error("NEXT_PUBLIC_API_BASE must use https in production builds.");
  }
  return url.origin;
}

// Static CSP (no nonces, no hashes) so every page stays statically rendered.
// 'unsafe-inline' is required for the theme script in layout.tsx and the App
// Router's inline flight scripts; adding any hash would make browsers ignore it.
// Vercel Analytics loads /_vercel/insights/script.js from this origin in
// production, so 'self' covers it.
function contentSecurityPolicy(): string {
  const turnstile = "https://challenges.cloudflare.com";
  const script = ["'self'", "'unsafe-inline'", turnstile];
  const style = ["'self'", "'unsafe-inline'"];
  const img = ["'self'", "data:", "blob:"];
  const font = ["'self'"];
  const connect = ["'self'", apiOrigin(), turnstile];
  const frame = [turnstile];

  if (isDev) {
    // Dev server: eval for fast refresh, the analytics debug script, and HMR.
    script.push("'unsafe-eval'", "https://va.vercel-scripts.com");
    connect.push("ws:", "http://localhost:*");
  }
  if (vercelEnv === "preview") {
    // Vercel preview toolbar (comments, feedback).
    script.push("https://vercel.live");
    style.push("https://vercel.live");
    img.push("https://vercel.live", "https://vercel.com");
    font.push("https://vercel.live", "https://assets.vercel.com");
    connect.push("https://vercel.live", "wss://ws-us3.pusher.com");
    frame.push("https://vercel.live");
  }

  const directives = [
    "default-src 'self'",
    `script-src ${script.join(" ")}`,
    `style-src ${style.join(" ")}`,
    `img-src ${img.join(" ")}`,
    `font-src ${font.join(" ")}`,
    `connect-src ${connect.join(" ")}`,
    "media-src 'self' blob:",
    `frame-src ${frame.join(" ")}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "manifest-src 'self'",
  ];
  if (!isDev) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

const nextConfig: NextConfig = {
  // Hide the little Next.js dev indicator badge in the corner.
  devIndicators: false,
  poweredByHeader: false,

  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: contentSecurityPolicy() },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), interest-cohort=()",
          },
        ],
      },
      {
        // Admin dashboard: keep it out of search engines.
        source: "/data",
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
    ];
  },
};

export default nextConfig;
