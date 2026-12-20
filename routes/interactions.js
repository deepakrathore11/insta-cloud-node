// Likes, bookmarks, comments, mentions, and real-time persistent notifications.
const router = require("express").Router();
const { pool } = require("../db");
const { auth, parsePositiveInt } = require("../middleware/auth");
const { publishUserEvent } = require("../realtime");

async function createNotification({ userId, actor, type, postId = null, message }) {
  if (!userId || userId === actor.user_id) return;
  const { rows } = await pool.query(
    `INSERT INTO notifications(user_id, actor_id, type, post_id, message)
     VALUES($1, $2, $3, $4, $5)
     RETURNING notification_id, type, post_id, message, is_read, created_at`,
    [userId, actor.user_id, type, postId, message]
  );
  await publishUserEvent(userId, {
    type: "notification",
    notification: {
      ...rows[0],
      actor_id: actor.user_id,
      actor_username: actor.username,
      actor_profile_pic_url: actor.profile_pic_url || "",
      text: `${actor.username} ${message}`,
    },
  });
}

async function notifyMentions({ text, actor, postId, message }) {
  if (!text) return;
  const names = [...new Set([...text.matchAll(/@([a-zA-Z0-9._]{2,30})/g)].map((m) => m[1].toLowerCase()))]
    .filter((u) => u !== actor.username.toLowerCase())
    .slice(0, 10);
  if (!names.length) return;
  const { rows } = await pool.query(
    "SELECT user_id FROM users WHERE LOWER(username) = ANY($1::text[])",
    [names]
  );
  for (const row of rows) {
    await createNotification({
      userId: row.user_id,
      actor,
      type: "mention",
      postId,
      message,
    });
  }
}

router.post("/posts/:id/like", auth, async (req, res) => {
  const pid = parsePositiveInt(req.params.id);
  if (!pid) return res.status(400).json({ detail: "Invalid post id." });
  const me = req.user.user_id;

  const client = await pool.connect();
  let ownerId = null;
  let liked = false;
  let likesCount = 0;

  try {
    await client.query("BEGIN");
    const postRes = await client.query(
      "SELECT user_id FROM posts WHERE post_id=$1 FOR UPDATE",
      [pid]
    );
    if (!postRes.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ detail: "Post not found" });
    }
    ownerId = postRes.rows[0].user_id;

    const del = await client.query(
      "DELETE FROM likes WHERE user_id=$1 AND post_id=$2",
      [me, pid]
    );
    if (del.rowCount === 0) {
      await client.query(
        "INSERT INTO likes(user_id, post_id) VALUES($1, $2) ON CONFLICT DO NOTHING",
        [me, pid]
      );
      liked = true;
    }

    const upd = await client.query(
      `UPDATE posts
       SET likes_count = (SELECT count(*) FROM likes WHERE post_id=$1)::int
       WHERE post_id=$1
       RETURNING likes_count`,
      [pid]
    );
    likesCount = upd.rows[0].likes_count;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  if (liked) {
    createNotification({
      userId: ownerId,
      actor: req.user,
      type: "like",
      postId: pid,
      message: "liked your post",
    }).catch((error) => console.error("[notifications] Failed to create like notification.", error));
  }

  res.json({ liked, likes_count: likesCount });
});

router.post("/posts/:id/save", auth, async (req, res) => {
  const pid = parsePositiveInt(req.params.id);
  if (!pid) return res.status(400).json({ detail: "Invalid post id." });
  const me = req.user.user_id;

  const post = (await pool.query("SELECT post_id FROM posts WHERE post_id=$1", [pid])).rows[0];
  if (!post) return res.status(404).json({ detail: "Post not found" });

  const del = await pool.query("DELETE FROM bookmarks WHERE user_id=$1 AND post_id=$2", [me, pid]);
  if (del.rowCount) return res.json({ saved: false });

  await pool.query(
    "INSERT INTO bookmarks(user_id, post_id) VALUES($1, $2) ON CONFLICT DO NOTHING",
    [me, pid]
  );
  res.json({ saved: true });
});

