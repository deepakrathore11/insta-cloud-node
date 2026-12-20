# InstaCloud

## React + Next.js frontend

The primary frontend is built with React and Next.js using JavaScript (no TypeScript).
It connects to the existing Express/PostgreSQL/Redis API through Next.js rewrites.

```sh
npm install
npm run dev
```

This starts:

- Next.js at `http://localhost:3000`
- Express API at `http://localhost:8000` (`/` proxies the Next.js app without changing the browser URL)

An Instagram-inspired social sharing app built with React, Next.js, Node.js, Express 5, PostgreSQL, Redis, WebSockets, and Cloudinary. The React frontend lives in `app/page.js` and `app/globals.css`.

## Features

- **Accounts & Auth**: Registration and login with bcrypt password hashing and JWT bearer auth
- **Feeds & Explore**: Home offers Discover and Following feeds (Redis sorted-set fan-out with PostgreSQL fallback); the combined Search/Explore page pairs live user and hashtag search with a browsable recent-post grid. Double-tap to like, with persistent like & bookmark state
- **Photo & Video Posts**: Upload photos or MP4/WebM/MOV clips, like, comment, and share posts. Visible videos autoplay muted, loop inline, pause off-screen, and include a mute toggle that does not interrupt playback
- **Appearance**: Responsive Instagram-inspired InstaCloud styling with a persisted light/dark theme
- **User Profiles**: View any user's profile, bio, avatar, post grid, followers/following lists, edit your bio/profile picture, and view saved posts
- **Real-Time Direct Messages (Chat)**: 1:1 conversations, live WebSocket message delivery, typing indicators, read receipts, unread badges, and sharing posts to chat
- **24-Hour Stories**: Upload photo stories and view active community stories with progress indicators
- **Interactions & Search**: Comments (with delete support), hashtag extraction & clickable `#tags`, live search for `@users` and `#hashtags`, and persistent real-time notifications
- **Media Uploads**: Direct browser-to-Cloudinary image and video uploads via server-signed upload requests

## Requirements

- Node.js 18 or later
- PostgreSQL
- Redis (optional for single-instance dev; recommended for rate limiting, feed fan-out, and multi-instance pub/sub)
- A Cloudinary account (for uploading photos, videos, stories, and avatars)

## Local setup

1. Copy `.env.example` to `.env`.
2. Set your PostgreSQL, Redis, Cloudinary, and JWT configuration values. Do not commit `.env`.
3. Install dependencies: `npm install`.
4. Start the server: `npm start` (or `npm run dev`).
5. Open `http://localhost:3000` (Next.js frontend; the Express API runs at `http://localhost:8000`).

Use only one run mode at a time. Stop `npm run dev` before starting `npm start`; both modes use ports 3000 and 8000. `npm start` creates a production build before starting, while `npm run start:runtime` is for an already-built deployment image.

Set `FRONTEND_PORT` to the internal Next.js port (3000 by default). In deployment, Express listens on the platform-provided `PORT` and proxies page/static requests to Next.js; API and WebSocket requests stay on the same public host. Set `FRONTEND_URL` to the public frontend origin and include it in `CORS_ORIGIN`. Set `TRUST_PROXY` to the actual number of trusted reverse-proxy hops. The Next.js API rewrite currently targets `http://127.0.0.1:8000`, so the Next.js and Express processes must share a network namespace (as they do in the provided Docker image). The production database should present a certificate trusted by Node.js; TLS verification is enabled by default for remote PostgreSQL connections. `DB_SSL_REJECT_UNAUTHORIZED=false` is a temporary compatibility option only and weakens server identity checks.

## Docker

```sh
docker build -t instacloud .
docker run -p 3000:3000 -p 8000:8000 --env-file .env instacloud
```

The Docker image uses `npm ci`, builds Next.js during image creation, and starts the prebuilt app without rebuilding on every container restart. Deploy the new image to a staging environment first and confirm `/health`, login, media upload, and database connectivity before promoting it.

## Security notes

Use a strong, unique `JWT_SECRET` in production (`NODE_ENV=production` rejects missing/default secrets). Set `CORS_ORIGIN` to your production frontend origin(s) and `TRUST_PROXY` to the number of reverse-proxy hops when behind a load balancer. Redis rate limiting falls back to a per-process limit if Redis is unavailable; this fallback is not shared across multiple app instances, so restore Redis health promptly.

### Safe production rollout

These code changes do not connect to or modify any deployed environment. Before deploying:

1. Back up the database and test the release against a staging copy using the same PostgreSQL, Redis, Cloudinary, TLS, and proxy settings as production.
2. Keep the existing deployment and database rollback plan available. Do not disable remote database TLS verification except as a temporary, documented provider-compatibility workaround.
3. Use a staged/rolling deployment and verify health, registration/login, feed, uploads, chat, and notifications before shifting all traffic.
4. Do not run destructive migrations automatically during app startup. Review any schema or identity migrations against existing data before applying them.
