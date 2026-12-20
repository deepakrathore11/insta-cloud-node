const API = "/api/v1";

export async function api(path, options = {}) {
  const token = localStorage.getItem("instacloud_token") || "";
  const response = await fetch(API + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Something went wrong");
  return data;
}

export async function uploadMedia(file, resourceType = "image") {
  const signature = await api("/posts/upload-signature");
  const form = new FormData();
  form.append("file", file);
  ["api_key", "timestamp", "signature", "folder"].forEach((key) => form.append(key, signature[key]));
  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${signature.cloud_name}/${resourceType}/upload`,
    { method: "POST", body: form }
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || "Upload failed");
  return result.secure_url;
}
