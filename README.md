# InstaCloud

An Instagram-inspired social sharing app built with Node.js, Express 5, PostgreSQL, Redis, WebSockets, and Cloudinary. The frontend lives in `public/index.html`, `public/styles.css`, and `public/app.js`.

## Features

- **Accounts & Auth**: Registration and login with bcrypt password hashing and JWT bearer auth
- **Feeds & Explore**: Home offers Discover and Following feeds (Redis sorted-set fan-out with PostgreSQL fallback); the combined Search/Explore page pairs live user and hashtag search with a browsable recent-post grid. Double-tap to like, with persistent like & bookmark state
- **User Profiles**: View any user's profile, bio, avatar, post grid, followers/following lists, edit your bio/profile picture, and view saved posts
- **Real-Time Direct Messages (Chat)**: 1:1 conversations, live WebSocket message delivery, typing indicators, read receipts, unread badges, and sharing posts to chat
- **24-Hour Stories**: Upload photo stories and view active community stories with progress indicators
- **Interactions & Search**: Comments (with delete support), hashtag extraction & clickable `#tags`, live search for `@users` and `#hashtags`, and persistent real-time notifications
- **Image Uploads**: Direct browser-to-Cloudinary uploads via server-signed upload requests

## Requirements

- Node.js 18 or later
- PostgreSQL
- Redis (optional for single-instance dev; recommended for rate limiting, feed fan-out, and multi-instance pub/sub)
- A Cloudinary account (for uploading new photos/stories/avatars)

## Local setup

1. Copy `.env.example` to `.env`.
2. Add your PostgreSQL, Redis, Cloudinary, and JWT configuration values.
3. Install dependencies: `npm install`.
4. Start the server: `npm start` (or `npm run dev`).
5. Open `http://localhost:8000`.

## Docker

```sh
docker build -t instacloud .
docker run -p 8000:8000 --env-file .env instacloud
```

## Security notes

Use a strong, unique `JWT_SECRET` in production (`NODE_ENV=production` rejects missing/default secrets). Set `CORS_ORIGIN` to your production domain(s) and `TRUST_PROXY` to the number of reverse-proxy hops when behind a load balancer.
