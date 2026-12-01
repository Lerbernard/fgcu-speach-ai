---
title: Ask The Eagle Backend
emoji: 🦅
colorFrom: green
colorTo: blue
sdk: docker
app_port: 7860
pinned: false
---

# Ask the Eagle — Backend

Multilingual voice + text RAG assistant for FGCU's U.A. Whitaker College of
Engineering. This Space runs the FastAPI backend (retrieval, LLM, STT/TTS).

The frontend (Next.js) is deployed separately on Vercel and calls this API.

## Required secrets (set under Settings → Variables and secrets)

- `GROQ_API_KEY`
- `PINECONE_API_KEY`
- `PINECONE_INDEX_NAME`
- `COHERE_API_KEY`
- `ELEVENLABS_API_KEY`
- `SUPABASE_URL`
- `SUPABASE_KEY` (service_role / secret key — backend only)
- `SESSION_SECRET` (at least 32 characters, the same value as on Vercel;
  generate with `openssl rand -hex 32`). The app refuses to start without it.

Optional: `SUPABASE_TABLE`, `SUPABASE_ISSUES_TABLE`, and:

- `ALLOWED_ORIGINS`: comma-separated CORS origins. Default
  `https://fgcu-speach-ai.vercel.app,http://localhost:3000`, never `*`.
- `REQUIRE_SESSION`: default `1`, so `/ask`, `/transcribe`, `/speak`,
  `/report` and `/feedback` need a valid `X-Session` header. Set `0` only for
  local development.
- `TRUSTED_PROXY_HOPS`: proxies in front of the Space that append to
  `X-Forwarded-For`; the client IP is read that many entries from the right.
  `LOG_XFF` logs the raw header while you pick the value; leave it off after.
- `SESSION_RATE_PER_MIN`, `IP_RATE_PER_MIN`: per-session and per-IP request
  limits (429 when exceeded). `MAX_CONCURRENT_ASKS`: `/ask` requests that may
  run the LLM pipeline at once.
- `ADMIN_PASSWORD`: enables the dashboard. `POST /admin/login` returns a 30
  minute bearer token for `/admin/logs` and `/admin/issues`; 5 failed logins
  per IP in 15 minutes lock that IP out.

Turnstile is verified by the Vercel route `/api/verify`, so `TURNSTILE_SECRET`
belongs on Vercel; this backend has no `/verify` endpoint.
