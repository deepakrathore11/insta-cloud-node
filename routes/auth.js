// Authentication, password management, and identity using bcrypt and JWT.
const router = require("express").Router();
const bcrypt = require("bcryptjs");
const { pool } = require("../db");
const { sign, auth } = require("../middleware/auth");

router.post("/register", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = String(req.body?.password || "");

  if (!username || !email || !password) {
    return res.status(400).json({ detail: "Please complete all required fields." });
  }
  if (!/^[a-zA-Z0-9._]{2,30}$/.test(username)) {
    return res.status(400).json({
      detail: "Username must be 2-30 characters using letters, numbers, dots, or underscores.",
    });
  }
  if (password.length < 6) {
    return res.status(400).json({ detail: "Password must be at least 6 characters long." });
  }

  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      "INSERT INTO users(username,email,password_hash) VALUES($1,$2,$3) RETURNING user_id, username",
      [username, email, hash]
    );
    res.status(201).json({ id: rows[0].user_id, username: rows[0].username });
  } catch (e) {
    if (e.code === "23505") {
      return res.status(409).json({ detail: "That username or email address is already in use." });
    }
    throw e;
  }
});

router.post("/login", async (req, res) => {
  const username = String(req.body?.username || "").trim();
  const password = String(req.body?.password || "");
  const { rows } = await pool.query(
    "SELECT user_id, username, profile_pic_url, password_hash FROM users WHERE LOWER(username)=LOWER($1)",
    [username]
  );
  if (!rows[0] || !(await bcrypt.compare(password, rows[0].password_hash))) {
    return res.status(401).json({ detail: "Wrong username or password" });
  }
  res.json({
    access_token: sign(rows[0].user_id),
    token_type: "bearer",
    user: {
      id: rows[0].user_id,
      username: rows[0].username,
      profile_pic_url: rows[0].profile_pic_url || "",
    },
  });
});

router.post("/change-password", auth, async (req, res) => {
  const currentPassword = String(req.body?.current_password || "");
  const newPassword = String(req.body?.new_password || "");
  if (!currentPassword || newPassword.length < 6) {
    return res.status(400).json({
      detail: "Current password is required and new password must be at least 6 characters.",
    });
  }
  const { rows } = await pool.query("SELECT password_hash FROM users WHERE user_id=$1", [
    req.user.user_id,
  ]);
  if (!rows[0] || !(await bcrypt.compare(currentPassword, rows[0].password_hash))) {
    return res.status(401).json({ detail: "Current password is incorrect." });
  }
  const newHash = await bcrypt.hash(newPassword, 10);
  await pool.query("UPDATE users SET password_hash=$2 WHERE user_id=$1", [
    req.user.user_id,
    newHash,
  ]);
  res.json({ updated: true });
});

module.exports = router;
