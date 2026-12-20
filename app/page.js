"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, uploadMedia } from "./lib/api";
import ProfileSettingsModal from "./components/ProfileSettingsModal";
import PostEditModal from "./components/PostEditModal";
import StoryViewer from "./components/StoryViewer";

function Avatar({ user, size = "small" }) {
  const name = user?.username || "Y";
  return (
    <span className={`avatar ${size}`}>
      {user?.profile_pic_url ? (
        <img src={user.profile_pic_url} alt={`${name} avatar`} />
      ) : (
        name.charAt(0).toUpperCase()
      )}
    </span>
  );
}

function VideoThumbnail({ src }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) video.play().catch(() => {});
      else video.pause();
    }, { threshold: 0.35 });
    observer.observe(video);
    return () => {
      observer.disconnect();
      video.pause();
    };
  }, [src]);

  return <video ref={videoRef} src={src} muted loop playsInline preload="metadata" />;
}

function Icon({ name, size = 23 }) {
  const paths = {
    home: <><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z" /></>,
    explore: <><circle cx="12" cy="12" r="9" /><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8" /></>,
    chat: <><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8Z" /></>,
    create: <><rect x="3" y="3" width="18" height="18" rx="5" /><path d="M12 8v8M8 12h8" /></>,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" /></>,
    share: <><path d="M12 16V3m0 0L7 8m5-5 5 5" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></>,
    volume: <><path d="M11 5 6 9H3v6h3l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></>,
    muted: <><path d="M11 5 6 9H3v6h3l5 4z" /><path d="m16 9 5 6m0-6-5 6" /></>,
    sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" /></>,
    moon: <><path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" /></>,
  };
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">{paths[name]}</svg>;
}

