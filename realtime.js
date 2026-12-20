// Real-time event fanout via Redis Pub/Sub with local in-process fallback.
const { EventEmitter } = require("events");
const { redis } = require("./db");

const localBus = new EventEmitter();
localBus.setMaxListeners(0);

async function publishUserEvent(userId, payload) {
  const channel = `events:user:${userId}`;
  const serialized = JSON.stringify(payload);
  try {
    if (redis.status === "ready") {
      await redis.publish(channel, serialized);
      return;
    }
  } catch (error) {
    console.error("[realtime] Redis publish failed; falling back to local delivery.", error);
  }
  localBus.emit(channel, serialized);
}

function subscribeUserEvents(userId, onMessage) {
  const channel = `events:user:${userId}`;
  const localHandler = (msg) => onMessage(msg);
  localBus.on(channel, localHandler);

  let sub = null;
  if (redis.status === "ready" || redis.status === "connecting" || redis.status === "connect") {
    try {
      sub = redis.duplicate();
      sub.on("error", (error) => console.error("[realtime] Redis subscription failed.", error));
      sub.subscribe(channel).catch((error) =>
        console.error("[realtime] Could not subscribe to Redis channel.", error)
      );
      sub.on("message", (_ch, msg) => onMessage(msg));
    } catch (error) {
      console.error("[realtime] Could not create Redis subscription.", error);
      sub = null;
    }
  }

  return () => {
    localBus.off(channel, localHandler);
    if (sub) sub.quit().catch((error) => console.error("[realtime] Could not close Redis subscription.", error));
  };
}

module.exports = { publishUserEvent, subscribeUserEvents };
