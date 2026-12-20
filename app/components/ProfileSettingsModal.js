"use client";

import { useEffect, useState } from "react";
import { api, uploadMedia } from "../lib/api";

export default function ProfileSettingsModal({ me, onClose, onSaved, onDeleted, onError }) {
  const [bio, setBio] = useState(me.bio || "");
  const [profilePicUrl, setProfilePicUrl] = useState(me.profile_pic_url || "");
  const [removePicture, setRemovePicture] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [deletePassword, setDeletePassword] = useState("");

  async function choosePicture(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") || file.size > 10 * 1024 * 1024) {
      setError("Choose an image smaller than 10 MB.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      setProfilePicUrl(await uploadMedia(file));
      setRemovePicture(false);
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setBusy(false);
    }
  }

  async function saveProfile(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const updated = await api("/users/me", {
        method: "PATCH",
        body: JSON.stringify({
          bio: bio.trim(),
          ...(removePicture ? { profile_pic_url: "" } : { profile_pic_url: profilePicUrl }),
        }),
      });
      onSaved(updated);
      onClose();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setBusy(false);
    }
  }

  async function changePassword(event) {
    event.preventDefault();
    setError("");
    try {
      await api("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
      });
      setCurrentPassword("");
      setNewPassword("");
      onError("Password updated.");
    } catch (passwordError) {
      setError(passwordError.message);
    }
  }

  async function deleteAccount(event) {
    event.preventDefault();
    if (!window.confirm("Permanently delete your account and its content? This cannot be undone.")) return;
    setBusy(true);
    setError("");
    try {
      await api("/users/me", {
        method: "DELETE",
        body: JSON.stringify({ password: deletePassword }),
      });
      onDeleted();
    } catch (deleteError) {
      setError(deleteError.message);
      setBusy(false);
    }
  }

  useEffect(() => {
    function onKeyDown(event) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-settings-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="modal modal-scroll">
        <header className="modal-head">
          <span id="profile-settings-title">Account settings</span>
          <button className="modal-close" type="button" aria-label="Close settings" onClick={onClose}>×</button>
        </header>
        <form onSubmit={saveProfile}>
          <div className="modal-content">
            <h2 className="settings-section-title">Profile</h2>
            <div className="edit-avatar-row">
              <span className="avatar large">
                {!removePicture && profilePicUrl ? <img src={profilePicUrl} alt="Profile preview" /> : me.username[0].toUpperCase()}
              </span>
              <div>
                <label className="secondary-btn file-select">
                  Change photo
                  <input className="file-input-hidden" type="file" accept="image/*" onChange={choosePicture} />
                </label>
                {(profilePicUrl || me.profile_pic_url) && (
                  <button className="text-btn" type="button" onClick={() => setRemovePicture(true)}>Remove photo</button>
                )}
              </div>
            </div>
            <label className="field-label" htmlFor="settings-bio">Bio</label>
            <textarea id="settings-bio" className="caption-input" value={bio} onChange={(event) => setBio(event.target.value)} maxLength={300} />
          </div>
          <footer className="modal-footer">
            <button className="secondary-btn" type="button" onClick={onClose}>Cancel</button>
            <button className="primary-btn" disabled={busy}>{busy ? "Saving..." : "Save profile"}</button>
          </footer>
        </form>

        <div className="modal-content account-security-section">
          <hr className="modal-divider" />
          <h2 className="settings-section-title">Change password</h2>
          <form className="settings-form" onSubmit={changePassword}>
            <input className="field" type="password" autoComplete="current-password" placeholder="Current password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
            <input className="field" type="password" autoComplete="new-password" placeholder="New password (at least 6 characters)" minLength={6} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required />
            <button className="secondary-btn" type="submit">Update password</button>
          </form>

          <hr className="modal-divider" />
          <h2 className="settings-section-title">Delete account</h2>
          <form className="settings-form" onSubmit={deleteAccount}>
            <input className="field" type="password" autoComplete="current-password" placeholder="Confirm your password" value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} required />
            <button className="secondary-btn danger-btn" type="submit" disabled={busy}>Delete my account</button>
          </form>
          {error && <div className="form-error" role="alert">{error}</div>}
        </div>
      </section>
    </div>
  );
}
