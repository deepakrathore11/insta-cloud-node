// Direct messaging / real-time 1:1 chat system (text, photos, and shared posts).
const router = require("express").Router();
const { pool } = require("../db");
const {
  auth,
  parsePositiveInt,
  parseNonNegativeInt,
  validateCloudinaryUrl,
} = require("../middleware/auth");
const { publishUserEvent } = require("../realtime");

function serializeMessage(row) {
  const sharedPost = row.shared_post_id && row.shared_post_image_url
    ? {
        post_id: row.shared_post_id,
        image_url: row.shared_post_image_url,
        caption: row.shared_post_caption || "",
        username: row.shared_post_username || "",
      }
    : null;
  return {
    message_id: row.message_id,
    sender_id: row.sender_id,
    recipient_id: row.recipient_id,
    body: row.body || "",
    media_url: row.media_url || "",
    shared_post_id: row.shared_post_id || null,
    shared_post: sharedPost,
    is_read: Boolean(row.is_read),
    created_at: row.created_at,
  };
}

router.get("/messages/unread-count", auth, async (req, res) => {
  const { rows } = await pool.query(
    "SELECT count(*)::int AS unread FROM messages WHERE recipient_id=$1 AND is_read=false",
    [req.user.user_id]
  );
  res.json({ unread_count: rows[0].unread });
});

router.get("/messages/conversations", auth, async (req, res) => {
  const me = req.user.user_id;
  const { rows } = await pool.query(
    `WITH latest AS (
       SELECT DISTINCT ON (
         CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END
       )
         message_id,
         sender_id,
         recipient_id,
         body,
         media_url,
         shared_post_id,
         is_read,
         created_at,
         CASE WHEN sender_id = $1 THEN recipient_id ELSE sender_id END AS partner_id
       FROM messages
       WHERE sender_id = $1 OR recipient_id = $1
       ORDER BY partner_id, created_at DESC, message_id DESC
     )
     SELECT l.partner_id AS user_id,
            u.username,
            u.profile_pic_url,
            l.message_id,
            l.sender_id,
            CASE
              WHEN l.body <> '' THEN l.body
              WHEN l.media_url <> '' THEN 'Sent a photo'
              WHEN l.shared_post_id IS NOT NULL THEN 'Shared a post'
              ELSE ''
            END AS last_message,
            l.is_read,
            l.created_at AS last_message_at,
            (SELECT count(*)::int FROM messages m
             WHERE m.sender_id = l.partner_id AND m.recipient_id = $1 AND m.is_read = false) AS unread_count
     FROM latest l
     JOIN users u ON u.user_id = l.partner_id
     ORDER BY l.created_at DESC, l.message_id DESC`,
    [me]
  );
  res.json(rows);
});

router.get("/messages/with/:userId", auth, async (req, res) => {
  const me = req.user.user_id;
  const partnerId = parsePositiveInt(req.params.userId);
  if (!partnerId || partnerId === me) {
    return res.status(400).json({ detail: "Invalid chat recipient." });
  }

  const requestedLimit =
    req.query.limit === undefined || req.query.limit === "" ? 40 : parseNonNegativeInt(req.query.limit);
  if (requestedLimit === null) {
    return res.status(400).json({ detail: "Invalid message pagination values." });
  }
  const limit = Math.min(Math.max(requestedLimit, 1), 100);
  const beforeId = req.query.before ? parsePositiveInt(req.query.before) : null;
  if (req.query.before && !beforeId) {
    return res.status(400).json({ detail: "Invalid message cursor." });
  }

  const partnerRes = await pool.query(
    "SELECT user_id AS id, username, bio, profile_pic_url FROM users WHERE user_id=$1",
    [partnerId]
  );
  if (!partnerRes.rows[0]) {
    return res.status(404).json({ detail: "User not found" });
  }

  const params = [me, partnerId, limit + 1];
  const beforeClause = beforeId ? "AND m.message_id < $4" : "";
  if (beforeId) params.push(beforeId);

  const { rows } = await pool.query(
    `SELECT m.message_id, m.sender_id, m.recipient_id, m.body, m.media_url,
            m.shared_post_id, m.is_read, m.created_at,
            sp.image_url AS shared_post_image_url,
            sp.caption AS shared_post_caption,
            su.username AS shared_post_username
     FROM messages m
     LEFT JOIN posts sp ON sp.post_id = m.shared_post_id
     LEFT JOIN users su ON su.user_id = sp.user_id
     WHERE ((m.sender_id = $1 AND m.recipient_id = $2)
         OR (m.sender_id = $2 AND m.recipient_id = $1))
       ${beforeClause}
     ORDER BY m.message_id DESC
     LIMIT $3`,
    params
  );

  const hasMore = rows.length > limit;
  const pageRows = rows.slice(0, limit).reverse().map(serializeMessage);

  if (!beforeId) {
    const readRes = await pool.query(
      `UPDATE messages SET is_read = true
       WHERE sender_id = $1 AND recipient_id = $2 AND is_read = false`,
      [partnerId, me]
    );
    if (readRes.rowCount > 0) {
      publishUserEvent(partnerId, {
        type: "chat:read",
        reader_id: me,
      }).catch((error) => console.error("[realtime] Failed to publish read receipt.", error));
    }
  }

  res.json({
    partner: partnerRes.rows[0],
    messages: pageRows,
    has_more: hasMore,
  });
});

