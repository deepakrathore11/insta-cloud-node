"use client";

import { useEffect, useMemo, useState } from "react";
import { api } from "../lib/api";

export default function StoryViewer({
  groups,
  position,
  onClose,
  onPositionChange,
  onViewed,
  onOpenViewers,
  onDeleted,
  onError,
}) {
  const [reply, setReply] = useState("");
  const entries = useMemo(
    () => groups.flatMap((group, groupIndex) =>
      group.stories.map((story, storyIndex) => ({ group, groupIndex, story, storyIndex }))
    ),
    [groups]
  );
  const active = entries[position];

  useEffect(() => {
    if (!active) {
      onClose();
      return undefined;
    }

    if (!active.group.is_me && !active.story.viewed_by_me) {
      api(`/stories/${active.story.story_id}/view`, { method: "POST" })
        .then(() => onViewed(active.group.user_id, active.story.story_id))
        .catch((error) => onError(error.message));
    }
    const timer = setTimeout(() => onPositionChange(position + 1), 5200);
    return () => clearTimeout(timer);
  }, [active, onClose, onError, onPositionChange, onViewed, position]);

  if (!active) return null;

  const { group, story, storyIndex } = active;
  const previous = () => onPositionChange(Math.max(0, position - 1));
  const next = () => onPositionChange(position + 1);

  async function sendReply(event) {
    event.preventDefault();
    const text = reply.trim();
    if (!text) return;
    try {
      await api(`/messages/with/${group.user_id}`, {
        method: "POST",
        body: JSON.stringify({ body: `Replied to your story: ${text}` }),
      });
      setReply("");
    } catch (error) {
      onError(error.message);
    }
  }

  async function deleteStory() {
    if (!window.confirm("Delete this story?")) return;
    try {
      await api(`/stories/${story.story_id}`, { method: "DELETE" });
      onDeleted(group.user_id, story.story_id);
    } catch (error) {
      onError(error.message);
    }
  }

  return (
    <div
      className="modal-backdrop story-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Story by ${group.username}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="story-viewer">
        <div className="story-progress-row">
          {group.stories.map((item, index) => (
            <div className={`story-bar ${index < storyIndex ? "done" : ""}`} key={item.story_id}>
              <div
                className="story-bar-fill"
                style={index === storyIndex ? { width: "100%", transition: "width 5.2s linear" } : undefined}
              />
            </div>
          ))}
        </div>
        <header className="story-viewer-head">
          <div className="story-viewer-user">
            <span className="avatar small">
              {group.profile_pic_url ? <img src={group.profile_pic_url} alt="" /> : group.username[0]}
            </span>
            <span>@{group.username}</span>
          </div>
          <div className="story-viewer-actions">
            {group.is_me && (
              <>
                <button className="story-action-btn" type="button" onClick={() => onOpenViewers(story.story_id)}>
                  Seen by {story.views_count || 0}
                </button>
                <button className="story-action-btn" type="button" onClick={deleteStory}>Delete</button>
              </>
            )}
            <button className="story-close-btn" type="button" aria-label="Close story" onClick={onClose}>×</button>
          </div>
        </header>
        <div className="story-stage">
          <img src={story.media_url} alt={story.caption || `Story by ${group.username}`} />
          <button className="story-nav prev" type="button" aria-label="Previous story" onClick={previous}>‹</button>
          <button className="story-nav next" type="button" aria-label="Next story" onClick={next}>›</button>
        </div>
        {story.caption && <div className="story-caption">{story.caption}</div>}
        {!group.is_me && (
          <form className="story-reply-form" onSubmit={sendReply}>
            <input value={reply} onChange={(event) => setReply(event.target.value)} placeholder="Reply to story..." maxLength={500} />
            <button type="submit" disabled={!reply.trim()}>Send</button>
          </form>
        )}
      </section>
    </div>
  );
}
