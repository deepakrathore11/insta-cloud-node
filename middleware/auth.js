const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { pool, cloudinary } = require("../db");

let SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET === "change-me") {
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET must be set to a strong secret in production.");
  }
  SECRET = crypto.randomBytes(32).toString("hex");
  console.warn("[auth] JWT_SECRET not set; generated an ephemeral secret for this process.");
}

const sign = (id) =>
  jwt.sign({ sub: String(id) }, SECRET, { expiresIn: `${process.env.TOKEN_MIN || 1440}m` });

function parseNonNegativeInt(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;
  const num = Number(value.trim());
  return Number.isSafeInteger(num) ? num : null;
}

function parsePositiveInt(value) {
  const num = parseNonNegativeInt(value);
  return num !== null && num > 0 ? num : null;
}

function verifyToken(token) {
  if (!token || typeof token !== "string") return null;
  try {
    const payload = jwt.verify(token, SECRET);
    return parsePositiveInt(payload.sub);
  } catch {
    return null;
  }
}

function extractBearer(req) {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") return "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

async function auth(req, res, next) {
  const uid = verifyToken(extractBearer(req));
  if (!uid) return res.status(401).json({ detail: "Invalid or expired token" });
  const { rows } = await pool.query(
    "SELECT user_id, username, profile_pic_url FROM users WHERE user_id=$1",
    [uid]
  );
  if (!rows[0]) return res.status(401).json({ detail: "User not found" });
  req.user = rows[0];
  next();
}

async function optionalAuth(req, _res, next) {
  const uid = verifyToken(extractBearer(req));
  if (uid) {
    const { rows } = await pool.query(
      "SELECT user_id, username, profile_pic_url FROM users WHERE user_id=$1",
      [uid]
    );
    if (rows[0]) req.user = rows[0];
  }
  next();
}

function validateCloudinaryMediaUrl(
  rawUrl,
  resourceType,
  transform = "w_800,h_800,c_limit,q_auto,f_auto"
) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  if (resourceType !== "image" && resourceType !== "video") return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "res.cloudinary.com") return null;
  const cloudName = cloudinary.config().cloud_name;
  const segments = parsed.pathname.split("/").filter(Boolean);
  // Expected: /<cloud_name>/<resource_type>/upload/...
  if (segments.length < 4) return null;
  if (cloudName && cloudName !== "your-cloud-name" && segments[0] !== cloudName) return null;
  if (segments[1] !== resourceType || segments[2] !== "upload") return null;
  const normalized = parsed.origin + parsed.pathname;
  return transform
    ? normalized.replace(`/${resourceType}/upload/`, `/${resourceType}/upload/${transform}/`)
    : normalized;
}

function validateCloudinaryUrl(rawUrl, transform = "w_800,h_800,c_limit,q_auto,f_auto") {
  return validateCloudinaryMediaUrl(rawUrl, "image", transform);
}

function extractCloudinaryPublicId(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.hostname !== "res.cloudinary.com") return null;
    const marker = /\/(image|video)\/upload\//;
    const match = marker.exec(parsed.pathname);
    if (!match) return null;
    const after = parsed.pathname.slice(match.index + match[0].length).split("/").filter(Boolean);
    // Drop optional transform segment (contains comma or known prefix like w_,c_,q_,f_) and version segment (v123456)
    let start = 0;
    while (start < after.length) {
      const seg = after[start];
      if (/^v\d+$/.test(seg) || seg.includes(",") || /^(w|h|c|q|f|g|e|t)_/.test(seg)) {
        start++;
      } else {
        break;
      }
    }
    if (start >= after.length) return null;
    const joined = after.slice(start).join("/");
    return joined.replace(/\.[^/.]+$/, "");
  } catch {
    return null;
  }
}

async function destroyCloudinaryImage(rawUrl) {
  return destroyCloudinaryMedia(rawUrl, "image");
}

async function destroyCloudinaryMedia(rawUrl, resourceType) {
  const cfg = cloudinary.config();
  if (!cfg.cloud_name || !cfg.api_key || !cfg.api_secret) return;
  const publicId = extractCloudinaryPublicId(rawUrl);
  if (!publicId) return;
  try {
    await cloudinary.uploader.destroy(publicId, { resource_type: resourceType });
  } catch {}
}

module.exports = {
  sign,
  verifyToken,
  auth,
  optionalAuth,
  parsePositiveInt,
  parseNonNegativeInt,
  validateCloudinaryMediaUrl,
  validateCloudinaryUrl,
  extractCloudinaryPublicId,
  destroyCloudinaryImage,
  destroyCloudinaryMedia,
};
