This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Environment variables

Set these in `.env.local` for local work and in the Vercel project settings for deploys.

| Variable | What it does |
| --- | --- |
| `NEXT_PUBLIC_API_BASE` | Backend (Hugging Face Space) URL. Public, inlined at build time. |
| `NEXT_PUBLIC_TURNSTILE_SITEKEY` | Turnstile site key. Public. |
| `SESSION_SECRET` | **Required.** At least 32 characters and the same value as on the Space (`openssl rand -hex 32`). Without it `/api/verify` returns 500 `Server misconfigured`. Never prefix it with `NEXT_PUBLIC_`. |
| `TURNSTILE_SECRET` | **Required in production.** Used only by the server route `app/api/verify/route.ts`. |
| `TURNSTILE_ALLOWED_HOSTNAMES` | Comma-separated hostnames a Turnstile solve may come from (production and any preview host). |

## Security notes

- `/api/verify` is the only place Turnstile is checked; it issues the session token the app sends as `X-Session` on `/ask`, `/transcribe`, `/speak`, `/report` and `/feedback`. A 401 clears the stored session so Turnstile runs again.
- `/speak` only accepts text with the `speak_sig` that `/ask` returned, so replays and voice auto-play pass that signature along.
- The `/data` dashboard signs in through `/admin/login` and keeps only the 30 minute token in `sessionStorage`, never the password.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
