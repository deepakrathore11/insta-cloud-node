// Data services: PostgreSQL, Redis, and Cloudinary.
require("dotenv").config();
const { Pool } = require("pg");
const Redis = require("ioredis");
const cloudinary = require("cloudinary").v2;

const url = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/instadb";
let dbHostname;
try {
  dbHostname = new URL(url).hostname;
} catch {
  throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
}
const isLocalDb = ["localhost", "127.0.0.1", "[::1]"].includes(dbHostname);
const sslSetting = process.env.DB_SSL_REJECT_UNAUTHORIZED;
if (sslSetting !== undefined && !["true", "false"].includes(sslSetting.toLowerCase())) {
  throw new Error("DB_SSL_REJECT_UNAUTHORIZED must be 'true' or 'false'.");
}
const pool = new Pool({
  connectionString: url,
  max: 10,
  ssl: isLocalDb
    ? false
    : { rejectUnauthorized: sslSetting === undefined || sslSetting.toLowerCase() === "true" },
});

const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", { maxRetriesPerRequest: 2 });
let lastRedisWarning = 0;
redis.on("error", (error) => {
  if (Date.now() - lastRedisWarning >= 60000) {
    lastRedisWarning = Date.now();
    console.error("[redis] Connection error; using the in-process fallback where available.", error.message);
  }
});

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  user_id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  email VARCHAR(120) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  bio TEXT DEFAULT '',
  profile_pic_url TEXT DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS posts(
  post_id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  image_url TEXT NOT NULL,
  media_type VARCHAR(10) NOT NULL DEFAULT 'image',
  caption TEXT DEFAULT '',
  hashtags TEXT[] DEFAULT '{}',
  likes_count INT NOT NULL DEFAULT 0 CHECK (likes_count >= 0),
  created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS follows(
  follower_id INT REFERENCES users ON DELETE CASCADE,
  following_id INT REFERENCES users ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY(follower_id, following_id),
  CONSTRAINT prevent_self_follow CHECK (follower_id <> following_id));
CREATE TABLE IF NOT EXISTS likes(
  user_id INT REFERENCES users ON DELETE CASCADE,
  post_id INT REFERENCES posts ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY(user_id, post_id));
CREATE TABLE IF NOT EXISTS comments(
  comment_id SERIAL PRIMARY KEY,
  post_id INT NOT NULL REFERENCES posts ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  comment_text VARCHAR(500) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS bookmarks(
  user_id INT REFERENCES users ON DELETE CASCADE,
  post_id INT REFERENCES posts ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY(user_id, post_id));
CREATE TABLE IF NOT EXISTS stories(
  story_id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  media_url TEXT NOT NULL,
  caption VARCHAR(200) DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'));
CREATE TABLE IF NOT EXISTS notifications(
  notification_id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  actor_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  type VARCHAR(30) NOT NULL,
  post_id INT REFERENCES posts ON DELETE CASCADE,
  message TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS messages(
  message_id SERIAL PRIMARY KEY,
  sender_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  recipient_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  body VARCHAR(2000) NOT NULL DEFAULT '',
  media_url TEXT DEFAULT '',
  shared_post_id INT REFERENCES posts ON DELETE SET NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT prevent_self_message CHECK (sender_id <> recipient_id));

DO $$
BEGIN
  -- Migrate legacy column names if tables already existed before this schema
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stories' AND column_name='id')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stories' AND column_name='story_id') THEN
    ALTER TABLE stories RENAME COLUMN id TO story_id;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stories' AND column_name='image_url')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stories' AND column_name='media_url') THEN
    ALTER TABLE stories RENAME COLUMN image_url TO media_url;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stories' AND column_name='url')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='stories' AND column_name='media_url') THEN
    ALTER TABLE stories RENAME COLUMN url TO media_url;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notifications' AND column_name='id')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notifications' AND column_name='notification_id') THEN
    ALTER TABLE notifications RENAME COLUMN id TO notification_id;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notifications' AND column_name='text')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='notifications' AND column_name='message') THEN
    ALTER TABLE notifications RENAME COLUMN text TO message;
  END IF;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='id')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='message_id') THEN
    ALTER TABLE messages RENAME COLUMN id TO message_id;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='content')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='body') THEN
    ALTER TABLE messages RENAME COLUMN content TO body;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='text')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='body') THEN
    ALTER TABLE messages RENAME COLUMN text TO body;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='receiver_id')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='messages' AND column_name='recipient_id') THEN
    ALTER TABLE messages RENAME COLUMN receiver_id TO recipient_id;
  END IF;
END $$;

ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS profile_pic_url TEXT DEFAULT '';
ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();

ALTER TABLE posts ADD COLUMN IF NOT EXISTS caption TEXT DEFAULT '';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS media_type VARCHAR(10) NOT NULL DEFAULT 'image';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS hashtags TEXT[] DEFAULT '{}';
ALTER TABLE posts ADD COLUMN IF NOT EXISTS likes_count INT NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();

ALTER TABLE stories ADD COLUMN IF NOT EXISTS media_url TEXT NOT NULL DEFAULT '';
ALTER TABLE stories ADD COLUMN IF NOT EXISTS caption VARCHAR(200) DEFAULT '';
ALTER TABLE stories ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();
ALTER TABLE stories ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours');

ALTER TABLE notifications ADD COLUMN IF NOT EXISTS actor_id INT REFERENCES users ON DELETE CASCADE;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS type VARCHAR(30) NOT NULL DEFAULT 'info';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS post_id INT REFERENCES posts ON DELETE CASCADE;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS message TEXT NOT NULL DEFAULT '';
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();

ALTER TABLE messages ADD COLUMN IF NOT EXISTS body VARCHAR(2000) NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS media_url TEXT DEFAULT '';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS shared_post_id INT REFERENCES posts ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT now();

CREATE TABLE IF NOT EXISTS story_views(
  story_id INT NOT NULL REFERENCES stories ON DELETE CASCADE,
  viewer_id INT NOT NULL REFERENCES users ON DELETE CASCADE,
  viewed_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY(story_id, viewer_id));

CREATE INDEX IF NOT EXISTS idx_posts_user_created ON posts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_hashtags_gin ON posts USING GIN (hashtags);
CREATE INDEX IF NOT EXISTS idx_follows_following_id ON follows(following_id);
CREATE INDEX IF NOT EXISTS idx_comments_post_created ON comments(post_id, created_at);
CREATE INDEX IF NOT EXISTS idx_bookmarks_user_created ON bookmarks(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at DESC, user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_pair_created ON messages(LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id), created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_recipient_unread ON messages(recipient_id, is_read) WHERE is_read = false;
`;

const initDb = () => pool.query(SCHEMA);

module.exports = { pool, redis, cloudinary, initDb };