router.post("/posts/:id/comments", auth, async (req, res) => {
  const pid = parsePositiveInt(req.params.id);
  if (!pid) return res.status(400).json({ detail: "Invalid post id." });
  const text = String(req.body?.text || "").trim();
  if (!text || text.length > 500) {
    return res.status(400).json({ detail: "A comment must contain between 1 and 500 characters." });
  }

  const post = (await pool.query("SELECT user_id FROM posts WHERE post_id=$1", [pid])).rows[0];
  if (!post) return res.status(404).json({ detail: "Post not found" });

  const { rows } = await pool.query(
    `INSERT INTO comments(post_id,user_id,comment_text) VALUES($1,$2,$3)
     RETURNING comment_id, created_at`,
    [pid, req.user.user_id, text]
  );
  createNotification({
    userId: post.user_id,
    actor: req.user,
    type: "comment",
    postId: pid,
    message: "commented on your post",
  }).catch((error) => console.error("[notifications] Failed to create comment notification.", error));
  notifyMentions({
    text,
    actor: req.user,
    postId: pid,
    message: "mentioned you in a comment",
  }).catch((error) => console.error("[notifications] Failed to process comment mentions.", error));

  res.status(201).json({
    comment_id: rows[0].comment_id,
    user_id: req.user.user_id,
    username: req.user.username,
    profile_pic_url: req.user.profile_pic_url || "",
    text,
    created_at: rows[0].created_at,
  });
});

router.get("/posts/:id/comments", async (req, res) => {
  const pid = parsePositiveInt(req.params.id);
  if (!pid) return res.status(400).json({ detail: "Invalid post id." });
  const { rows } = await pool.query(
    `SELECT c.comment_id, c.user_id, u.username, u.profile_pic_url,
            c.comment_text AS text, c.created_at
     FROM comments c
     JOIN users u USING(user_id)
     WHERE c.post_id=$1
     ORDER BY c.created_at ASC`,
    [pid]
  );
  res.json(rows);
});

router.delete("/comments/:id", auth, async (req, res) => {
  const cid = parsePositiveInt(req.params.id);
  if (!cid) return res.status(400).json({ detail: "Invalid comment id." });
  const { rows } = await pool.query(
    `SELECT c.user_id, p.user_id AS post_owner_id
     FROM comments c JOIN posts p USING(post_id)
     WHERE c.comment_id=$1`,
    [cid]
  );
  if (!rows[0]) return res.status(404).json({ detail: "Comment not found" });
  if (rows[0].user_id !== req.user.user_id && rows[0].post_owner_id !== req.user.user_id) {
    return res.status(403).json({ detail: "You cannot delete this comment." });
  }
  await pool.query("DELETE FROM comments WHERE comment_id=$1", [cid]);
  res.json({ deleted: true, comment_id: cid });
});

router.get("/notifications", auth, async (req, res) => {
  const me = req.user.user_id;
  const { rows } = await pool.query(
    `SELECT n.notification_id, n.type, n.post_id, n.message, n.is_read, n.created_at,
            u.user_id AS actor_id, u.username AS actor_username, u.profile_pic_url AS actor_profile_pic_url,
            p.image_url AS post_image_url
     FROM notifications n
     JOIN users u ON u.user_id = n.actor_id
     LEFT JOIN posts p ON p.post_id = n.post_id
     WHERE n.user_id = $1
     ORDER BY n.created_at DESC
     LIMIT 40`,
    [me]
  );
  const unreadCount = rows.filter((r) => !r.is_read).length;
  res.json({ unread_count: unreadCount, notifications: rows });
});

router.post("/notifications/read", auth, async (req, res) => {
  await pool.query(
    "UPDATE notifications SET is_read=true WHERE user_id=$1 AND is_read=false",
    [req.user.user_id]
  );
  res.json({ ok: true });
});

module.exports = { router, createNotification, notifyMentions };