function AuthView({ onAuth, theme, onToggleTheme }) {
  const [register, setRegister] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username") || "").trim();
    const password = String(form.get("password") || "");
    const email = String(form.get("email") || "").trim();
    try {
      if (register) await api("/auth/register", { method: "POST", body: JSON.stringify({ username, email, password }) });
      const result = await api("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
      localStorage.setItem("instacloud_token", result.access_token);
      onAuth(result.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-shell">
      <button className="theme-toggle auth-theme-toggle" type="button" onClick={onToggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}>
        <Icon name={theme === "dark" ? "sun" : "moon"} size={19} />
        <span>{theme === "dark" ? "Light" : "Dark"} mode</span>
      </button>
      <section className="auth-card">
        <span className="brand">InstaCloud</span>
        <h1>{register ? "Create your account" : "Share your world"}</h1>
        <p className="auth-subtitle">{register ? "Join the community and start sharing moments." : "Sign in to see photos, stories, profiles, and messages."}</p>
        <form onSubmit={submit}>
          <input className="field" name="username" placeholder="Username" minLength={2} maxLength={30} required />
          {register && <input className="field" name="email" type="email" placeholder="Email address" required />}
          <input className="field" name="password" type="password" placeholder="Password" minLength={6} required />
          {error && <div className="form-error">{error}</div>}
          <button className="primary-btn" disabled={busy}>{busy ? "Please wait..." : register ? "Sign up" : "Log in"}</button>
        </form>
        <div className="auth-switch">
          <span>{register ? "Already have an account?" : "Don't have an account?"}</span>
          <button onClick={() => { setRegister(!register); setError(""); }}>{register ? "Log in" : "Sign up"}</button>
        </div>
      </section>
    </main>
  );
}

function PostCard({ post, currentUserId, onLike, onSave, onShare, onShareToChat, onOpenProfile, onError, onEditPost, onDeletePost }) {
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState([]);
  const [text, setText] = useState("");
  const [heartPop, setHeartPop] = useState(false);
  const [muted, setMuted] = useState(true);
  const [managementOpen, setManagementOpen] = useState(false);
  const mediaRef = useRef(null);
  const mediaUrl = post.media_url || post.image_url;
  const isVideo = post.media_type === "video";

  useEffect(() => {
    const video = mediaRef.current;
    if (!video || !isVideo) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
        video.play().catch(() => {});
      } else {
        video.pause();
      }
    }, { threshold: [0, 0.6, 1] });
    observer.observe(video);
    return () => {
      observer.disconnect();
      video.pause();
    };
  }, [isVideo, mediaUrl]);

  useEffect(() => {
    if (mediaRef.current && isVideo) mediaRef.current.muted = muted;
  }, [isVideo, muted]);

  async function toggleComments() {
    if (!commentsOpen) {
      try {
        const rows = await api(`/posts/${post.post_id}/comments`);
        setComments(rows);
      } catch (error) {
        onError(error.message);
        return;
      }
    }
    setCommentsOpen(!commentsOpen);
  }

  async function submitComment(event) {
    event.preventDefault();
    if (!text.trim()) return;
    try {
      const comment = await api(`/posts/${post.post_id}/comments`, { method: "POST", body: JSON.stringify({ text }) });
      setComments((old) => [...old, comment]);
      setText("");
    } catch (error) {
      onError(error.message);
    }
  }

  async function deleteComment(commentId) {
    try {
      await api(`/comments/${commentId}`, { method: "DELETE" });
      setComments((current) => current.filter((comment) => comment.comment_id !== commentId));
    } catch (error) {
      onError(error.message);
    }
  }

  async function doubleLike() {
    if (!post.liked_by_me) await onLike(post.post_id);
    setHeartPop(true);
    setTimeout(() => setHeartPop(false), 550);
  }

  return (
    <article className={`post-card ${isVideo ? "video-post-card" : ""}`}>
      <header className="post-header">
        <button className="avatar-btn" onClick={() => onOpenProfile(post.username)} aria-label={`Open ${post.username}'s profile`}><Avatar user={post} /></button>
        <div className="user-meta">
          <button className="username-link" onClick={() => onOpenProfile(post.username)}>{post.username}</button>
          <div className="post-time">{isVideo ? "Video" : "Photo"} · {new Date(post.created_at).toLocaleDateString()}</div>
        </div>
        {Number(post.user_id) === Number(currentUserId) && <div className="post-management">
          <button className="post-menu-trigger" type="button" aria-label="Post options" onClick={() => setManagementOpen((open) => !open)}>•••</button>
          {managementOpen && <div className="post-management-menu">
            <button type="button" onClick={() => { setManagementOpen(false); onEditPost(post); }}>Edit caption</button>
            <button type="button" onClick={() => { setManagementOpen(false); onDeletePost(post); }}>Delete post</button>
          </div>}
        </div>}
      </header>
      <div className={`post-image-wrap ${isVideo ? "video-media-wrap" : ""}`} onDoubleClick={doubleLike}>
        {isVideo ? (
          <>
            <video
              ref={mediaRef}
              className="post-image post-video"
              src={mediaUrl}
              aria-label={post.caption || "Video post"}
              muted={muted}
              loop
              playsInline
              controls
              preload="metadata"
            />
            <button
              className="video-mute-btn"
              type="button"
              aria-label={muted ? "Unmute video" : "Mute video"}
              title={muted ? "Unmute" : "Mute"}
              onClick={(event) => {
                event.stopPropagation();
                setMuted((value) => !value);
              }}
            >
              <Icon name={muted ? "muted" : "volume"} size={19} />
            </button>
          </>
        ) : (
          <img className="post-image" src={mediaUrl} alt={post.caption || "Post"} loading="lazy" />
        )}
        <svg className={`heart-burst ${heartPop ? "pop" : ""}`} viewBox="0 0 24 24"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z" /></svg>
      </div>
      <div className="post-body">
        <div className="post-actions">
          <button className={`post-action like-btn ${post.liked_by_me ? "liked" : ""}`} onClick={() => onLike(post.post_id)} aria-label={post.liked_by_me ? "Unlike" : "Like"}>
            <svg viewBox="0 0 24 24"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z" /></svg>
          </button>
          <button className="post-action" onClick={toggleComments} aria-label="Comments">
            <svg viewBox="0 0 24 24"><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8Z" /></svg>
          </button>
          <button className="post-action" onClick={() => onShare(post)} aria-label="Share post">
            <Icon name="share" />
          </button>
          <button className="post-action" onClick={() => onShareToChat(post)} aria-label="Send post in a message">
            <Icon name="chat" />
          </button>
          <button className={`post-action bookmark ${post.saved_by_me ? "saved" : ""}`} onClick={() => onSave(post.post_id)} aria-label="Save">
            <svg viewBox="0 0 24 24"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4Z" /></svg>
          </button>
        </div>
        <p className="likes-line">{post.likes_count} likes</p>
        {post.caption && <p className="caption"><button className="username-link" onClick={() => onOpenProfile(post.username)}>{post.username}</button>{post.caption}</p>}
        {(post.comments_count > 0 || comments.length > 0) && <button className="comments-toggle" onClick={toggleComments}>View {Math.max(post.comments_count || 0, comments.length)} comments</button>}
        {commentsOpen && (
          <div className="comment-list">
            {comments.map((comment) => (
              <div className="comment" key={comment.comment_id}>
                <button className="username-link" onClick={() => onOpenProfile(comment.username)}>{comment.username}</button>
                <span className="comment-text">{comment.text}</span>
                {(Number(comment.user_id) === Number(currentUserId) || Number(post.user_id) === Number(currentUserId)) && <button className="comment-del" type="button" onClick={() => deleteComment(comment.comment_id)} aria-label="Delete comment">Delete</button>}
              </div>
            ))}
            <form className="comment-form" onSubmit={submitComment}>
              <input className="comment-input" value={text} onChange={(event) => setText(event.target.value)} placeholder="Add a comment..." />
              <button disabled={!text.trim()}>Post</button>
            </form>
          </div>
        )}
      </div>
    </article>
  );
}

