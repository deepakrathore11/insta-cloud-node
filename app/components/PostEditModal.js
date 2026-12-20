"use client";

import { useState } from "react";
import { api } from "../lib/api";

export default function PostEditModal({ post, onClose, onUpdated, onError }) {
  const [caption, setCaption] = useState(post.caption || "");
  const [busy, setBusy] = useState(false);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const updated = await api(`/posts/${post.post_id}`, {
        method: "PATCH",
        body: JSON.stringify({ caption }),
      });
      onUpdated(updated);
      onClose();
    } catch (error) {
      onError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="edit-post-title" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="modal">
        <header className="modal-head">
          <span id="edit-post-title">Edit post caption</span>
          <button className="modal-close" type="button" aria-label="Close" onClick={onClose}>×</button>
        </header>
        <form onSubmit={save}>
          <div className="modal-content">
            <textarea className="caption-input" value={caption} onChange={(event) => setCaption(event.target.value)} maxLength={2200} autoFocus />
          </div>
          <footer className="modal-footer">
            <button className="secondary-btn" type="button" onClick={onClose}>Cancel</button>
            <button className="primary-btn" disabled={busy}>{busy ? "Saving..." : "Save changes"}</button>
          </footer>
        </form>
      </section>
    </div>
  );
}
