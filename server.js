// InstaCloud API gateway: CORS, rate limiting, route registration, and WebSocket hub.
const http = require("http");
const express = require("express");
const cors = require("cors");
const { WebSocketServer } = require("ws");
const { redis, initDb } = require("./db");
const { verifyToken, parsePositiveInt } = require("./middleware/auth");
const { publishUserEvent, subscribeUserEvents } = require("./realtime");

const app = express();
function readNonNegativeInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a non-negative integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} must be a safe integer.`);
  return value;
}

const LIMIT = readNonNegativeInt("RATE_LIMIT", 120);
const TRUST_PROXY = readNonNegativeInt("TRUST_PROXY", 0);
if (LIMIT < 1) throw new Error("RATE_LIMIT must be greater than zero.");
if (TRUST_PROXY > 0) app.set("trust proxy", TRUST_PROXY);

const allowedOrigins = (process.env.CORS_ORIGIN || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const normalizedAllowedOrigins = new Set(
  [...allowedOrigins, process.env.FRONTEND_URL || ""]
    .filter(Boolean)
    .map((origin) => {
      try {
        return new URL(origin).origin;
      } catch {
        throw new Error("CORS_ORIGIN and FRONTEND_URL entries must be valid URLs.");
      }
    })
);
app.use(
  cors(
    allowedOrigins.length
      ? { origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)) }
      : undefined
  )
);

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

const localRateLimits = new Map();
let lastRateLimitWarning = 0;
let lastRateLimitCleanup = 0;

function warnRateLimitFallback(error) {
  if (Date.now() - lastRateLimitWarning < 60000) return;
  lastRateLimitWarning = Date.now();
  console.error(
    "[rate-limit] Redis is unavailable; using a per-process fallback.",
    error ? error.message : ""
  );
}

function consumeLocalRateLimit(ip) {
  const now = Date.now();
  const window = Math.floor(now / 60000);
  const current = localRateLimits.get(ip);
  const count = current?.window === window ? current.count + 1 : 1;
  localRateLimits.set(ip, { window, count });

  if (now - lastRateLimitCleanup >= 300000 || localRateLimits.size > 10000) {
    lastRateLimitCleanup = now;
    for (const [key, value] of localRateLimits) {
      if (value.window < window) localRateLimits.delete(key);
    }
  }
  return count;
}

app.use("/api", async (req, res, next) => {
  let count;
  try {
    if (redis.status === "ready") {
      const key = `ratelimit:${req.ip}:${Math.floor(Date.now() / 60000)}`;
      count = await redis.incr(key);
      if (count === 1) await redis.expire(key, 60);
    } else {
      warnRateLimitFallback();
    }
  } catch (error) {
    warnRateLimitFallback(error);
    count = undefined;
  }
  if (count === undefined) count = consumeLocalRateLimit(req.ip);
  if (count > LIMIT) return res.status(429).json({ detail: "Too Many Requests" });
  next();
});

app.use("/api/v1/auth", require("./routes/auth"));
app.use("/api/v1/users", require("./routes/users"));
app.use("/api/v1", require("./routes/posts"));
app.use("/api/v1", require("./routes/interactions").router);
app.use("/api/v1", require("./routes/stories"));
app.use("/api/v1", require("./routes/messages"));
app.get("/health", (_req, res) => res.json({ status: "ok" }));
app.get(["/", "/index.html"], (_req, res) => {
  res.redirect(process.env.FRONTEND_URL || "http://localhost:3000");
});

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
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 16 * 1024,
  perMessageDeflate: false,
  handleProtocols: (protocols) => (protocols.has("instacloud") ? "instacloud" : false),
});

function isAllowedWebSocketOrigin(origin, host) {
  if (!origin) return true;
  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    return false;
  }
  if (normalizedAllowedOrigins.size) return normalizedAllowedOrigins.has(parsedOrigin.origin);
  try {
    return parsedOrigin.hostname === new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
}

server.on("upgrade", (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, "http://localhost");
  } catch {
    return socket.destroy();
  }
  const offeredProtocols = String(req.headers["sec-websocket-protocol"] || "")
    .split(",")
    .map((protocol) => protocol.trim());
  const tokenProtocol = offeredProtocols.find((protocol) => protocol.startsWith("instacloud.jwt."));
  const token = tokenProtocol
    ? tokenProtocol.slice("instacloud.jwt.".length)
    : url.searchParams.get("token") || "";
  const origin = req.headers.origin;
  if (!isAllowedWebSocketOrigin(origin, req.headers.host || "")) return socket.destroy();
  const uid = verifyToken(token);
  const allowedPath =
    url.pathname === "/api/v1/ws" || url.pathname === "/api/v1/ws/notifications";
  if (!allowedPath || !uid) return socket.destroy();

  wss.handleUpgrade(req, socket, head, (ws) => {
    const unsubscribe = subscribeUserEvents(uid, (msg) => {
      if (ws.readyState === ws.OPEN) ws.send(msg);
    });

    let messageWindowStartedAt = Date.now();
    let messageCount = 0;
    ws.on("message", (raw, isBinary) => {
      const now = Date.now();
      if (now - messageWindowStartedAt >= 60000) {
        messageWindowStartedAt = now;
        messageCount = 0;
      }
      if (isBinary || ++messageCount > 60) {
        ws.close(1008, "Message limit exceeded");
        return;
      }

      let data;
      try {
        data = JSON.parse(String(raw));
      } catch {
        ws.close(1003, "Invalid JSON");
        return;
      }
      if (data?.type === "chat:typing") {
        const toId = parsePositiveInt(data.to_user_id);
        if (toId && toId !== uid) {
          publishUserEvent(toId, {
            type: "chat:typing",
            from_user_id: uid,
            is_typing: Boolean(data.is_typing),
          }).catch((error) => console.error("[websocket] Failed to publish typing event.", error));
        }
      }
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
