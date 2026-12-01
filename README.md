# Ask the Eagle 🦅

A multilingual voice and text assistant for FGCU's U.A. Whitaker College of Engineering. Students ask about courses, advising, deadlines and the academic calendar, by typing or speaking, and get answers grounded in the college's own pages.

**Live:** https://fgcu-speach-ai.vercel.app

## How it works

```
Browser (Next.js on Vercel)
   │  Turnstile is checked by the Vercel route /api/verify, which issues a session token
   │  text or audio, sent with the X-Session header
   ▼
FastAPI backend (Docker, Hugging Face Space)
   ├─ /transcribe   Groq Whisper speech-to-text
   ├─ /ask          retrieve from Pinecone → Cohere rerank → Groq LLM answer
   ├─ /speak        ElevenLabs text-to-speech (edge-tts fallback), only for answers /ask signed
   ├─ /feedback, /report   Supabase logging, issue reports
   └─ /admin/*      password login for the /data dashboard (30 minute token)
   ▲
data/  (scraped FGCU pages, course catalogs, academic calendar)
   └─ updater/ re-scrapes daily → PR → merged → ingest.yml pushes changes to Pinecone
```

- **Retrieval:** LlamaIndex over a Pinecone index (Pinecone-hosted embeddings), Cohere cross-encoder reranking, Groq-hosted LLM for the final answer.
- **Voice:** Groq Whisper for transcription, ElevenLabs for speech, with a free `edge-tts` fallback when the quota runs out.
- **Languages:** the question's language is detected (`langdetect`) and the answer is pinned to it.
- **Data freshness:** `updater/` re-scrapes the sources in `updater/sources.yaml` every morning and opens a pull request with the diff. Nothing reaches the live index until that PR is merged; then `ingest.yml` pushes only the changed files to Pinecone.

## Repository layout

| Folder | What it is |
| --- | --- |
| `frontend/` | Next.js 16 + Tailwind app (Vercel) |
| `backend/` | FastAPI service, Dockerfile, ingest scripts (deployed to a Hugging Face Space by `sync-to-hf.yml`) |
| `data/` | Scraped source documents the index is built from |
| `updater/` | Daily scraper that keeps `data/` current |
| `tests/` | Unit tests for chunking and the updater |
| `.github/workflows/` | `update-data`, `ingest`, `sync-to-hf`, `tests` |

## Running it locally

**Backend**

```bash
cd backend
python -m venv .venv && .venv\Scripts\activate   # Windows; use source .venv/bin/activate elsewhere
pip install -r requirements.txt
# put the keys below in backend/.env
uvicorn main:app --reload --port 7860
```

Required environment variables: `GROQ_API_KEY`, `PINECONE_API_KEY`, `PINECONE_INDEX_NAME`, `COHERE_API_KEY`, `ELEVENLABS_API_KEY`, `SUPABASE_URL`, `SUPABASE_KEY`, `SESSION_SECRET`. Optional: `SUPABASE_TABLE`, `SUPABASE_ISSUES_TABLE`, `ADMIN_PASSWORD`, and the security settings below. For local development without Turnstile, add `REQUIRE_SESSION=0`.

**Frontend**

```bash
cd frontend
npm install
npm run dev
```

Put `NEXT_PUBLIC_API_BASE` (the backend URL) and `SESSION_SECRET` (the same value as the backend) in `frontend/.env.local` and open http://localhost:3000. Production also needs `NEXT_PUBLIC_TURNSTILE_SITEKEY`, `TURNSTILE_SECRET` and `TURNSTILE_ALLOWED_HOSTNAMES` on Vercel.

**Tests**

```bash
pytest tests
```

CI (`tests.yml`) also runs `npm run lint`, `npm run build` and `npm audit --omit=dev --audit-level=high` on the frontend, and Dependabot opens weekly update PRs for npm, pip and GitHub Actions.

## Security settings

| Variable | Set on | What it does |
| --- | --- | --- |
| `SESSION_SECRET` | Vercel **and** the Space | **Required.** At least 32 characters and the same value on both sides; generate it with `openssl rand -hex 32`. Signs session tokens, `/speak` signatures and admin tokens. There is no fallback: the backend refuses to start without it and `/api/verify` returns a 500. |
| `REQUIRE_SESSION` | Space | Default `1`: `/ask`, `/transcribe`, `/speak`, `/report` and `/feedback` need a valid `X-Session` header (401 otherwise). Set `0` only for local development. |
| `TURNSTILE_SECRET` | Vercel | **Required in production.** Turnstile is verified only by the Vercel route `/api/verify`; the backend `/verify` endpoint was removed. |
| `TURNSTILE_ALLOWED_HOSTNAMES` | Vercel | Comma-separated hostnames a Turnstile solve may come from. List every host the widget runs on (production and any preview host). |
| `ALLOWED_ORIGINS` | Space | Comma-separated CORS origins. Defaults to `https://fgcu-speach-ai.vercel.app,http://localhost:3000`; `*` is never used. |
| `TRUSTED_PROXY_HOPS` | Space | How many proxies in front of the Space append to `X-Forwarded-For`; the client IP is read that many entries from the right. |
| `LOG_XFF` | Space | Turn on briefly to log the raw `X-Forwarded-For` header while choosing `TRUSTED_PROXY_HOPS`; leave it off otherwise. |
| `SESSION_RATE_PER_MIN`, `IP_RATE_PER_MIN` | Space | Requests per minute per session token and per client IP (keep the IP limit higher, students share campus NAT). Over the limit returns 429. |
| `MAX_CONCURRENT_ASKS` | Space | How many `/ask` requests may run the LLM pipeline at the same time. |
| `ASK_QUEUE_TIMEOUT` | Space | Seconds an `/ask` request may wait for a free slot before it gets 503 (default 30). |
| `ADMIN_PASSWORD` | Space | Enables the `/data` dashboard. `POST /admin/login` trades it for a 30 minute bearer token (the browser keeps only the token). 5 failed logins per IP in 15 minutes lock that IP out, and changing the password revokes every issued token. |

## Author

Lee Bernard · [lerbernard.github.io](https://lerbernard.github.io)
