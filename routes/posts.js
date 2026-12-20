// Posts, bookmarks, hashtag discovery, and timeline feeds (Redis + PostgreSQL).
const router = require("express").Router();
const { pool, redis, cloudinary } = require("../db");
const {
  auth,
  optionalAuth,
  parsePositiveInt,
  parseNonNegativeInt,
  validateCloudinaryMediaUrl,
  validateCloudinaryUrl,
  destroyCloudinaryMedia,
} = require("../middleware/auth");
const { fanOut, rebuildUserFeed, removePostFromFeeds } = require("../workers/fanout");
const { notifyMentions } = require("./interactions");

const extractTags = (caption) =>
  [...new Set([...String(caption || "").matchAll(/#(\w+)/g)].map((m) => m[1].toLowerCase()))].sort();

const ser = (p) => ({
  post_id: p.post_id,
  user_id: p.user_id,
  username: p.username,
  profile_pic_url: p.profile_pic_url || "",
  image_url: p.image_url,
  media_url: p.image_url,
  media_type: p.media_type || "image",
  caption: p.caption,
  hashtags: p.hashtags || [],
  likes_count: Number(p.likes_count || 0),
  comments_count: Number(p.comments_count || 0),
  liked_by_me: Boolean(p.liked_by_me),
  saved_by_me: Boolean(p.saved_by_me),
  created_at: p.created_at,
});

const POST_SELECT = `
  SELECT p.*, u.username, u.profile_pic_url,
    (SELECT count(*) FROM comments c WHERE c.post_id = p.post_id)::int AS comments_count,
    EXISTS(SELECT 1 FROM likes l WHERE l.post_id = p.post_id AND l.user_id = $1) AS liked_by_me,
    EXISTS(SELECT 1 FROM bookmarks b WHERE b.post_id = p.post_id AND b.user_id = $1) AS saved_by_me
  FROM posts p
  JOIN users u USING(user_id)
`;

// Provide a signed upload so the browser can send images directly to Cloudinary.
router.get("/posts/upload-signature", auth, (_req, res) => {
  const cfg = cloudinary.config();
  if (!cfg.cloud_name || !cfg.api_key || !cfg.api_secret) {
    return res.status(503).json({ detail: "Media uploads are not configured on the server." });
  }
  const params = { timestamp: Math.round(Date.now() / 1000), folder: "instacloud" };
  const signature = cloudinary.utils.api_sign_request(params, cfg.api_secret);
  res.json({ ...params, signature, api_key: cfg.api_key, cloud_name: cfg.cloud_name });
});

router.post("/posts", auth, async (req, res) => {
  const { image_url, media_url, media_type = "image", caption = "" } = req.body || {};
  const sourceUrl = media_url || image_url;
  if (media_type !== "image" && media_type !== "video") {
    return res.status(400).json({ detail: "media_type must be image or video." });
  }
  const url =
    media_type === "video"
      ? validateCloudinaryMediaUrl(sourceUrl, "video", "c_limit,w_1080,q_auto:good,f_mp4")
      : validateCloudinaryUrl(sourceUrl);
  if (!url) {
    return res.status(400).json({
      detail: `A valid Cloudinary ${media_type} upload URL is required.`,
    });
  }
  const cleanCaption = String(caption || "").trim().slice(0, 2200);
  const tags = extractTags(cleanCaption);

  const { rows } = await pool.query(
    `INSERT INTO posts(user_id,image_url,media_type,caption,hashtags) VALUES($1,$2,$3,$4,$5)
     RETURNING *, extract(epoch from created_at) AS ts`,
    [req.user.user_id, url, media_type, cleanCaption, tags]
  );
  const p = rows[0];
  fanOut(p.post_id, req.user.user_id, Number(p.ts)).catch((error) =>
    console.error("[feed] Failed to fan out post.", error)
  );
  notifyMentions({
    text: cleanCaption,
    actor: req.user,
    postId: p.post_id,
    message: "mentioned you in a post",
  }).catch((error) => console.error("[notifications] Failed to process post mentions.", error));

  res.status(201).json(
    ser({
      ...p,
      username: req.user.username,
      profile_pic_url: req.user.profile_pic_url,
      comments_count: 0,
      liked_by_me: false,
      saved_by_me: false,
    })
  );
});

router.get("/feed", auth, async (req, res) => {
  const mode = req.query.mode === "following" ? "following" : "all";
  const requestedLimit =
    req.query.limit === undefined || req.query.limit === "" ? 15 : parseNonNegativeInt(req.query.limit);
  const offset =
    req.query.offset === undefined || req.query.offset === "" ? 0 : parseNonNegativeInt(req.query.offset);
  if (requestedLimit === null || offset === null) {
    return res.status(400).json({ detail: "Invalid feed pagination values." });
  }
  const limit = Math.min(Math.max(requestedLimit, 1), 50);
  const me = req.user.user_id;

  if (mode === "following") {
    let redisIds = null;
    if (redis.status === "ready") {
      try {
        const key = `feed:user:${me}`;
        const exists = await redis.exists(key);
        if (exists) {
          redisIds = (await redis.zrevrange(key, offset, offset + limit))
            .map((id) => parseInt(id, 10))
            .filter((id) => Number.isInteger(id) && id > 0);
        } else {
          const allIds = await rebuildUserFeed(me);
          redisIds = allIds.slice(offset, offset + limit + 1);
        }
      } catch {
        redisIds = null;
      }
    }

    if (Array.isArray(redisIds)) {
      if (!redisIds.length) {
        return res.json({ source: "redis-following", posts: [], has_more: false, next_offset: offset });
      }
      const hasMore = redisIds.length > limit;
      const pageIds = redisIds.slice(0, limit);
      const { rows } = await pool.query(
        `${POST_SELECT} WHERE p.post_id = ANY($2::int[]) ORDER BY p.created_at DESC`,
        [me, pageIds]
      );
      return res.json({
        source: "redis-following",
        posts: rows.map(ser),
        has_more: hasMore,
        next_offset: offset + pageIds.length,
      });
    }

    const { rows } = await pool.query(
      `${POST_SELECT}
       WHERE p.user_id = $1
          OR p.user_id IN (SELECT following_id FROM follows WHERE follower_id = $1)
       ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,
      [me, limit + 1, offset]
    );
    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    return res.json({
      source: "postgres-following",
      posts: pageRows.map(ser),
      has_more: hasMore,
      next_offset: offset + pageRows.length,
    });
  }

  const { rows } = await pool.query(
    `${POST_SELECT} ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,
    [me, limit + 1, offset]
  );
  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit);
  res.json({
    source: "postgres-global",
    posts: pageRows.map(ser),
    has_more: hasMore,
    next_offset: offset + pageRows.length,
  });
});

router.get("/posts/saved", auth, async (req, res) => {
  const me = req.user.user_id;
  const { rows } = await pool.query(
    `SELECT p.*, u.username, u.profile_pic_url,
       (SELECT count(*) FROM comments c WHERE c.post_id = p.post_id)::int AS comments_count,
       EXISTS(SELECT 1 FROM likes l WHERE l.post_id = p.post_id AND l.user_id = $1) AS liked_by_me,
       true AS saved_by_me
     FROM bookmarks b
     JOIN posts p USING(post_id)
     JOIN users u ON u.user_id = p.user_id
     WHERE b.user_id = $1
     ORDER BY b.created_at DESC LIMIT 60`,
    [me]
  );
  res.json(rows.map(ser));
});

router.get("/posts/tag/:tag", optionalAuth, async (req, res) => {
  const me = req.user?.user_id || 0;
  const tag = String(req.params.tag || "").trim().replace(/^#/, "").toLowerCase();
  if (!tag) return res.status(400).json({ detail: "Hashtag is required." });
  const { rows } = await pool.query(
    `${POST_SELECT} WHERE p.hashtags @> ARRAY[$2]::text[] ORDER BY p.created_at DESC LIMIT 30`,
    [me, tag]
  );
  res.json(rows.map(ser));
});

router.get("/posts/:id", optionalAuth, async (req, res) => {
  const pid = parsePositiveInt(req.params.id);
  if (!pid) return res.status(400).json({ detail: "Invalid post id." });
  const me = req.user?.user_id || 0;
  const { rows } = await pool.query(`${POST_SELECT} WHERE p.post_id = $2`, [me, pid]);
  if (!rows[0]) return res.status(404).json({ detail: "Post not found" });
  res.json(ser(rows[0]));
});

router.patch("/posts/:id", auth, async (req, res) => {
  const pid = parsePositiveInt(req.params.id);
  if (!pid) return res.status(400).json({ detail: "Invalid post id." });
  const caption = String(req.body?.caption ?? "").trim().slice(0, 2200);
  const tags = extractTags(caption);

  const existing = await pool.query("SELECT user_id FROM posts WHERE post_id=$1", [pid]);
  if (!existing.rows[0]) return res.status(404).json({ detail: "Post not found" });
  if (existing.rows[0].user_id !== req.user.user_id) {
    return res.status(403).json({ detail: "You can only edit your own posts." });
  }

  await pool.query("UPDATE posts SET caption=$2, hashtags=$3 WHERE post_id=$1", [pid, caption, tags]);
  const { rows } = await pool.query(`${POST_SELECT} WHERE p.post_id=$2`, [req.user.user_id, pid]);
  res.json(ser(rows[0]));
});

router.delete("/posts/:id", auth, async (req, res) => {
  const pid = parsePositiveInt(req.params.id);
  if (!pid) return res.status(400).json({ detail: "Invalid post id." });
  const { rows } = await pool.query(
    "SELECT user_id, image_url, media_type FROM posts WHERE post_id=$1",
    [pid]
  );
  if (!rows[0]) return res.status(404).json({ detail: "Post not found" });
  if (rows[0].user_id !== req.user.user_id) {
    return res.status(403).json({ detail: "You can only delete your own posts." });
  }
  await pool.query("DELETE FROM posts WHERE post_id=$1", [pid]);
  removePostFromFeeds(pid, req.user.user_id).catch((error) =>
    console.error("[feed] Failed to remove a deleted post from cached feeds.", error)
  );
  destroyCloudinaryMedia(rows[0].image_url, rows[0].media_type || "image").catch((error) =>
    console.error("[media] Failed to delete removed post media.", error)
  );
  res.json({ deleted: true, post_id: pid });
});

module.exports = router;
