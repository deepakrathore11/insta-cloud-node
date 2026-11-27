// InstaCloud API gateway: CORS, rate limiting, route registration, and WebSocket hub.
const http = require("http");
const path = require("path");
const express = require("express");
const cors = require("cors");
const { WebSocketServer } = require("ws");
const { redis, initDb } = require("./db");
const { verifyToken, parsePositiveInt } = require("./middleware/auth");
const { publishUserEvent, subscribeUserEvents } = require("./realtime");

const app = express();
const LIMIT = parseInt(process.env.RATE_LIMIT || "120", 10);
const TRUST_PROXY = parseInt(process.env.TRUST_PROXY || "0", 10);
if (TRUST_PROXY > 0) app.set("trust proxy", TRUST_PROXY);

const allowedOrigins = (process.env.CORS_ORIGIN || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use(
  cors(
    allowedOrigins.length
      ? { origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)) }
      : undefined
  )
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

// Redis rate limiting: ratelimit:{ip}:{minute} -> INCR + EXPIRE 60.
app.use("/api", async (req, res, next) => {
  try {
    if (redis.status === "ready") {
      const key = `ratelimit:${req.ip}:${Math.floor(Date.now() / 60000)}`;
      const n = await redis.incr(key);
      if (n === 1) await redis.expire(key, 60);
      if (n > LIMIT) return res.status(429).json({ detail: "Too Many Requests" });
    }
  } catch {}
  next();
});

app.use("/api/v1/auth", require("./routes/auth"));
app.use("/api/v1/users", require("./routes/users"));
app.use("/api/v1", require("./routes/posts"));
app.use("/api/v1", require("./routes/interactions").router);
app.use("/api/v1", require("./routes/stories"));
app.use("/api/v1", require("./routes/messages"));
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.use(express.static(path.join(__dirname, "public")));

app.use((err, _req, res, _next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({ detail: "Malformed JSON request body." });
  }
  console.error(err);
  const message =
    process.env.NODE_ENV === "production"
      ? "Internal server error"
      : `Server error: ${err.message}`;
  res.status(err.status || 500).json({ detail: message });
});

// Real-time notifications & chat over WebSocket.
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  const uid = verifyToken(url.searchParams.get("token") || "");
  const allowedPath =
    url.pathname === "/api/v1/ws" || url.pathname === "/api/v1/ws/notifications";
  if (!allowedPath || !uid) return socket.destroy();

  wss.handleUpgrade(req, socket, head, (ws) => {
    const unsubscribe = subscribeUserEvents(uid, (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(msg);
    });

    ws.on("message", (raw) => {
      try {
        const data = JSON.parse(String(raw));
        if (data?.type === "chat:typing") {
          const toId = parsePositiveInt(data.to_user_id);
          if (toId && toId !== uid) {
            publishUserEvent(toId, {
              type: "chat:typing",
              from_user_id: uid,
              is_typing: Boolean(data.is_typing),
            }).catch(() => {});
          }
        }
      } catch {}
    });

    const heartbeat = setInterval(() => {
      if (ws.readyState === ws.OPEN) ws.ping();
    }, 30000);

    ws.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });
});

const PORT = process.env.PORT || 8000;
initDb()
  .then(() =>
    server.listen(PORT, () =>
      console.log(`InstaCloud is running at http://localhost:${PORT}`)
    )
  )
  .catch((e) => {
    console.error("Database connection failed. Check DATABASE_URL:", e.message);
    process.exit(1);
  });