function CreateModal({ onClose, onCreated, onError }) {
  const [kind, setKind] = useState("post");
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  function chooseFile(event) {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    if (preview) URL.revokeObjectURL(preview);
    setFile(selected);
    setPreview(URL.createObjectURL(selected));
    setError("");
  }

  async function share() {
    if (!file) return;
    const mediaType = file.type.startsWith("video/") ? "video" : "image";
    if (kind === "story" && mediaType === "video") {
      setError("Stories currently support photos. Choose a photo or switch to Post for video.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const resourceType = mediaType === "video" ? "video" : "image";
      const mediaUrl = await uploadMedia(file, resourceType);
      if (kind === "story") {
        await api("/stories", { method: "POST", body: JSON.stringify({ media_url: mediaUrl, caption }) });
      } else {
        await api("/posts", { method: "POST", body: JSON.stringify({ media_url: mediaUrl, media_type: mediaType, caption }) });
      }
      onCreated();
      onClose();
    } catch (err) {
      setError(err.message);
      onError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="modal">
        <div className="modal-head">
          <button className="modal-close" onClick={onClose}>×</button>
          <span>Create a new {kind}</span>
          <button className="text-btn" onClick={share} disabled={!file || busy}>{busy ? "Sharing..." : "Share"}</button>
        </div>
        <div className="modal-content">
          <div className="create-kind-switch">
            <button className={`kind-pill ${kind === "post" ? "active" : ""}`} onClick={() => setKind("post")}>Post</button>
            <button className={`kind-pill ${kind === "story" ? "active" : ""}`} onClick={() => setKind("story")}>24h Story</button>
          </div>
          <div className="upload-drop">
            {preview && file?.type.startsWith("video/") ? (
              <video className="preview" src={preview} muted playsInline controls preload="metadata" />
            ) : preview ? (
              <img className="preview" src={preview} alt="Selected preview" />
            ) : (
              <><strong>Share a photo or video</strong><p>Choose media from your device.</p></>
            )}
            <div className="upload-selection">
              <input
                id="post-media-file"
                className="file-input-hidden"
                type="file"
                accept={kind === "story" ? "image/*" : "image/*,video/mp4,video/webm,video/quicktime"}
                onChange={chooseFile}
              />
              <label className="secondary-btn file-select" htmlFor="post-media-file">
                {file ? "Choose different media" : "Choose photo or video"}
              </label>
              <span className="file-name">{file?.name || "No file selected"}</span>
            </div>
          </div>
          <textarea className="caption-input" value={caption} onChange={(event) => setCaption(event.target.value)} maxLength={kind === "story" ? 200 : 2200} placeholder={kind === "story" ? "Add a story caption..." : "Write a caption... Add #hashtags or @mentions."} />
          {error && <div className="form-error">{error}</div>}
        </div>
      </section>
    </div>
  );
}

export default function Page() {
  const [booting, setBooting] = useState(true);
  const [theme, setTheme] = useState("light");
  const [token, setToken] = useState("");
  const [me, setMe] = useState(null);
  const [view, setView] = useState("home");
  const [feedMode, setFeedMode] = useState("all");
  const [feed, setFeed] = useState([]);
  const [feedHasMore, setFeedHasMore] = useState(false);
  const [feedCursor, setFeedCursor] = useState(0);
  const [feedLoading, setFeedLoading] = useState(false);
  const [stories, setStories] = useState([]);
  const [suggestions, setSuggestions] = useState([]);
  const [profile, setProfile] = useState(null);
  const [showSaved, setShowSaved] = useState(false);
  const [sharedPost, setSharedPost] = useState(null);
  const [saved, setSaved] = useState([]);
  const [explore, setExplore] = useState([]);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [conversations, setConversations] = useState([]);
  const [chatPartner, setChatPartner] = useState(null);
  const [messages, setMessages] = useState([]);
  const [chatText, setChatText] = useState("");
  const [chatSearch, setChatSearch] = useState("");
  const [chatSearchResults, setChatSearchResults] = useState([]);
  const [chatHasMore, setChatHasMore] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [chatTyping, setChatTyping] = useState(false);
  const [chatPhoto, setChatPhoto] = useState(null);
  const [postToShare, setPostToShare] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [postEditing, setPostEditing] = useState(null);
  const [storyPosition, setStoryPosition] = useState(null);
  const [followList, setFollowList] = useState(null);
  const searchRequest = useRef(0);
  const chatSearchRequest = useRef(0);
  const socketRef = useRef(null);
  const chatPartnerRef = useRef(null);
  const typingTimer = useRef(null);

  useEffect(() => {
    chatPartnerRef.current = chatPartner;
  }, [chatPartner]);

  const loadFeed = useCallback(async (mode = "all", { offset = 0, append = false } = {}) => {
    if (!localStorage.getItem("instacloud_token")) return;
    setFeedLoading(true);
    try {
      const data = await api(`/feed?mode=${mode}&limit=30&offset=${offset}`);
      const posts = data.posts || [];
      setFeed((current) => append
        ? [...current, ...posts.filter((post) => !current.some((item) => item.post_id === post.post_id))]
        : posts);
      setFeedHasMore(Boolean(data.has_more));
      setFeedCursor(data.next_offset ?? offset + posts.length);
    } catch (error) {
      setNotice(error.message);
    } finally {
      setFeedLoading(false);
    }
  }, []);

  const loadStories = useCallback(async () => {
    try {
      setStories(await api("/stories"));
    } catch (error) {
      setNotice(error.message);
    }
  }, []);

  const loadSuggestions = useCallback(async () => {
    try {
      setSuggestions(await api("/users/suggestions"));
    } catch (error) {
      setNotice(error.message);
    }
  }, []);

  const loadExplore = useCallback(async () => {
    try {
      const data = await api("/feed?mode=all&limit=30");
      setExplore(data.posts || []);
    } catch (error) {
      setNotice(error.message);
    }
  }, []);

  const openProfile = useCallback(async (username) => {
    setView("profile");
    setShowSaved(false);
    try {
      const data = await api(`/users/${encodeURIComponent(username)}`);
      setProfile(data);
    } catch (error) {
      setNotice(error.message);
    }
  }, []);

  async function loadSharedPost() {
    const postId = new URLSearchParams(window.location.search).get("post");
    if (!postId) return;
    try {
      const post = await api(`/posts/${encodeURIComponent(postId)}`);
      setSharedPost(post);
      setView("sharedPost");
    } catch (error) {
      setNotice(error.message);
    }
  }

  useEffect(() => {
    const storedTheme = localStorage.getItem("instacloud_theme");
    const nextTheme = storedTheme === "dark" ? "dark" : "light";
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;

    const stored = localStorage.getItem("instacloud_token");
    setToken(stored || "");
    if (!stored) { setBooting(false); return; }
    api("/users/me")
      .then(async (data) => {
        setMe(data);
        await Promise.all([loadFeed("all"), loadStories(), loadSuggestions()]);
        await loadSharedPost();
      })
      .catch(() => localStorage.removeItem("instacloud_token"))
      .finally(() => setBooting(false));
  }, [loadFeed, loadStories, loadSuggestions]);

  function toggleTheme() {
    setTheme((current) => {
      const next = current === "dark" ? "light" : "dark";
      localStorage.setItem("instacloud_theme", next);
      document.documentElement.dataset.theme = next;
      return next;
    });
  }

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const requestId = ++searchRequest.current;
    if (!search.trim()) {
      setSearchResults([]);
      return undefined;
    }

    const timer = setTimeout(async () => {
      try {
        const query = search.trim();
        const result = query.startsWith("#")
          ? [{ type: "tag", tag: query.slice(1), posts: await api(`/posts/tag/${encodeURIComponent(query.slice(1))}`) }]
          : await api(`/users/search?q=${encodeURIComponent(query.replace(/^@/, ""))}`);
        if (requestId === searchRequest.current) setSearchResults(result);
      } catch (error) {
        if (requestId === searchRequest.current) setNotice(error.message);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const requestId = ++chatSearchRequest.current;
    if (!chatSearch.trim()) {
      setChatSearchResults([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      try {
        const users = await api(`/users/search?q=${encodeURIComponent(chatSearch.trim().replace(/^@/, ""))}`);
        if (requestId === chatSearchRequest.current) setChatSearchResults(users.filter((user) => user.id !== me?.id));
      } catch (error) {
        if (requestId === chatSearchRequest.current) setNotice(error.message);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [chatSearch, me?.id]);

  useEffect(() => {
    if (!token) return;
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const port = location.port === "3000" ? ":8000" : "";
    const socket = new WebSocket(`${protocol}//${location.hostname}${port}/api/v1/ws?token=${encodeURIComponent(token)}`);
    socketRef.current = socket;
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "chat:message") {
          const partner = chatPartnerRef.current;
          const isActiveConversation = partner && (
            (data.message.sender_id === partner.id && data.message.recipient_id === me?.id) ||
            (data.message.sender_id === me?.id && data.message.recipient_id === partner.id)
          );
          if (isActiveConversation) {
            setMessages((old) => old.some((message) => message.message_id === data.message.message_id)
              ? old
              : [...old, data.message]);
            setChatTyping(false);
            if (data.message.sender_id === partner.id) {
              api(`/messages/with/${partner.id}/read`, { method: "POST", body: "{}" })
                .catch((error) => setNotice(error.message));
            }
          }
          if (data.message.recipient_id === me?.id) {
            api("/messages/conversations")
              .then(setConversations)
              .catch((error) => setNotice(error.message));
          }
        }
        if (data.type === "chat:typing" && data.from_user_id === chatPartnerRef.current?.id) {
          setChatTyping(Boolean(data.is_typing));
        }
        if (data.type === "chat:read" && data.reader_id === chatPartnerRef.current?.id) {
          setMessages((old) => old.map((message) => message.sender_id === me?.id ? { ...message, is_read: true } : message));
        }
        if (data.type === "chat:unsent") {
          setMessages((old) => old.filter((message) => message.message_id !== data.message_id));
        }
        if (data.type === "notification") {
          setUnreadNotifications((count) => count + 1);
          setNotice(data.notification.text);
        }
      } catch {
        setNotice("Received an invalid realtime update.");
      }
    };
    return () => {
      if (socketRef.current === socket) socketRef.current = null;
      socket.close();
    };
  }, [token, me?.id]);

  async function handleAuth(user) {
    setToken(localStorage.getItem("instacloud_token") || "");
    setMe(user);
    setBooting(false);
    await Promise.all([loadFeed("all"), loadStories(), loadSuggestions()]);
    await loadSharedPost();
  }

  function logout() {
    localStorage.removeItem("instacloud_token");
    setToken("");
    setMe(null);
  }

  async function toggleLike(postId) {
    try {
      const result = await api(`/posts/${postId}/like`, { method: "POST", body: "{}" });
      const update = (post) => post.post_id === postId ? { ...post, liked_by_me: result.liked, likes_count: result.likes_count } : post;
      setFeed((old) => old.map(update));
      setSharedPost((old) => old ? update(old) : old);
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function toggleSave(postId) {
    try {
      const result = await api(`/posts/${postId}/save`, { method: "POST", body: "{}" });
      const update = (post) => post.post_id === postId ? { ...post, saved_by_me: result.saved } : post;
      setFeed((old) => old.map(update));
      setSharedPost((old) => old ? update(old) : old);
    } catch (error) {
      setNotice(error.message);
    }
  }

  function updatePost(updatedPost) {
    const updateList = (posts) => posts.map((post) => post.post_id === updatedPost.post_id ? updatedPost : post);
    setFeed(updateList);
    setExplore(updateList);
    setSaved(updateList);
    setProfile((current) => current ? { ...current, items: updateList(current.items || []) } : current);
    setSharedPost((current) => current?.post_id === updatedPost.post_id ? updatedPost : current);
    setNotice("Post updated.");
  }

  async function deletePost(post) {
    if (!window.confirm("Delete this post? This cannot be undone.")) return;
    try {
      await api(`/posts/${post.post_id}`, { method: "DELETE" });
      const remove = (posts) => posts.filter((item) => item.post_id !== post.post_id);
      const deletedSharedPost = sharedPost?.post_id === post.post_id;
      setFeed(remove);
      setExplore(remove);
      setSaved(remove);
      setProfile((current) => current ? { ...current, items: remove(current.items || []) } : current);
      if (deletedSharedPost) {
        setSharedPost(null);
        setView("home");
      }
      setNotice("Post deleted.");
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function sharePost(post) {
    const url = `${window.location.origin}/?post=${post.post_id}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: `Post by @${post.username}`, text: post.caption || "Check out this post on InstaCloud", url });
      } else {
        await navigator.clipboard.writeText(url);
        setNotice("Post link copied");
      }
    } catch (error) {
      if (error.name !== "AbortError") setNotice("Could not share this post");
    }
  }

  async function sharePostToChat(post) {
    setPostToShare(post);
    await openChat();
  }

  async function follow(userId) {
    try {
      const result = await api(`/users/${userId}/follow`, { method: "POST", body: "{}" });
      setSuggestions((old) => old.filter((user) => user.id !== userId));
      setProfile((old) => old ? {
        ...old,
        is_following: result.following,
        followers: Math.max(0, (old.followers || 0) + (result.following ? 1 : -1)),
      } : old);
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function openExplore() {
    setView("explore");
    await loadExplore();
  }

  function runSearch(value) {
    setSearch(value);
  }

  async function openChat() {
    setView("chat");
    try {
      setConversations(await api("/messages/conversations"));
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function openConversation(userId) {
    setView("chat");
    try {
      const data = await api(`/messages/with/${userId}?limit=40`);
      setChatPartner(data.partner);
      setMessages(data.messages);
      setChatHasMore(Boolean(data.has_more));
      setChatTyping(false);
      setConversations(await api("/messages/conversations"));
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function loadOlderMessages() {
    if (!chatPartner || !messages.length || loadingOlderMessages) return;
    setLoadingOlderMessages(true);
    try {
      const firstMessageId = messages[0].message_id;
      const data = await api(`/messages/with/${chatPartner.id}?limit=40&before=${firstMessageId}`);
      setMessages((current) => {
        const existingIds = new Set(current.map((message) => message.message_id));
        return [...data.messages.filter((message) => !existingIds.has(message.message_id)), ...current];
      });
      setChatHasMore(Boolean(data.has_more));
    } catch (error) {
      setNotice(error.message);
    } finally {
      setLoadingOlderMessages(false);
    }
  }

  async function sendChat(event) {
    event.preventDefault();
    if ((!chatText.trim() && !chatPhoto && !postToShare) || !chatPartner) return;
    try {
      const mediaUrl = chatPhoto ? await uploadMedia(chatPhoto) : "";
      const message = await api(`/messages/with/${chatPartner.id}`, {
        method: "POST",
        body: JSON.stringify({
          body: chatText.trim(),
          ...(mediaUrl ? { media_url: mediaUrl } : {}),
          ...(postToShare ? { shared_post_id: postToShare.post_id } : {}),
        }),
      });
      setMessages((old) => old.some((item) => item.message_id === message.message_id) ? old : [...old, message]);
      setChatText("");
      setChatPhoto(null);
      setPostToShare(null);
      setChatTyping(false);
      setConversations(await api("/messages/conversations"));
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function openSharedPost(postId) {
    try {
      setSharedPost(await api(`/posts/${postId}`));
      setView("sharedPost");
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function unsendMessage(messageId) {
    if (!window.confirm("Unsend this message?")) return;
    try {
      await api(`/messages/${messageId}`, { method: "DELETE" });
      setMessages((current) => current.filter((message) => message.message_id !== messageId));
    } catch (error) {
      setNotice(error.message);
    }
  }

  function updateChatText(value) {
    setChatText(value);
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN || !chatPartner) return;
    if (!typingTimer.current) {
      socket.send(JSON.stringify({ type: "chat:typing", to_user_id: chatPartner.id, is_typing: true }));
    }
    clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "chat:typing", to_user_id: chatPartner.id, is_typing: false }));
      }
      typingTimer.current = null;
    }, 1400);
  }

  async function openNotifications() {
    setNotificationsOpen(true);
    try {
      const data = await api("/notifications");
      setNotifications(data.notifications);
      setUnreadNotifications(data.unread_count || 0);
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function markNotificationsRead() {
    try {
      await api("/notifications/read", { method: "POST", body: "{}" });
      setNotifications((old) => old.map((item) => ({ ...item, is_read: true })));
      setUnreadNotifications(0);
    } catch (error) {
      setNotice(error.message);
    }
  }

  async function openSaved() {
    setView("profile");
    try {
      const [currentUser, savedPosts] = await Promise.all([
        api("/users/me"),
        api("/posts/saved"),
      ]);
      setProfile({ ...currentUser, is_me: true, items: [] });
      setSaved(savedPosts);
      setShowSaved(true);
    } catch (error) {
      setNotice(error.message);
    }
  }

  const storyEntries = stories.flatMap((group, groupIndex) =>
    (group.stories || []).map((story) => ({ groupIndex, storyId: story.story_id }))
  );

  const openStory = useCallback((userId) => {
    const groupIndex = stories.findIndex((group) => group.user_id === userId);
    if (groupIndex < 0 || !stories[groupIndex].stories.length) return;
    const start = storyEntries.findIndex((entry) => entry.groupIndex === groupIndex);
    setStoryPosition(start < 0 ? null : start);
  }, [stories, storyEntries]);

  const changeStoryPosition = useCallback((position) => {
    setStoryPosition(position >= storyEntries.length ? null : Math.max(0, position));
  }, [storyEntries.length]);

  const closeStory = useCallback(() => setStoryPosition(null), []);

  const markStoryViewed = useCallback((userId, storyId) => {
    setStories((current) => current.map((group) => group.user_id !== userId ? group : {
      ...group,
      has_unviewed: group.stories.some((story) => story.story_id !== storyId && !story.viewed_by_me),
      stories: group.stories.map((story) => story.story_id === storyId ? { ...story, viewed_by_me: true } : story),
    }));
  }, []);

  const removeStory = useCallback(async () => {
    setStoryPosition(null);
    await loadStories();
  }, [loadStories]);

  async function openFollowList(kind) {
    if (!profile) return;
    setFollowList({ title: kind === "followers" ? "Followers" : "Following", loading: true, users: [] });
    try {
      const users = await api(`/users/${profile.id}/${kind}`);
      setFollowList({ title: kind === "followers" ? "Followers" : "Following", loading: false, users });
    } catch (error) {
      setFollowList({ title: kind === "followers" ? "Followers" : "Following", loading: false, users: [], error: error.message });
    }
  }

  const openStoryViewers = useCallback(async (storyId) => {
    try {
      const users = await api(`/stories/${storyId}/views`);
      setFollowList({ title: "Story viewers", loading: false, users });
    } catch (error) {
      setNotice(error.message);
    }
  }, []);

  async function loadMoreFeed() {
    if (feedLoading || !feedHasMore) return;
    await loadFeed(feedMode, { offset: feedCursor, append: true });
  }

  if (booting) return <div className="boot-loader"><div className="boot-spinner" /></div>;
  if (!token || !me) return <AuthView onAuth={handleAuth} theme={theme} onToggleTheme={toggleTheme} />;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <button className="brand brand-button" onClick={() => { setView("home"); loadFeed(feedMode); }}>InstaCloud</button>
          <button className="search-wrap searchbox search-placeholder" onClick={openExplore}>Search @users or #hashtags</button>
          <div className="top-actions">
            <button className="icon-btn" title="Home" onClick={() => { setView("home"); loadFeed(feedMode); }}><Icon name="home" /></button>
            <button className="icon-btn" title="Explore" onClick={openExplore}><Icon name="explore" /></button>
            <button className="icon-btn" title="Messages" onClick={openChat}><Icon name="chat" /></button>
            <button className="icon-btn" title="Create" onClick={() => setCreateOpen(true)}><Icon name="create" /></button>
            <button id="notificationBtn" className="icon-btn notification-mobile-btn" title="Notifications" aria-label="Notifications" onClick={openNotifications}><Icon name="bell" />{unreadNotifications > 0 && <span className="notification-dot" />}</button>
            <button id="themeToggle" className="theme-toggle" type="button" onClick={toggleTheme} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`} title={`${theme === "dark" ? "Light" : "Dark"} mode`}><Icon name={theme === "dark" ? "sun" : "moon"} size={19} /></button>
            <button className="icon-btn" onClick={() => openProfile(me.username)}><Avatar user={me} /></button>
          </div>
        </div>
      </header>

      {view === "home" && (
        <main className="layout">
          <section className="main-column">
            <div className="stories">
              <button className="story" onClick={() => setCreateOpen(true)}>
                <span className="story-ring add-ring"><span className="story-ring-inner">+</span></span>
                <span>Your story</span>
              </button>
              {stories.map((group) => (
                <button className="story" key={group.user_id} onClick={() => openStory(group.user_id)}>
                  <span className={`story-ring ${group.has_unviewed ? "" : "viewed"}`}><span className="story-ring-inner">{group.profile_pic_url ? <img src={group.profile_pic_url} alt="" /> : group.username[0]}</span></span>
                  <span>{group.username}</span>
                </button>
              ))}
            </div>
            <div className="feed-heading">
              <div className="feed-tabs">
                <button className={`feed-tab ${feedMode === "all" ? "active" : ""}`} onClick={() => { setFeedMode("all"); loadFeed("all"); }}>Discover</button>
                <button className={`feed-tab ${feedMode === "following" ? "active" : ""}`} onClick={() => { setFeedMode("following"); loadFeed("following"); }}>Following</button>
              </div>
              <button className="text-btn" onClick={() => loadFeed(feedMode)}>Refresh</button>
            </div>
            {feed.map((post) => <PostCard key={post.post_id} post={post} currentUserId={me.id} onLike={toggleLike} onSave={toggleSave} onShare={sharePost} onShareToChat={sharePostToChat} onOpenProfile={openProfile} onError={setNotice} onEditPost={setPostEditing} onDeletePost={deletePost} />)}
            {!feed.length && <div className="empty-state"><h2>Start discovering</h2><p>Follow people or create the first post.</p></div>}
            {feedHasMore && <div className="load-more-wrap"><button className="secondary-btn" disabled={feedLoading} onClick={loadMoreFeed}>{feedLoading ? "Loading..." : "Load more"}</button></div>}
          </section>
          <aside className="right-column">
            <div className="account-row">
              <button className="avatar-btn" onClick={() => openProfile(me.username)}><Avatar user={me} /></button>
              <div className="user-meta"><button className="username-link" onClick={() => openProfile(me.username)}>{me.username}</button><div className="post-time">View profile & saved posts</div></div>
              <button className="text-btn" onClick={logout}>Log out</button>
            </div>
            <div className="side-section-head"><span>Suggested for you</span><button className="text-btn" onClick={loadSuggestions}>Refresh</button></div>
            {suggestions.map((user) => (
              <div className="suggestion" key={user.id}>
                <Avatar user={user} />
                <div className="user-meta"><button className="username-link" onClick={() => openProfile(user.username)}>{user.username}</button></div>
                <button className="text-btn" onClick={() => follow(user.id)}>Follow</button>
              </div>
            ))}
            <div className="side-footer"><button onClick={openExplore}>Explore</button> · <button onClick={openChat}>Messages</button> · <button onClick={openSaved}>Saved</button><p>© 2026 INSTACLOUD</p></div>
          </aside>
        </main>
      )}

      {view === "sharedPost" && sharedPost && (
        <main className="shared-post-page">
          <button className="text-btn" onClick={() => { setView("home"); loadFeed(feedMode); }}>← Back to feed</button>
          <PostCard post={sharedPost} currentUserId={me.id} onLike={toggleLike} onSave={toggleSave} onShare={sharePost} onShareToChat={sharePostToChat} onOpenProfile={openProfile} onError={setNotice} onEditPost={setPostEditing} onDeletePost={deletePost} />
        </main>
      )}

      {view === "explore" && (
        <main className="search-page">
          <section className="search-page-panel">
            <div className="search-page-heading"><h1>Explore</h1><button className="text-btn" onClick={loadExplore}>Refresh</button></div>
            <input className="search-page-input" value={search} onChange={(event) => runSearch(event.target.value)} placeholder="Search @users or #hashtags" />
            {searchResults.length > 0 && (
              <div className="search-page-results">
                {searchResults[0]?.type === "tag" ? searchResults[0].posts.map((post) => (
                  <button className="search-page-result" key={post.post_id} onClick={() => openSharedPost(post.post_id)}>@{post.username} · {post.caption}</button>
                )) : searchResults.map((user) => (
                  <button className="search-page-result" key={user.id} onClick={() => openProfile(user.username)}><Avatar user={user} /><span>@{user.username}</span></button>
                ))}
              </div>
            )}
            <div className="profile-grid">
              {explore.map((post) => (
                <button className="grid-tile" key={post.post_id} onClick={() => openProfile(post.username)}>
                  {post.media_type === "video" ? <VideoThumbnail src={post.media_url || post.image_url} /> : <img src={post.media_url || post.image_url} alt={post.caption || "Post"} loading="lazy" />}
                  {post.media_type === "video" && <span className="grid-video-mark" aria-label="Video">▶</span>}
                  <span className="grid-overlay">♥ {post.likes_count}</span>
                </button>
              ))}
            </div>
          </section>
        </main>
      )}

      {view === "profile" && profile && (
        <main className="profile-shell">
          <section className="profile-header">
            <div className="profile-avatar-wrap"><Avatar user={profile} size="xl" /></div>
            <div>
              <div className="profile-title-row"><h1 className="profile-username">@{profile.username}</h1>{profile.is_me ? <><button className="secondary-btn" onClick={() => setSettingsOpen(true)}>Edit profile</button><button className="secondary-btn" onClick={logout}>Log out</button></> : <><button className="primary-btn" onClick={() => follow(profile.id)}>{profile.is_following ? "Following" : "Follow"}</button><button className="secondary-btn" onClick={() => openConversation(profile.id)}>Message</button></>}</div>
              <div className="profile-stats"><span><strong>{profile.posts}</strong> posts</span><button className="stat-btn" onClick={() => openFollowList("followers")}><strong>{profile.followers}</strong> followers</button><button className="stat-btn" onClick={() => openFollowList("following")}><strong>{profile.following}</strong> following</button></div>
              <p className="profile-bio">{profile.bio || "This user hasn't added a bio yet."}</p>
            </div>
          </section>
          <div className="profile-tabs"><button className={`profile-tab ${showSaved ? "" : "active"}`} onClick={() => setShowSaved(false)}>Posts</button>{profile.is_me && <button className={`profile-tab ${showSaved ? "active" : ""}`} onClick={openSaved}>Saved</button>}</div>
          <div className="profile-grid">
            {(showSaved ? saved : profile.items || []).map((post) => (
              <button className="grid-tile" key={post.post_id} onClick={() => openSharedPost(post.post_id)}>
                {post.media_type === "video" ? <VideoThumbnail src={post.media_url || post.image_url} /> : <img src={post.media_url || post.image_url} alt={post.caption || "Post"} loading="lazy" />}
                {post.media_type === "video" && <span className="grid-video-mark" aria-label="Video">▶</span>}
                <span className="grid-overlay">♥ {post.likes_count}</span>
              </button>
            ))}
            {showSaved && !saved.length && <div className="empty-state"><h2>No saved posts yet</h2><p>Posts you bookmark will appear here.</p></div>}
          </div>
        </main>
      )}

      {view === "chat" && (
        <main className={`chat-shell ${chatPartner ? "thread-open" : ""}`}>
          <aside className="chat-sidebar">
            <div className="chat-sidebar-head"><strong>@{me.username}</strong><button className="icon-btn" onClick={openExplore}>+</button></div>
            <div className="chat-user-search">
              <input value={chatSearch} onChange={(event) => setChatSearch(event.target.value)} placeholder="Find someone to message" aria-label="Find someone to message" />
              {chatSearchResults.length > 0 && <div className="chat-quick-results">
                {chatSearchResults.map((user) => <button className="chat-quick-result" key={user.id} onClick={() => {
                  setChatSearch("");
                  setChatSearchResults([]);
                  openConversation(user.id);
                }}><Avatar user={user} /><span>@{user.username}</span></button>)}
              </div>}
            </div>
            <div className="conversation-list">
              {conversations.map((conversation) => (
                <button className="conversation" key={conversation.user_id} onClick={() => openConversation(conversation.user_id)}>
                  <Avatar user={conversation} /><div className="conversation-meta"><strong>{conversation.username}</strong><span>{conversation.last_message}</span></div>
                  {conversation.unread_count > 0 && <span className="unread-badge">{conversation.unread_count}</span>}
                </button>
              ))}
              {!conversations.length && <p className="chat-empty-copy">Your conversations will appear here.</p>}
            </div>
          </aside>
          <section className="chat-thread-pane">
            {chatPartner ? (
              <div className="chat-active">
                <div className="chat-thread-head">
                  <button className="chat-back-btn" type="button" onClick={() => setChatPartner(null)} aria-label="Back to conversations">←</button>
                  <Avatar user={chatPartner} /><strong>{chatPartner.username}</strong>
                </div>
                <div className="chat-messages">
                  {chatHasMore && <div className="chat-older-wrap"><button className="text-btn" onClick={loadOlderMessages} disabled={loadingOlderMessages}>{loadingOlderMessages ? "Loading..." : "Load older messages"}</button></div>}
                  {messages.map((message) => (
                    <div className={`msg-row ${message.sender_id === me.id ? "mine" : "theirs"}`} key={message.message_id}>
                      {message.media_url && <img className="msg-media" src={message.media_url} alt="Shared photo" loading="lazy" />}
                      {message.shared_post && <button className="msg-shared-card" onClick={() => openSharedPost(message.shared_post.post_id)}>
                        <img src={message.shared_post.image_url} alt={`Post by @${message.shared_post.username}`} loading="lazy" />
                        <div className="msg-shared-info"><strong>@{message.shared_post.username}</strong><span>{message.shared_post.caption || "Shared post"}</span></div>
                      </button>}
                      {message.body && <div className="msg-bubble">{message.body}</div>}
                      <div className="msg-meta">
                        {new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                        {message.sender_id === me.id && message.is_read ? " · Seen" : ""}
                        {message.sender_id === me.id && <button className="msg-unsend" onClick={() => unsendMessage(message.message_id)}>Unsend</button>}
                      </div>
                    </div>
                  ))}
                </div>
                {chatTyping && <div className="chat-typing">{chatPartner.username} is typing…</div>}
                {postToShare && <div className="chat-share-preview">
                  <img src={postToShare.media_url || postToShare.image_url} alt="" />
                  <span>Sharing post by @{postToShare.username}</span>
                  <button className="text-btn danger" onClick={() => setPostToShare(null)}>Remove</button>
                </div>}
                {chatPhoto && <div className="chat-share-preview"><span>Photo: {chatPhoto.name}</span><button className="text-btn danger" onClick={() => setChatPhoto(null)}>Remove</button></div>}
                <form className="chat-composer" onSubmit={sendChat}>
                  <label className="chat-attach-btn" title="Attach photo">
                    +
                    <input className="file-input-hidden" type="file" accept="image/*" onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = "";
                      if (file && (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024)) {
                        setNotice("Choose an image smaller than 10 MB.");
                      } else if (file) {
                        setChatPhoto(file);
                      }
                    }} />
                  </label>
                  <input className="chat-input" value={chatText} onChange={(event) => updateChatText(event.target.value)} placeholder="Message..." maxLength={2000} />
                  <button className="primary-btn" disabled={!chatText.trim() && !chatPhoto && !postToShare}>Send</button>
                </form>
              </div>
            ) : (
              <div className="chat-empty"><h2>Your Messages</h2><p>Send private real-time text, photos, and posts.</p><button className="primary-btn" onClick={openExplore}>Start a conversation</button></div>
            )}
          </section>
        </main>
      )}

      {notificationsOpen && (
        <div className="notification-drawer">
          <div className="notification-head"><strong>Notifications</strong><button className="text-btn" onClick={markNotificationsRead}>Mark read</button><button className="modal-close" onClick={() => setNotificationsOpen(false)}>×</button></div>
          {notifications.map((item) => <div className={`notification-row ${item.is_read ? "" : "unread"}`} key={item.notification_id}><Avatar user={{ username: item.actor_username, profile_pic_url: item.actor_profile_pic_url }} /><span>{item.actor_username} {item.message}</span></div>)}
          {!notifications.length && <p className="notification-empty">You're all caught up.</p>}
        </div>
      )}

      {createOpen && <CreateModal onClose={() => setCreateOpen(false)} onCreated={() => { loadFeed(feedMode); loadStories(); }} onError={setNotice} />}
      {postEditing && <PostEditModal post={postEditing} onClose={() => setPostEditing(null)} onUpdated={updatePost} onError={setNotice} />}
      {settingsOpen && <ProfileSettingsModal
        me={me}
        onClose={() => setSettingsOpen(false)}
        onSaved={(updated) => {
          setMe((current) => ({ ...current, ...updated }));
          setProfile((current) => current ? { ...current, ...updated } : current);
          setNotice("Profile updated.");
        }}
        onDeleted={logout}
        onError={setNotice}
      />}
      {storyPosition !== null && <StoryViewer
        groups={stories}
        position={storyPosition}
        onClose={closeStory}
        onPositionChange={changeStoryPosition}
        onViewed={markStoryViewed}
        onOpenViewers={openStoryViewers}
        onDeleted={removeStory}
        onError={setNotice}
      />}
      {followList && <div className="modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(event) => {
        if (event.target === event.currentTarget) setFollowList(null);
      }}>
        <section className="modal modal-compact">
          <header className="modal-head"><span>{followList.title}</span><button className="modal-close" onClick={() => setFollowList(null)}>×</button></header>
          <div className="modal-content list-modal-body">
            {followList.loading ? <p>Loading...</p> : followList.error ? <p className="form-error">{followList.error}</p> : followList.users.length ? followList.users.map((user) => (
              <div className="user-row" key={user.id}>
                <Avatar user={user} />
                <div className="user-meta"><button className="username-link" onClick={() => { setFollowList(null); openProfile(user.username); }}>@{user.username}</button><div className="post-time">{user.bio || ""}</div></div>
              </div>
            )) : <p className="muted">No accounts to show.</p>}
          </div>
        </section>
      </div>}
      {notice && <div className="notice show">{notice}</div>}

      <nav className="mobile-nav">
        <button className="icon-btn" onClick={() => setView("home")}><Icon name="home" /></button>
        <button className="icon-btn" onClick={openExplore}><Icon name="explore" /></button>
        <button className="icon-btn" onClick={() => setCreateOpen(true)}><Icon name="create" /></button>
        <button className="icon-btn" onClick={openChat}><Icon name="chat" /></button>
        <button className="icon-btn" onClick={() => openProfile(me.username)}><Avatar user={me} /></button>
      </nav>
    </>
  );
}
