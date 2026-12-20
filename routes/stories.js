// Ephemeral 24-hour photo stories with view tracking.
const router = require("express").Router();
const { pool } = require("../db");
const {
  auth,
  parsePositiveInt,
  validateCloudinaryUrl,
  destroyCloudinaryImage,
} = require("../middleware/auth");

router.get("/stories", auth, async (req, res) => {
  const me = req.user.user_id;
  const { rows } = await pool.query(
    `SELECT s.story_id, s.user_id, s.media_url, s.caption, s.created_at, s.expires_at,
            u.username, u.profile_pic_url,
            (s.user_id = $1) AS is_me,
            EXISTS(SELECT 1 FROM follows f WHERE f.follower_id=$1 AND f.following_id=s.user_id) AS is_following,
            EXISTS(SELECT 1 FROM story_views sv WHERE sv.story_id=s.story_id AND sv.viewer_id=$1) AS viewed_by_me,
            CASE WHEN s.user_id = $1
              THEN (SELECT count(*)::int FROM story_views sv WHERE sv.story_id=s.story_id)
              ELSE 0
            END AS views_count
     FROM stories s
     JOIN users u USING(user_id)
     WHERE s.expires_at > now() AND s.media_url <> ''
     ORDER BY is_me DESC, is_following DESC, s.created_at ASC`,
    [me]
  );

  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.user_id)) {
      grouped.set(row.user_id, {
        user_id: row.user_id,
        username: row.username,
        profile_pic_url: row.profile_pic_url || "",
        is_me: row.is_me,
        has_unviewed: false,
        stories: [],
      });
    }
    const g = grouped.get(row.user_id);
    if (!row.viewed_by_me && !row.is_me) g.has_unviewed = true;
    g.stories.push({
      story_id: row.story_id,
      media_url: row.media_url,
      caption: row.caption,
      viewed_by_me: Boolean(row.viewed_by_me),
      views_count: Number(row.views_count || 0),
      created_at: row.created_at,
      expires_at: row.expires_at,
    });
  }

  res.json([...grouped.values()]);
});

router.post("/stories", auth, async (req, res) => {
  const url = validateCloudinaryUrl(req.body?.media_url, "w_900,h_1600,c_limit,q_auto,f_auto");
  if (!url) {
    return res.status(400).json({ detail: "media_url must be a valid Cloudinary upload URL." });
  }
  const caption = String(req.body?.caption || "").trim().slice(0, 200);
  const { rows } = await pool.query(
    `INSERT INTO stories(user_id, media_url, caption)
     VALUES($1, $2, $3)
     RETURNING story_id, user_id, media_url, caption, created_at, expires_at`,
    [req.user.user_id, url, caption]
  );
  res.status(201).json(rows[0]);
});

router.post("/stories/:id/view", auth, async (req, res) => {
  const sid = parsePositiveInt(req.params.id);
  if (!sid) return res.status(400).json({ detail: "Invalid story id." });
  const { rows } = await pool.query("SELECT user_id FROM stories WHERE story_id=$1", [sid]);
  if (!rows[0]) return res.status(404).json({ detail: "Story not found" });
  if (rows[0].user_id !== req.user.user_id) {
    await pool.query(
      "INSERT INTO story_views(story_id, viewer_id) VALUES($1, $2) ON CONFLICT DO NOTHING",
      [sid, req.user.user_id]
    );
  }
  res.json({ viewed: true });
});

router.get("/stories/:id/views", auth, async (req, res) => {
  const sid = parsePositiveInt(req.params.id);
  if (!sid) return res.status(400).json({ detail: "Invalid story id." });
  const { rows: storyRows } = await pool.query("SELECT user_id FROM stories WHERE story_id=$1", [sid]);
  if (!storyRows[0]) return res.status(404).json({ detail: "Story not found" });
  if (storyRows[0].user_id !== req.user.user_id) {
    return res.status(403).json({ detail: "You can only see views on your own stories." });
  }
  const { rows } = await pool.query(
    `SELECT u.user_id AS id, u.username, u.profile_pic_url, sv.viewed_at
     FROM story_views sv
     JOIN users u ON u.user_id = sv.viewer_id
     WHERE sv.story_id = $1
     ORDER BY sv.viewed_at DESC`,
    [sid]
  );
  res.json(rows);
});

router.delete("/stories/:id", auth, async (req, res) => {
  const sid = parsePositiveInt(req.params.id);
  if (!sid) return res.status(400).json({ detail: "Invalid story id." });
  const { rows } = await pool.query("SELECT user_id, media_url FROM stories WHERE story_id=$1", [sid]);
  if (!rows[0]) return res.status(404).json({ detail: "Story not found" });
  if (rows[0].user_id !== req.user.user_id) {
    return res.status(403).json({ detail: "You can only delete your own stories." });
  }
  await pool.query("DELETE FROM stories WHERE story_id=$1", [sid]);
  destroyCloudinaryImage(rows[0].media_url).catch((error) =>
    console.error("[media] Failed to delete removed story media.", error)
  );
  res.json({ deleted: true, story_id: sid });
});

module.exports = router;
