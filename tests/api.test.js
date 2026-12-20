const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const bcrypt = require("bcryptjs");

const db = require("../db");
db.redis.disconnect();
const {
  sign,
  verifyToken,
  parsePositiveInt,
  parseNonNegativeInt,
  validateCloudinaryMediaUrl,
  validateCloudinaryUrl,
  extractCloudinaryPublicId,
} = require("../middleware/auth");
const { publishUserEvent, subscribeUserEvents } = require("../realtime");

// Ensure tests don't require external DB/Redis by stubbing db.pool cleanly when mocked.
function createMockDb() {
  const users = new Map();
  const posts = new Map();
  const follows = new Set();
  const likes = new Set();
  const bookmarks = new Set();
  const comments = new Map();
  const stories = new Map();
  const storyViews = new Set();
  const notifications = [];
  const messages = [];
  let seq = { user: 1, post: 1, comment: 1, story: 1, notif: 1, msg: 1 };

  const client = {
    async query(sql, params = []) {
      return mockQuery(sql, params);
    },
    release() {},
  };

  async function mockQuery(sql, params = []) {
    const s = sql.replace(/\s+/g, " ").trim();
    if (s === "BEGIN" || s === "COMMIT" || s === "ROLLBACK") return { rows: [], rowCount: 0 };

    if (s.startsWith("INSERT INTO users")) {
      const [username, email, password_hash] = params;
      for (const u of users.values()) {
        if (u.username === username || u.email === email) {
          const e = new Error("duplicate");
          e.code = "23505";
          throw e;
        }
      }
      const user_id = seq.user++;
      const row = { user_id, username, email, password_hash, bio: "", profile_pic_url: "", created_at: new Date().toISOString() };
      users.set(user_id, row);
      return { rows: [{ user_id, username }], rowCount: 1 };
    }

    if (s.includes("WHERE LOWER(username)=LOWER($1)") || s.includes("WHERE LOWER(u.username)=LOWER($1)")) {
      const target = String(params[0] || "").toLowerCase();
      for (const u of users.values()) {
        if (u.username.toLowerCase() === target) {
          if (s.includes("u.user_id AS id")) {
            return {
              rows: [{
                id: u.user_id,
                username: u.username,
                bio: u.bio,
                profile_pic_url: u.profile_pic_url,
                created_at: u.created_at,
                followers: 0,
                following: 0,
                posts: [...posts.values()].filter((p) => p.user_id === u.user_id).length,
                is_following: follows.has(`${params[1]}:${u.user_id}`),
              }],
              rowCount: 1,
            };
          }
          return { rows: [u], rowCount: 1 };
        }
      }
      return { rows: [], rowCount: 0 };
    }

    if (s.startsWith("SELECT user_id, username, profile_pic_url FROM users WHERE user_id=$1")) {
      const u = users.get(params[0]);
      return { rows: u ? [{ user_id: u.user_id, username: u.username, profile_pic_url: u.profile_pic_url }] : [], rowCount: u ? 1 : 0 };
    }

    if (s.startsWith("SELECT u.user_id AS id, u.username, u.email")) {
      const u = users.get(params[0]);
      return {
        rows: u ? [{ id: u.user_id, username: u.username, email: u.email, bio: u.bio, profile_pic_url: u.profile_pic_url, followers: 0, following: 0, posts: 0 }] : [],
        rowCount: u ? 1 : 0,
      };
    }

    if (s.startsWith("SELECT password_hash FROM users WHERE user_id=$1")) {
      const u = users.get(params[0]);
      return { rows: u ? [{ password_hash: u.password_hash }] : [], rowCount: u ? 1 : 0 };
    }

    if (s.startsWith("UPDATE users SET password_hash=$2")) {
      const u = users.get(params[0]);
      if (u) u.password_hash = params[1];
      return { rows: [], rowCount: u ? 1 : 0 };
    }

    if (s.startsWith("UPDATE users SET bio")) {
      const u = users.get(params[0]);
      if (u) {
        if (params[1] !== null) u.bio = params[1];
        if (params[2] !== null) u.profile_pic_url = params[2];
      }
      return { rows: u ? [{ id: u.user_id, username: u.username, bio: u.bio, profile_pic_url: u.profile_pic_url }] : [], rowCount: 1 };
    }

    if (s.startsWith("INSERT INTO posts")) {
      const [user_id, image_url, media_type, caption, hashtags] = params;
      const post_id = seq.post++;
      const row = { post_id, user_id, image_url, media_type, caption, hashtags, likes_count: 0, created_at: new Date().toISOString(), ts: Date.now() / 1000 };
      posts.set(post_id, row);
      return { rows: [row], rowCount: 1 };
    }

    if (s.startsWith("SELECT user_id FROM posts WHERE post_id=$1")) {
      const p = posts.get(params[0]);
      return { rows: p ? [{ user_id: p.user_id }] : [], rowCount: p ? 1 : 0 };
    }

    if (s.startsWith("SELECT user_id, image_url, media_type FROM posts WHERE post_id=$1")) {
      const p = posts.get(params[0]);
      return { rows: p ? [{ user_id: p.user_id, image_url: p.image_url, media_type: p.media_type }] : [], rowCount: p ? 1 : 0 };
    }

    if (s.startsWith("UPDATE posts SET caption=$2")) {
      const p = posts.get(params[0]);
      if (p) {
        p.caption = params[1];
        p.hashtags = params[2];
      }
      return { rows: [], rowCount: p ? 1 : 0 };
    }

    if (s.startsWith("DELETE FROM posts WHERE post_id=$1")) {
      return { rows: [], rowCount: posts.delete(params[0]) ? 1 : 0 };
    }

    if (s.startsWith("DELETE FROM likes WHERE user_id=$1 AND post_id=$2")) {
      const key = `${params[0]}:${params[1]}`;
      return { rows: [], rowCount: likes.delete(key) ? 1 : 0 };
    }

    if (s.startsWith("INSERT INTO likes")) {
      likes.add(`${params[0]}:${params[1]}`);
      return { rows: [], rowCount: 1 };
    }

    if (s.startsWith("UPDATE posts SET likes_count =")) {
      const pid = params[0];
      const count = [...likes].filter((k) => k.endsWith(`:${pid}`)).length;
      const p = posts.get(pid);
      if (p) p.likes_count = count;
      return { rows: [{ likes_count: count }], rowCount: 1 };
    }

    if (s.startsWith("SELECT post_id FROM posts WHERE post_id=$1")) {
      const p = posts.get(params[0]);
      return { rows: p ? [{ post_id: p.post_id }] : [], rowCount: p ? 1 : 0 };
    }

    if (s.startsWith("DELETE FROM bookmarks")) {
      return { rows: [], rowCount: bookmarks.delete(`${params[0]}:${params[1]}`) ? 1 : 0 };
    }

    if (s.startsWith("INSERT INTO bookmarks")) {
      bookmarks.add(`${params[0]}:${params[1]}`);
      return { rows: [], rowCount: 1 };
    }

    if (s.startsWith("INSERT INTO comments")) {
      const comment_id = seq.comment++;
      const row = { comment_id, post_id: params[0], user_id: params[1], comment_text: params[2], created_at: new Date().toISOString() };
      comments.set(comment_id, row);
      return { rows: [{ comment_id, created_at: row.created_at }], rowCount: 1 };
    }

    if (s.startsWith("SELECT user_id FROM users WHERE LOWER(username)")) {
      const list = params[0] || [];
      const matched = [...users.values()].filter((u) => list.includes(u.username.toLowerCase())).map((u) => ({ user_id: u.user_id }));
      return { rows: matched, rowCount: matched.length };
    }

    if (s.startsWith("INSERT INTO notifications")) {
      const notification_id = seq.notif++;
      const row = { notification_id, user_id: params[0], actor_id: params[1], type: params[2], post_id: params[3], message: params[4], is_read: false, created_at: new Date().toISOString() };
      notifications.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (s.includes("FROM notifications n")) {
      const list = notifications
        .filter((n) => n.user_id === params[0])
        .map((n) => {
          const actor = users.get(n.actor_id);
          return { ...n, actor_username: actor?.username || "", actor_profile_pic_url: "" };
        });
      return { rows: list, rowCount: list.length };
    }

    if (s.startsWith("INSERT INTO stories")) {
      const story_id = seq.story++;
      const row = { story_id, user_id: params[0], media_url: params[1], caption: params[2], created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86400000).toISOString() };
      stories.set(story_id, row);
      return { rows: [row], rowCount: 1 };
    }

    if (s.startsWith("SELECT user_id FROM stories WHERE story_id=$1")) {
      const st = stories.get(params[0]);
      return { rows: st ? [{ user_id: st.user_id }] : [], rowCount: st ? 1 : 0 };
    }

    if (s.startsWith("INSERT INTO story_views")) {
      storyViews.add(`${params[0]}:${params[1]}`);
      return { rows: [], rowCount: 1 };
    }

    if (s.includes("FROM story_views sv")) {
      const list = [...storyViews]
        .filter((k) => k.startsWith(`${params[0]}:`))
        .map((k) => {
          const vid = Number(k.split(":")[1]);
          const u = users.get(vid);
          return { id: vid, username: u?.username || "", profile_pic_url: "", viewed_at: new Date().toISOString() };
        });
      return { rows: list, rowCount: list.length };
    }

    if (s.startsWith("SELECT user_id AS id, username, profile_pic_url FROM users WHERE user_id=$1") ||
        s.startsWith("SELECT user_id AS id, username, bio, profile_pic_url FROM users WHERE user_id=$1")) {
      const u = users.get(params[0]);
      return { rows: u ? [{ id: u.user_id, username: u.username, bio: u.bio, profile_pic_url: u.profile_pic_url }] : [], rowCount: u ? 1 : 0 };
    }

    if (s.startsWith("SELECT p.post_id, p.image_url, p.caption, u.username FROM posts p")) {
      const p = posts.get(params[0]);
      if (!p) return { rows: [], rowCount: 0 };
      const u = users.get(p.user_id);
      return { rows: [{ post_id: p.post_id, image_url: p.image_url, caption: p.caption, username: u?.username || "" }], rowCount: 1 };
    }

    if (s.startsWith("INSERT INTO messages")) {
      const message_id = seq.msg++;
      const row = { message_id, sender_id: params[0], recipient_id: params[1], body: params[2], media_url: params[3], shared_post_id: params[4], is_read: false, created_at: new Date().toISOString() };
      messages.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (s.includes("FROM messages m")) {
      const [me, partner] = params;
      const list = messages
        .filter((m) => (m.sender_id === me && m.recipient_id === partner) || (m.sender_id === partner && m.recipient_id === me))
        .reverse()
        .map((m) => {
          const sp = m.shared_post_id ? posts.get(m.shared_post_id) : null;
          const su = sp ? users.get(sp.user_id) : null;
          return {
            ...m,
            shared_post_image_url: sp?.image_url || null,
            shared_post_caption: sp?.caption || null,
            shared_post_username: su?.username || null,
          };
        });
      return { rows: list, rowCount: list.length };
    }

    if (s.startsWith("UPDATE messages SET is_read=true") || s.startsWith("UPDATE messages SET is_read = true")) {
      let updated = 0;
      for (const m of messages) {
        if (m.sender_id === params[0] && m.recipient_id === params[1] && !m.is_read) {
          m.is_read = true;
          updated++;
        }
      }
      return { rows: [], rowCount: updated };
    }

    if (s.startsWith("SELECT count(*)::int AS unread FROM messages")) {
      const unread = messages.filter((m) => m.recipient_id === params[0] && !m.is_read).length;
      return { rows: [{ unread }], rowCount: 1 };
    }

    if (s.startsWith("SELECT p.*, u.username, u.profile_pic_url") && (s.includes("WHERE p.post_id = $2") || s.includes("WHERE p.post_id=$2"))) {
      const p = posts.get(params[1]);
      if (!p) return { rows: [], rowCount: 0 };
      const u = users.get(p.user_id);
      return { rows: [{ ...p, username: u?.username || "", profile_pic_url: u?.profile_pic_url || "", comments_count: 0, liked_by_me: false, saved_by_me: false }], rowCount: 1 };
    }

    if (s.startsWith("SELECT p.*, u.username, u.profile_pic_url") && s.includes("WHERE p.user_id=$1")) {
      const [uid, me] = params;
      const list = [...posts.values()].filter((p) => p.user_id === uid).sort((a, b) => b.post_id - a.post_id).map((p) => {
        const u = users.get(p.user_id);
        return {
          ...p,
          username: u?.username || "",
          profile_pic_url: u?.profile_pic_url || "",
          comments_count: 0,
          liked_by_me: likes.has(`${me}:${p.post_id}`),
          saved_by_me: bookmarks.has(`${me}:${p.post_id}`),
        };
      });
      return { rows: list, rowCount: list.length };
    }

    if (s.startsWith("SELECT p.*, u.username, u.profile_pic_url")) {
      const me = params[0];
      const all = [...posts.values()].sort((a, b) => b.post_id - a.post_id).map((p) => {
        const u = users.get(p.user_id);
        return {
          ...p,
          username: u?.username || "",
          profile_pic_url: u?.profile_pic_url || "",
          comments_count: 0,
          liked_by_me: likes.has(`${me}:${p.post_id}`),
          saved_by_me: bookmarks.has(`${me}:${p.post_id}`),
        };
      });
      return { rows: all, rowCount: all.length };
    }

    if (s.startsWith("DELETE FROM follows")) {
      return { rows: [], rowCount: follows.delete(`${params[0]}:${params[1]}`) ? 1 : 0 };
    }

    if (s.startsWith("DELETE FROM messages")) {
      const index = messages.findIndex((m) => m.message_id === params[0] && m.sender_id === params[1]);
      if (index < 0) return { rows: [], rowCount: 0 };
      const [deleted] = messages.splice(index, 1);
      return { rows: [deleted], rowCount: 1 };
    }

    if (s.startsWith("INSERT INTO follows")) {
      follows.add(`${params[0]}:${params[1]}`);
      return { rows: [], rowCount: 1 };
    }

    return { rows: [], rowCount: 0 };
  }

  db.pool.query = mockQuery;
  db.pool.connect = async () => client;
}

test("auth helpers, Cloudinary validation, and public ID extraction", () => {
  assert.equal(parsePositiveInt("15"), 15);
  assert.equal(parsePositiveInt("0"), null);
  assert.equal(parsePositiveInt("-3"), null);
  assert.equal(parsePositiveInt("12px"), null);
  assert.equal(parsePositiveInt(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(parseNonNegativeInt("0"), 0);
  assert.equal(parseNonNegativeInt("12px"), null);
  assert.equal(parseNonNegativeInt(Number.MAX_SAFE_INTEGER + 1), null);

  const token = sign(42);
  assert.equal(verifyToken(token), 42);
  assert.equal(verifyToken("invalid.jwt.token"), null);

  const cloudName = db.cloudinary.config().cloud_name || "demo";
  const sampleUrl = `https://res.cloudinary.com/${cloudName}/image/upload/v1700000/instacloud/pic.jpg`;
  const transformed = validateCloudinaryUrl(sampleUrl);
  assert.ok(transformed && transformed.includes("/image/upload/w_800,h_800,c_limit,q_auto,f_auto/"));
  assert.equal(extractCloudinaryPublicId(transformed), "instacloud/pic");
  assert.equal(validateCloudinaryUrl("https://evil.example.com/a.jpg"), null);
  assert.equal(validateCloudinaryUrl(`https://res.cloudinary.com/${cloudName}/raw/upload/v1/a.txt`), null);
  const videoUrl = `https://res.cloudinary.com/${cloudName}/video/upload/v1700000/instacloud/clip.mp4`;
  const transformedVideo = validateCloudinaryMediaUrl(videoUrl, "video", "c_limit,w_1080,q_auto:good,f_mp4");
  assert.ok(transformedVideo && transformedVideo.includes("/video/upload/c_limit,w_1080,q_auto:good,f_mp4/"));
  assert.equal(extractCloudinaryPublicId(transformedVideo), "instacloud/clip");
  assert.equal(validateCloudinaryMediaUrl(sampleUrl, "video"), null);
});

test("realtime pubsub fallback delivers events to subscribers", async () => {
  const received = [];
  const unsub = subscribeUserEvents(777, (raw) => received.push(JSON.parse(raw)));
  await publishUserEvent(777, { type: "chat:message", body: "hello" });
  unsub();
  assert.equal(received.length, 1);
  assert.equal(received[0].type, "chat:message");
});

test("end-to-end API flows: auth, posts, likes, mentions, stories, profiles, and rich chat", async () => {
  createMockDb();
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", require("../routes/auth"));
  app.use("/api/v1/users", require("../routes/users"));
  app.use("/api/v1", require("../routes/posts"));
  app.use("/api/v1", require("../routes/interactions").router);
  app.use("/api/v1", require("../routes/stories"));
  app.use("/api/v1", require("../routes/messages"));

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const apiReq = async (path, { method = "GET", token = "", body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };

  try {
    // 1. Register & login Alice and Bob
    assert.equal((await apiReq("/auth/register", { method: "POST", body: { username: "alice", email: "a@example.com", password: "secret1" } })).status, 201);
    assert.equal((await apiReq("/auth/register", { method: "POST", body: { username: "bob", email: "b@example.com", password: "secret2" } })).status, 201);

    const loginA = await apiReq("/auth/login", { method: "POST", body: { username: "alice", password: "secret1" } });
    const loginB = await apiReq("/auth/login", { method: "POST", body: { username: "bob", password: "secret2" } });
    assert.equal(loginA.status, 200);
    assert.equal(loginB.status, 200);
    const tokenA = loginA.data.access_token;
    const tokenB = loginB.data.access_token;

    assert.equal((await apiReq("/feed?limit=15posts", { token: tokenA })).status, 400);
    assert.equal((await apiReq("/feed?offset=9007199254740992", { token: tokenA })).status, 400);
    assert.equal((await apiReq(`/messages/with/${loginB.data.user.id}?limit=40messages`, { token: tokenA })).status, 400);
    assert.equal((await apiReq(`/messages/with/${loginB.data.user.id}?before=invalid`, { token: tokenA })).status, 400);

    // 2. Change password validation
    assert.equal((await apiReq("/auth/change-password", { method: "POST", token: tokenA, body: { current_password: "wrong", new_password: "newpass1" } })).status, 401);
    assert.equal((await apiReq("/auth/change-password", { method: "POST", token: tokenA, body: { current_password: "secret1", new_password: "newpass1" } })).status, 200);

    // 3. Create post with #hashtag and @bob mention, then edit caption
    const cloudName = db.cloudinary.config().cloud_name || "demo";
    const imgUrl = `https://res.cloudinary.com/${cloudName}/image/upload/v1/instacloud/test.jpg`;
    const created = await apiReq("/posts", { method: "POST", token: tokenA, body: { image_url: imgUrl, caption: "Hello @bob #sunset" } });
    assert.equal(created.status, 201);
    assert.deepEqual(created.data.hashtags, ["sunset"]);
    assert.equal(created.data.media_type, "image");
    assert.equal((await apiReq("/posts", {
      method: "POST",
      token: tokenA,
      body: { media_url: imgUrl, media_type: "video" },
    })).status, 400);

    const videoUrl = `https://res.cloudinary.com/${cloudName}/video/upload/v1/instacloud/clip.mp4`;
    assert.equal((await apiReq("/posts", {
      method: "POST",
      token: tokenA,
      body: { media_url: videoUrl, media_type: "clip" },
    })).status, 400);
    const videoPost = await apiReq("/posts", {
      method: "POST",
      token: tokenA,
      body: { media_url: videoUrl, media_type: "video", caption: "A video post" },
    });
    assert.equal(videoPost.status, 201);
    assert.equal(videoPost.data.media_type, "video");
    assert.ok(videoPost.data.media_url.includes("/video/upload/c_limit,w_1080,q_auto:good,f_mp4/"));

    const edited = await apiReq(`/posts/${created.data.post_id}`, { method: "PATCH", token: tokenA, body: { caption: "Updated @bob #night" } });
    assert.equal(edited.status, 200);
    assert.deepEqual(edited.data.hashtags, ["night"]);

    // 4. Transactional like toggle & feed state
    const liked = await apiReq(`/posts/${created.data.post_id}/like`, { method: "POST", token: tokenB });
    assert.equal(liked.status, 200);
    assert.equal(liked.data.liked, true);
    assert.equal(liked.data.likes_count, 1);

    const feedB = await apiReq("/feed", { token: tokenB });
    assert.equal(feedB.status, 200);
    assert.equal(feedB.data.posts.find((post) => post.post_id === created.data.post_id).liked_by_me, true);
    assert.equal(feedB.data.posts.find((post) => post.post_id === videoPost.data.post_id).media_type, "video");

    // 5. Bob received mention notification and Alice received like notification
    const notifsB = await apiReq("/notifications", { token: tokenB });
    assert.equal(notifsB.status, 200);
    assert.ok(notifsB.data.notifications.some((n) => n.type === "mention"));

    const notifsA = await apiReq("/notifications", { token: tokenA });
    assert.equal(notifsA.status, 200);
    assert.ok(notifsA.data.notifications.some((n) => n.type === "like"));

    // 5b. Bookmark toggle & saved posts
    const savedToggle = await apiReq(`/posts/${created.data.post_id}/save`, { method: "POST", token: tokenB });
    assert.equal(savedToggle.status, 200);
    assert.equal(savedToggle.data.saved, true);

    // 6. Stories + story view tracking
    const story = await apiReq("/stories", { method: "POST", token: tokenA, body: { media_url: imgUrl, caption: "Morning!" } });
    assert.equal(story.status, 201);
    assert.equal((await apiReq(`/stories/${story.data.story_id}/view`, { method: "POST", token: tokenB })).status, 200);
    const views = await apiReq(`/stories/${story.data.story_id}/views`, { token: tokenA });
    assert.equal(views.status, 200);
    assert.equal(views.data.length, 1);
    assert.equal(views.data[0].username, "bob");

    // 7. Rich direct messaging (text + shared post) & read receipts
    const msg1 = await apiReq(`/messages/with/${loginB.data.user.id}`, {
      method: "POST",
      token: tokenA,
      body: { body: "Check this out", shared_post_id: created.data.post_id },
    });
    assert.equal(msg1.status, 201);
    assert.equal(msg1.data.shared_post.post_id, created.data.post_id);

    const unreadBefore = await apiReq("/messages/unread-count", { token: tokenB });
    assert.equal(unreadBefore.data.unread_count, 1);

    const thread = await apiReq(`/messages/with/${loginA.data.user.id}`, { token: tokenB });
    assert.equal(thread.status, 200);
    assert.equal(thread.data.messages.length, 1);
    assert.equal(thread.data.messages[0].shared_post.post_id, created.data.post_id);

    const unreadAfter = await apiReq("/messages/unread-count", { token: tokenB });
    assert.equal(unreadAfter.data.unread_count, 0);

    const unsend = await apiReq(`/messages/${msg1.data.message_id}`, {
      method: "DELETE",
      token: tokenA,
    });
    assert.equal(unsend.status, 200);
    assert.equal(unsend.data.ok, true);

    const unsentThread = await apiReq(`/messages/with/${loginA.data.user.id}`, { token: tokenB });
    assert.equal(unsentThread.status, 200);
    assert.equal(unsentThread.data.messages.length, 0);

    // 8. Profile & invalid ID validation
    const prof = await apiReq("/users/alice", { token: tokenB });
    assert.equal(prof.status, 200);
    assert.equal(prof.data.items.length, 2);
    assert.equal((await apiReq("/posts/notanid/like", { method: "POST", token: tokenA })).status, 400);
    assert.equal((await apiReq("/messages/with/notanid", { token: tokenA })).status, 400);
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.redis.disconnect();
    await db.pool.end().catch(() => {});
  }
});
