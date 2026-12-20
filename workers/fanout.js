// Background worker & cache sync for per-user Redis sorted-set feeds.
const { pool, redis } = require("../db");

const FEED_TTL_SECONDS = 3600;
const FEED_MAX_ITEMS = 200;

async function fanOut(postId, userId, ts) {
  if (redis.status !== "ready") return;
  const { rows } = await pool.query(
    "SELECT follower_id FROM follows WHERE following_id=$1",
    [userId]
  );
  const targets = [...new Set([...rows.map((r) => r.follower_id), userId])];
  const chunkSize = 500;
  for (let i = 0; i < targets.length; i += chunkSize) {
    const pipe = redis.pipeline();
    for (const id of targets.slice(i, i + chunkSize)) {
      const key = `feed:user:${id}`;
      pipe.zadd(key, ts, String(postId));
      pipe.zremrangebyrank(key, 0, -(FEED_MAX_ITEMS + 1));
      pipe.expire(key, FEED_TTL_SECONDS);
    }
    await pipe.exec();
  }
}

async function invalidateUserFeed(userId) {
  if (redis.status !== "ready") return;
  try {
    await redis.del(`feed:user:${userId}`);
  } catch (error) {
    console.error("[feed] Failed to invalidate Redis feed.", error);
  }
}

async function invalidateUserFeeds(userIds) {
  if (redis.status !== "ready" || !userIds.length) return;
  const keys = [...new Set(userIds)].map((userId) => `feed:user:${userId}`);
  try {
    for (let i = 0; i < keys.length; i += 500) {
      await redis.del(...keys.slice(i, i + 500));
    }
  } catch (error) {
    console.error("[feed] Failed to invalidate affected Redis feeds.", error);
  }
}

async function rebuildUserFeed(userId) {
  const { rows } = await pool.query(
    `SELECT post_id, extract(epoch from created_at) AS ts
     FROM posts
     WHERE user_id = $1
        OR user_id IN (SELECT following_id FROM follows WHERE follower_id = $1)
     ORDER BY created_at DESC
     LIMIT $2`,
    [userId, FEED_MAX_ITEMS]
  );
  if (redis.status === "ready") {
    try {
      const key = `feed:user:${userId}`;
      const pipe = redis.pipeline();
      pipe.del(key);
      for (const r of rows) {
        pipe.zadd(key, Number(r.ts), String(r.post_id));
      }
      if (rows.length) pipe.expire(key, FEED_TTL_SECONDS);
      await pipe.exec();
    } catch (error) {
      console.error("[feed] Failed to rebuild Redis feed cache.", error);
    }
  }
  return rows.map((r) => r.post_id);
}

async function removePostFromFeeds(postId, ownerId) {
  if (redis.status !== "ready") return;
  try {
    const { rows } = await pool.query(
      "SELECT follower_id FROM follows WHERE following_id=$1",
      [ownerId]
    );
    const targets = [...new Set([...rows.map((r) => r.follower_id), ownerId])];
    const pipe = redis.pipeline();
    for (const id of targets) {
      pipe.zrem(`feed:user:${id}`, String(postId));
    }
    await pipe.exec();
  } catch (error) {
    console.error("[feed] Failed to remove post from Redis feeds.", error);
  }
}

module.exports = {
  fanOut,
  invalidateUserFeed,
  invalidateUserFeeds,
  rebuildUserFeed,
  removePostFromFeeds,
};