router.post("/messages/with/:userId", auth, async (req, res) => {
  const me = req.user.user_id;
  const partnerId = parsePositiveInt(req.params.userId);
  if (!partnerId || partnerId === me) {
    return res.status(400).json({ detail: "Invalid chat recipient." });
  }

  const body = String(req.body?.body || "").trim();
  if (body.length > 2000) {
    return res.status(400).json({ detail: "Message must be 2000 characters or fewer." });
  }

  let mediaUrl = "";
  if (req.body?.media_url) {
    mediaUrl = validateCloudinaryUrl(req.body.media_url, "w_800,h_800,c_limit,q_auto,f_auto");
    if (!mediaUrl) {
      return res.status(400).json({ detail: "media_url must be a valid Cloudinary upload URL." });
    }
  }

  let sharedPost = null;
  let sharedPostId = null;
  if (req.body?.shared_post_id !== undefined && req.body?.shared_post_id !== null) {
    sharedPostId = parsePositiveInt(req.body.shared_post_id);
    if (!sharedPostId) {
      return res.status(400).json({ detail: "Invalid shared_post_id." });
    }
    const postRes = await pool.query(
      `SELECT p.post_id, p.image_url, p.caption, u.username
       FROM posts p JOIN users u USING(user_id)
       WHERE p.post_id=$1`,
      [sharedPostId]
    );
    if (!postRes.rows[0]) {
      return res.status(404).json({ detail: "Shared post not found." });
    }
    sharedPost = postRes.rows[0];
  }

  if (!body && !mediaUrl && !sharedPostId) {
    return res.status(400).json({ detail: "Message cannot be empty." });
  }

  const partnerRes = await pool.query(
    "SELECT user_id AS id, username, profile_pic_url FROM users WHERE user_id=$1",
    [partnerId]
  );
  if (!partnerRes.rows[0]) {
    return res.status(404).json({ detail: "User not found" });
  }

  const { rows } = await pool.query(
    `INSERT INTO messages(sender_id, recipient_id, body, media_url, shared_post_id)
     VALUES($1, $2, $3, $4, $5)
     RETURNING message_id, sender_id, recipient_id, body, media_url, shared_post_id, is_read, created_at`,
    [me, partnerId, body, mediaUrl, sharedPostId]
  );

  const msg = {
    ...rows[0],
    shared_post: sharedPost,
    sender_username: req.user.username,
    sender_profile_pic_url: req.user.profile_pic_url || "",
    recipient_username: partnerRes.rows[0].username,
    recipient_profile_pic_url: partnerRes.rows[0].profile_pic_url || "",
  };

  publishUserEvent(partnerId, { type: "chat:message", message: msg }).catch((error) =>
    console.error("[realtime] Failed to deliver message to recipient.", error)
  );
  publishUserEvent(me, { type: "chat:message", message: msg }).catch((error) =>
    console.error("[realtime] Failed to deliver message to sender.", error)
  );

  res.status(201).json(msg);
});

router.delete("/messages/:messageId", auth, async (req, res) => {
  const me = req.user.user_id;
  const messageId = parsePositiveInt(req.params.messageId);
  if (!messageId) {
    return res.status(400).json({ detail: "Invalid message id." });
  }

  const { rows } = await pool.query(
    `DELETE FROM messages
     WHERE message_id=$1 AND sender_id=$2
     RETURNING message_id, sender_id, recipient_id`,
    [messageId, me]
  );
  const deleted = rows[0];
  if (!deleted) {
    return res.status(404).json({ detail: "Message not found or cannot be unsent." });
  }

  const event = {
    type: "chat:unsent",
    message_id: deleted.message_id,
    recipient_id: deleted.recipient_id,
  };
  publishUserEvent(deleted.recipient_id, event).catch((error) =>
    console.error("[realtime] Failed to deliver unsent-message event.", error)
  );
  publishUserEvent(me, event).catch((error) =>
    console.error("[realtime] Failed to deliver unsent-message event to sender.", error)
  );

  res.json({ ok: true, message_id: deleted.message_id });
});

router.post("/messages/with/:userId/read", auth, async (req, res) => {
  const me = req.user.user_id;
  const partnerId = parsePositiveInt(req.params.userId);
  if (!partnerId || partnerId === me) {
    return res.status(400).json({ detail: "Invalid user id." });
  }
  const result = await pool.query(
    "UPDATE messages SET is_read=true WHERE sender_id=$1 AND recipient_id=$2 AND is_read=false",
    [partnerId, me]
  );
  if (result.rowCount > 0) {
    publishUserEvent(partnerId, {
      type: "chat:read",
      reader_id: me,
    }).catch((error) => console.error("[realtime] Failed to publish read receipt.", error));
  }
  res.json({ ok: true, updated: result.rowCount });
});

module.exports = router;
