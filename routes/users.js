// User profiles, account deletion, search, suggestions, and social graph.
const router = require("express").Router();
const bcrypt = require("bcryptjs");
const { pool } = require("../db");
const {
  auth,
  optionalAuth,
  parsePositiveInt,
  validateCloudinaryUrl,
  destroyCloudinaryImage,
} = require("../middleware/auth");
const { createNotification } = require("./interactions");
const { invalidateUserFeed, invalidateUserFeeds } = require("../workers/fanout");

router.get("/me", auth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.user_id AS id, u.username, u.email, u.bio, u.profile_pic_url,
      (SELECT count(*) FROM follows WHERE following_id=u.user_id)::int AS followers,
      (SELECT count(*) FROM follows WHERE follower_id=u.user_id)::int AS following,
      (SELECT count(*) FROM posts WHERE user_id=u.user_id)::int AS posts
     FROM users u WHERE u.user_id=$1`,
    [req.user.user_id]
  );
  res.json(rows[0]);
});

router.patch("/me", auth, async (req, res) => {
  const bio = typeof req.body?.bio === "string" ? req.body.bio.trim().slice(0, 300) : undefined;
  const rawPic = req.body?.profile_pic_url;
  let profilePicUrl;

  if (rawPic !== undefined) {
    if (rawPic === "" || rawPic === null) {
      profilePicUrl = "";
    } else {
      profilePicUrl = validateCloudinaryUrl(rawPic, "w_320,h_320,c_fill,g_face,q_auto,f_auto");
      if (!profilePicUrl) {
        return res.status(400).json({ detail: "profile_pic_url must be a valid Cloudinary upload URL." });
      }
    }
  }

  const prevPic = req.user.profile_pic_url;
  const { rows } = await pool.query(
    `UPDATE users
     SET bio = COALESCE($2, bio),
         profile_pic_url = COALESCE($3, profile_pic_url)
     WHERE user_id = $1
     RETURNING user_id AS id, username, bio, profile_pic_url`,
    [req.user.user_id, bio ?? null, profilePicUrl ?? null]
  );

  if (profilePicUrl !== undefined && prevPic && prevPic !== profilePicUrl) {
    destroyCloudinaryImage(prevPic).catch((error) =>
      console.error("[media] Failed to delete the previous profile image.", error)
    );
  }
  res.json(rows[0]);
});

router.delete("/me", auth, async (req, res) => {
  const password = String(req.body?.password || "");
  if (!password) {
    return res.status(400).json({ detail: "Please confirm your password to delete your account." });
  }
  const { rows } = await pool.query(
    "SELECT password_hash, profile_pic_url FROM users WHERE user_id=$1",
    [req.user.user_id]
  );
  if (!rows[0] || !(await bcrypt.compare(password, rows[0].password_hash))) {
    return res.status(401).json({ detail: "Incorrect password." });
  }
  const pic = rows[0].profile_pic_url;
  const { rows: followers } = await pool.query(
    "SELECT follower_id FROM follows WHERE following_id=$1",
    [req.user.user_id]
  );
  await pool.query("DELETE FROM users WHERE user_id=$1", [req.user.user_id]);
  invalidateUserFeeds([req.user.user_id, ...followers.map((row) => row.follower_id)]).catch((error) =>
    console.error("[feed] Failed to invalidate feeds affected by account deletion.", error)
  );
  if (pic) {
    destroyCloudinaryImage(pic).catch((error) =>
      console.error("[media] Failed to delete a removed profile image.", error)
    );
  }
  res.json({ deleted: true });
});

router.get("/search", auth, async (req, res) => {
  const q = String(req.query.q || "").trim().replace(/^@/, "");
  if (!q) return res.json([]);
  const me = req.user.user_id;
  const { rows } = await pool.query(
    `SELECT u.user_id AS id, u.username, u.bio, u.profile_pic_url,
       EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=$1 AND f.following_id=u.user_id) AS is_following
     FROM users u
     WHERE u.username ILIKE $2
     ORDER BY (u.user_id = $1) DESC, position(LOWER($3) in LOWER(u.username)) ASC, u.username ASC
     LIMIT 15`,
    [me, `%${q}%`, q]
  );
  res.json(rows);
});

router.get("/suggestions", auth, async (req, res) => {
  const me = req.user.user_id;
  const { rows } = await pool.query(
    `SELECT u.user_id AS id, u.username, u.bio, u.profile_pic_url,
       (SELECT count(*) FROM follows WHERE following_id=u.user_id)::int AS followers,
       (SELECT count(*) FROM posts WHERE user_id=u.user_id)::int AS posts,
       false AS is_following
     FROM users u
     WHERE u.user_id <> $1
       AND NOT EXISTS (
         SELECT 1 FROM follows f WHERE f.follower_id=$1 AND f.following_id=u.user_id
       )
     ORDER BY followers DESC, posts DESC, u.created_at DESC
     LIMIT 8`,
    [me]
  );
  res.json(rows);
});

router.get("/:id/followers", optionalAuth, async (req, res) => {
  const uid = parsePositiveInt(req.params.id);
  if (!uid) return res.status(400).json({ detail: "Invalid user id." });
  const me = req.user?.user_id || 0;
  const { rows } = await pool.query(
    `SELECT u.user_id AS id, u.username, u.bio, u.profile_pic_url,
       EXISTS(SELECT 1 FROM follows my WHERE my.follower_id=$2 AND my.following_id=u.user_id) AS is_following
     FROM follows f
     JOIN users u ON u.user_id = f.follower_id
     WHERE f.following_id = $1
     ORDER BY f.created_at DESC`,
    [uid, me]
  );
  res.json(rows);
});

router.get("/:id/following", optionalAuth, async (req, res) => {
  const uid = parsePositiveInt(req.params.id);
  if (!uid) return res.status(400).json({ detail: "Invalid user id." });
  const me = req.user?.user_id || 0;
  const { rows } = await pool.query(
    `SELECT u.user_id AS id, u.username, u.bio, u.profile_pic_url,
       EXISTS(SELECT 1 FROM follows my WHERE my.follower_id=$2 AND my.following_id=u.user_id) AS is_following
     FROM follows f
     JOIN users u ON u.user_id = f.following_id
     WHERE f.follower_id = $1
     ORDER BY f.created_at DESC`,
    [uid, me]
  );
  res.json(rows);
});

router.get("/:username", optionalAuth, async (req, res) => {
  const me = req.user?.user_id || 0;
  const { rows } = await pool.query(
    `SELECT u.user_id AS id, u.username, u.bio, u.profile_pic_url, u.created_at,
      (SELECT count(*) FROM follows WHERE following_id=u.user_id)::int AS followers,
      (SELECT count(*) FROM follows WHERE follower_id=u.user_id)::int AS following,
      (SELECT count(*) FROM posts WHERE user_id=u.user_id)::int AS posts,
      EXISTS(SELECT 1 FROM follows WHERE follower_id=$2 AND following_id=u.user_id) AS is_following
     FROM users u WHERE LOWER(u.username)=LOWER($1)`,
    [req.params.username, me]
  );
  if (!rows[0]) return res.status(404).json({ detail: "User not found" });

  const profile = rows[0];
  const postRes = await pool.query(
    `SELECT p.*, u.username, u.profile_pic_url,
       (SELECT count(*) FROM comments c WHERE c.post_id=p.post_id)::int AS comments_count,
       EXISTS(SELECT 1 FROM likes l WHERE l.post_id=p.post_id AND l.user_id=$2) AS liked_by_me,
       EXISTS(SELECT 1 FROM bookmarks b WHERE b.post_id=p.post_id AND b.user_id=$2) AS saved_by_me
     FROM posts p
     JOIN users u USING(user_id)
     WHERE p.user_id=$1
     ORDER BY p.created_at DESC`,
    [profile.id, me]
  );

  res.json({
    ...profile,
    is_me: me === profile.id,
    items: postRes.rows,
  });
});

router.post("/:id/follow", auth, async (req, res) => {
  const target = parsePositiveInt(req.params.id);
  if (!target) return res.status(400).json({ detail: "Invalid user id." });
  const me = req.user.user_id;
  if (target === me) {
    return res.status(400).json({ detail: "You cannot follow your own account." });
  }

  const del = await pool.query(
    "DELETE FROM follows WHERE follower_id=$1 AND following_id=$2",
    [me, target]
  );
  if (del.rowCount) {
    invalidateUserFeed(me).catch((error) =>
      console.error("[feed] Failed to invalidate feed after unfollow.", error)
    );
    return res.json({ following: false });
  }

  try {
    await pool.query(
      "INSERT INTO follows(follower_id,following_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
      [me, target]
    );
    invalidateUserFeed(me).catch((error) =>
      console.error("[feed] Failed to invalidate feed after follow.", error)
    );
    createNotification({
      userId: target,
      actor: req.user,
      type: "follow",
      message: "started following you",
    }).catch((error) => console.error("[notifications] Failed to create follow notification.", error));
    res.json({ following: true });
  } catch (e) {
    if (e.code === "23503") return res.status(404).json({ detail: "User not found" });
    throw e;
  }
});

module.exports = router;
