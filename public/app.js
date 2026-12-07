(() => {
  'use strict';

  const API = '/api/v1';
  const $ = (id) => document.getElementById(id);

  let token = localStorage.getItem('instacloud_token') || localStorage.getItem('t') || '';
  let me = null;
  let registerMode = false;
  let feedMode = 'all';
  let feedOffset = 0;
  let feedHasMore = false;
  let exploreOffset = 0;
  let exploreHasMore = false;
  let exploreRequestId = 0;
  let createKind = 'post';
  let previewObjectUrl = null;
  let noticeTimer = null;
  let ws = null;
  let wsRetryTimer = null;
  let pollFallbackTimer = null;
  let activeChatPartner = null;
  let chatOpenRequestId = 0;
  let oldestChatMessageId = null;
  let chatHasMore = false;
  let typingSendTimer = null;
  let typingHideTimer = null;
  let storyTimer = null;
  let storyGroups = [];
  let activeStoryGroupIdx = 0;
  let activeStoryIdx = 0;
  let currentProfileData = null;
  let editingPostTarget = null;
  let suppressHashChange = false;
  let searchTimer = null;
  let searchRequestId = 0;
  const topbar = document.querySelector('.topbar');
  let lastScrollY = window.scrollY;
  let scrollDirection = 0;
  let scrollDistance = 0;

  window.addEventListener('scroll', () => {
    const currentScrollY = window.scrollY;
    const direction = Math.sign(currentScrollY - lastScrollY);

    if (window.innerWidth > 640) {
      topbar.classList.remove('scroll-hidden');
      scrollDistance = 0;
    } else if (currentScrollY <= 8) {
      topbar.classList.remove('scroll-hidden');
      scrollDistance = 0;
    } else if (direction !== 0) {
      if (direction !== scrollDirection) scrollDistance = 0;
      scrollDistance += Math.abs(currentScrollY - lastScrollY);
      if (scrollDistance >= 8) {
        topbar.classList.toggle('scroll-hidden', direction > 0);
        scrollDistance = 0;
      }
      scrollDirection = direction;
    }

    lastScrollY = currentScrollY;
  }, { passive: true });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 640) topbar.classList.remove('scroll-hidden');
    lastScrollY = window.scrollY;
    scrollDistance = 0;
  });

  const SVG = {
    heart: '<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8Z"/>',
    comment: '<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8Z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    bookmark: '<path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4Z"/>'
  };

  function iconSvg(name) {
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${SVG[name]}</svg>`;
  }

  function setHashSilently(hash) {
    if (location.hash === hash) return;
    suppressHashChange = true;
    location.hash = hash;
    setTimeout(() => { suppressHashChange = false; }, 0);
  }

  function notify(message, isError = false) {
    const el = $('notice');
    el.textContent = message;
    el.classList.toggle('error', isError);
    el.classList.add('show');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function formatRelative(iso) {
    if (!iso) return 'Just now';
    const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (sec < 60) return 'Just now';
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
    if (sec < 604800) return `${Math.floor(sec / 86400)}d ago`;
    return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  async function api(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(API + path, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && token && !path.startsWith('/auth/') && !path.startsWith('/users/me')) {
        logout('Session expired. Please log in again.');
      }
      const err = new Error(data.detail || data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function uploadToCloudinary(file) {
    const signature = await api('/posts/upload-signature');
    const form = new FormData();
    form.append('file', file);
    ['api_key', 'timestamp', 'signature', 'folder'].forEach((k) => form.append(k, signature[k]));
    const res = await fetch(`https://api.cloudinary.com/v1_1/${signature.cloud_name}/image/upload`, {
      method: 'POST',
      body: form,
    });
    const uploaded = await res.json().catch(() => ({}));
    if (!res.ok || !uploaded.secure_url) {
      throw new Error(uploaded.error?.message || 'Image upload failed.');
    }
    return uploaded.secure_url;
  }

  function renderAvatarContent(el, username, picUrl) {
    el.replaceChildren();
    if (picUrl) {
      const img = document.createElement('img');
      img.src = picUrl;
      img.alt = `${username || 'User'} avatar`;
      img.addEventListener('error', () => {
        el.textContent = (username || 'Y').trim().charAt(0).toUpperCase() || 'Y';
      });
      el.append(img);
    } else {
      el.textContent = (username || 'Y').trim().charAt(0).toUpperCase() || 'Y';
    }
  }

  function makeAvatar(username, picUrl, sizeClass = 'small') {
    const el = document.createElement('span');
    el.className = `avatar ${sizeClass}`.trim();
    renderAvatarContent(el, username, picUrl);
    return el;
  }

  function setActiveView(viewId) {
    ['authView', 'appView', 'profileView', 'chatView', 'searchView'].forEach((id) => {
      $(id).classList.toggle('hidden', id !== viewId);
    });
    const signedIn = viewId !== 'authView';
    $('mobileNav').classList.toggle('hidden', !signedIn);
    $('topActions').classList.toggle('hidden', !signedIn);
    $('searchWrap').classList.toggle('hidden', !signedIn || viewId === 'searchView');
    closeSearch();
  }

  function closeSearch() {
    clearTimeout(searchTimer);
    searchTimer = null;
    searchRequestId += 1;
  }

  function openSearchPage() {
    loadExplore();
    window.setTimeout(() => $('searchPageInput').focus(), 0);
  }

  function setBadge(id, count) {
    const el = $(id);
    if (!el) return;
    const n = Number(count || 0);
    el.textContent = n > 99 ? '99+' : String(n);
    el.classList.toggle('hidden', n <= 0);
  }

  function updateMyHeaderUI() {
    if (!me) return;
    renderAvatarContent($('topAvatar'), me.username, me.profile_pic_url);
    renderAvatarContent($('sideAvatar'), me.username, me.profile_pic_url);
    renderAvatarContent($('mobileAvatar'), me.username, me.profile_pic_url);
    $('sideUsernameBtn').textContent = `@${me.username}`;
    $('chatMeLabel').textContent = `@${me.username}`;
  }

  // ---- WebSocket & Fallback Polling ----
  function connectWebSocket() {
    if (!token) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/api/v1/ws?token=${encodeURIComponent(token)}`);

    ws.addEventListener('message', (event) => {
      let data;
      try { data = JSON.parse(event.data); } catch { return; }

      if (data.type === 'notification' && data.notification) {
        notify(data.notification.text);
        refreshUnreadCounts();
      } else if (data.type === 'chat:message' && data.message) {
        handleIncomingChatMessage(data.message);
      } else if (data.type === 'chat:typing' && activeChatPartner && data.from_user_id === activeChatPartner.id) {
        $('chatTypingIndicator').classList.toggle('hidden', !data.is_typing);
        clearTimeout(typingHideTimer);
        if (data.is_typing) {
          typingHideTimer = setTimeout(() => $('chatTypingIndicator').classList.add('hidden'), 3000);
        }
      } else if (data.type === 'chat:read' && activeChatPartner && data.reader_id === activeChatPartner.id) {
        document.querySelectorAll('.msg-row.mine .msg-meta').forEach((el) => {
          if (!el.textContent.includes('Seen')) el.textContent += ' · Seen';
        });
      } else if (data.type === 'chat:unsent' && data.message_id) {
        handleUnsentChatMessage(data.message_id);
      }
    });

    ws.addEventListener('close', () => {
      ws = null;
      if (token) {
        clearTimeout(wsRetryTimer);
        wsRetryTimer = setTimeout(connectWebSocket, 4000);
      }
    });
  }

  function startFallbackPolling() {
    clearInterval(pollFallbackTimer);
    pollFallbackTimer = setInterval(() => {
      if (!token) return;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        refreshUnreadCounts();
        if (!$('chatView').classList.contains('hidden')) {
          loadConversations();
          if (activeChatPartner) {
            api(`/messages/with/${activeChatPartner.id}?limit=20`).then((d) => {
              d.messages.forEach(appendChatBubble);
            }).catch(() => {});
          }
        }
      }
    }, 8000);
  }

  function disconnectWebSocket() {
    clearTimeout(wsRetryTimer);
    clearInterval(pollFallbackTimer);
    if (ws) {
      ws.close();
      ws = null;
    }
  }

  async function refreshUnreadCounts() {
    if (!token) return;
    try {
      const [notifs, msgs] = await Promise.all([
        api('/notifications'),
        api('/messages/unread-count'),
      ]);
      setBadge('notifBadge', notifs.unread_count);
      setBadge('chatBadge', msgs.unread_count);
      setBadge('mobileChatBadge', msgs.unread_count);
    } catch {}
  }

  // ---- Auth ----
  function updateAuthMode() {
    $('email').classList.toggle('hidden', !registerMode);
    $('email').required = registerMode;
    $('authTitle').textContent = registerMode ? 'Create an account' : 'Share your world';
    $('authSubtitle').textContent = registerMode
      ? 'Join the community and start sharing moments.'
      : 'Sign in to see photos, stories, profiles, and messages.';
    $('authSubmit').textContent = registerMode ? 'Create account' : 'Log in';
    $('switchCopy').textContent = registerMode ? 'Already have an account?' : "Don't have an account?";
    $('switchAuth').textContent = registerMode ? 'Log in' : 'Sign up';
  }

  $('switchAuth').addEventListener('click', () => {
    registerMode = !registerMode;
    updateAuthMode();
  });

  $('authForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = $('username').value.trim();
    const password = $('password').value;
    const submit = $('authSubmit');
    submit.disabled = true;
    try {
      if (registerMode) {
        await api('/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, email: $('email').value.trim(), password }),
        });
      }
      const data = await api('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password }),
      });
      token = data.access_token;
      localStorage.setItem('instacloud_token', token);
      localStorage.setItem('t', token);
      localStorage.setItem('instacloud_username', data.user?.username || username);
      await bootstrapApp();
      notify(`Welcome${registerMode ? ' to InstaCloud' : ' back'}, @${me.username}!`);
      registerMode = false;
      updateAuthMode();
    } catch (err) {
      notify(err.message, true);
    } finally {
      submit.disabled = false;
    }
  });

  function logout(msg = 'You have been logged out.') {
    token = '';
    me = null;
    activeChatPartner = null;
    localStorage.removeItem('instacloud_token');
    localStorage.removeItem('instacloud_username');
    localStorage.removeItem('t');
    disconnectWebSocket();
    setActiveView('authView');
    if (msg) notify(msg);
  }

  // ---- Rich Text (#hashtags & @mentions) ----
  function appendRichText(container, text) {
    if (!text) return;
    const parts = String(text).split(/(#\w+|@[a-zA-Z0-9._]{2,30})/g);
    for (const part of parts) {
      if (/^#\w+$/.test(part)) {
        const tagBtn = document.createElement('button');
        tagBtn.type = 'button';
        tagBtn.className = 'hashtag-btn';
        tagBtn.textContent = part;
        tagBtn.addEventListener('click', () => {
          closeModal('postModal');
          openTagFeed(part.slice(1));
        });
        container.append(tagBtn);
      } else if (/^@[a-zA-Z0-9._]{2,30}$/.test(part)) {
        const mentionBtn = document.createElement('button');
        mentionBtn.type = 'button';
        mentionBtn.className = 'mention-btn';
        mentionBtn.textContent = part;
        mentionBtn.addEventListener('click', () => {
          closeModal('postModal');
          openProfile(part.slice(1));
        });
        container.append(mentionBtn);
      } else if (part) {
        container.append(document.createTextNode(part));
      }
    }
  }

  function syncProfileGridTile(post) {
    document.querySelectorAll(`.grid-tile[data-post-id="${post.post_id}"] .grid-overlay`).forEach((ov) => {
      ov.textContent = `♥ ${post.likes_count || 0}   💬 ${post.comments_count || 0}`;
    });
  }

  // ---- Post Card Builder ----
  function makePost(post) {
    const article = document.createElement('article');
    article.className = 'post-card';
    article.dataset.postId = String(post.post_id);

    const header = document.createElement('div');
    header.className = 'post-header';
    const avatarBtn = document.createElement('button');
    avatarBtn.type = 'button';
    avatarBtn.className = 'avatar-btn';
    avatarBtn.append(makeAvatar(post.username, post.profile_pic_url, 'small'));
    avatarBtn.addEventListener('click', () => { closeModal('postModal'); openProfile(post.username); });

    const meta = document.createElement('div');
    meta.className = 'user-meta';
    const userBtn = document.createElement('button');
    userBtn.type = 'button';
    userBtn.className = 'username-link';
    userBtn.textContent = `@${post.username}`;
    userBtn.addEventListener('click', () => { closeModal('postModal'); openProfile(post.username); });
    const time = document.createElement('div');
    time.className = 'post-time';
    time.textContent = formatRelative(post.created_at);
    meta.append(userBtn, time);
    header.append(avatarBtn, meta);

    const caption = document.createElement('p');
    caption.className = 'caption';
    function renderCaption() {
      caption.replaceChildren();
      const capAuthor = document.createElement('button');
      capAuthor.type = 'button';
      capAuthor.className = 'username-link';
      capAuthor.textContent = `@${post.username}`;
      capAuthor.addEventListener('click', () => { closeModal('postModal'); openProfile(post.username); });
      caption.append(capAuthor);
      if (post.caption) {
        caption.append(document.createTextNode(' '));
        appendRichText(caption, post.caption);
      }
    }
    renderCaption();

    if (me && post.user_id === me.id) {
      const ownerActions = document.createElement('div');
      ownerActions.className = 'post-owner-actions';

      const editBtn = document.createElement('button');
      editBtn.className = 'text-btn';
      editBtn.type = 'button';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => {
        editingPostTarget = { post, onUpdate: (updated) => {
          post.caption = updated.caption;
          document.querySelectorAll(`.post-card[data-post-id="${post.post_id}"] .caption`).forEach((capEl) => {
            capEl.replaceChildren();
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'username-link';
            b.textContent = `@${post.username}`;
            b.addEventListener('click', () => { closeModal('postModal'); openProfile(post.username); });
            capEl.append(b);
            if (updated.caption) {
              capEl.append(document.createTextNode(' '));
              appendRichText(capEl, updated.caption);
            }
          });
        }};
        $('editPostCaptionInput').value = post.caption || '';
        $('editPostModal').classList.remove('hidden');
        $('editPostCaptionInput').focus();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'text-btn danger';
      delBtn.type = 'button';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', async () => {
        if (!confirm('Delete this post?')) return;
        try {
          await api(`/posts/${post.post_id}`, { method: 'DELETE' });
          document.querySelectorAll(`.post-card[data-post-id="${post.post_id}"]`).forEach((el) => el.remove());
          document.querySelectorAll(`.grid-tile[data-post-id="${post.post_id}"]`).forEach((el) => el.remove());
          notify('Post deleted.');
          if (!$('postModal').classList.contains('hidden')) closeModal('postModal');
        } catch (err) {
          notify(err.message, true);
        }
      });

      ownerActions.append(editBtn, delBtn);
      header.append(ownerActions);
    }

    const imageWrap = document.createElement('div');
    imageWrap.className = 'post-image-wrap';
    const img = document.createElement('img');
    img.className = 'post-image';
    img.src = post.image_url;
    img.alt = post.caption ? `Photo by ${post.username}: ${post.caption}` : `Photo by ${post.username}`;
    img.loading = 'lazy';
    img.addEventListener('error', () => {
      imageWrap.textContent = 'This image could not be loaded.';
      imageWrap.style.padding = '40px';
    });
    const burst = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    burst.setAttribute('viewBox', '0 0 24 24');
    burst.setAttribute('class', 'heart-burst');
    burst.innerHTML = SVG.heart;
    imageWrap.append(img, burst);

    const body = document.createElement('div');
    body.className = 'post-body';
    const actions = document.createElement('div');
    actions.className = 'post-actions';

    const likeBtn = document.createElement('button');
    likeBtn.className = `post-action like-btn${post.liked_by_me ? ' liked' : ''}`;
    likeBtn.type = 'button';
    likeBtn.innerHTML = `${iconSvg('heart')}<span>${post.liked_by_me ? 'Liked' : 'Like'}</span>`;

    const commentsBtn = document.createElement('button');
    commentsBtn.className = 'post-action';
    commentsBtn.type = 'button';
    commentsBtn.innerHTML = `${iconSvg('comment')}<span>${post.comments_count || 0}</span>`;

    const shareBtn = document.createElement('button');
    shareBtn.className = 'post-action';
    shareBtn.type = 'button';
    shareBtn.title = 'Copy link or send in chat';
    shareBtn.innerHTML = iconSvg('send');

    const saveBtn = document.createElement('button');
    saveBtn.className = `post-action bookmark${post.saved_by_me ? ' saved' : ''}`;
    saveBtn.type = 'button';
    saveBtn.setAttribute('aria-label', 'Save post');
    saveBtn.innerHTML = iconSvg('bookmark');

    actions.append(likeBtn, commentsBtn, shareBtn, saveBtn);

    const likesLine = document.createElement('p');
    likesLine.className = 'likes-line';
    likesLine.textContent = `${Number(post.likes_count || 0).toLocaleString()} likes`;

    const commentsToggle = document.createElement('button');
    commentsToggle.className = 'comments-toggle';
    commentsToggle.type = 'button';
    commentsToggle.textContent = post.comments_count
      ? `View all ${post.comments_count} comments`
      : 'Add a comment';

    const commentsList = document.createElement('div');
    commentsList.className = 'comment-list hidden';
    const form = document.createElement('form');
    form.className = 'comment-form hidden';
    const input = document.createElement('input');
    input.className = 'comment-input';
    input.maxLength = 500;
    input.placeholder = 'Add a comment… (supports @mentions)';
    const submitComment = document.createElement('button');
    submitComment.type = 'submit';
    submitComment.textContent = 'Post';
    form.append(input, submitComment);

    let commentsLoaded = false;
    async function loadComments(forceOpen = false) {
      if (commentsLoaded && !forceOpen) {
        commentsList.classList.toggle('hidden');
        form.classList.toggle('hidden');
        return;
      }
      try {
        const list = await api(`/posts/${post.post_id}/comments`);
        commentsList.replaceChildren();
        if (!list.length) {
          const empty = document.createElement('span');
          empty.className = 'muted';
          empty.textContent = 'No comments yet. Start the conversation.';
          commentsList.append(empty);
        }
        for (const item of list) {
          const row = document.createElement('div');
          row.className = 'comment';
          const authorBtn = document.createElement('button');
          authorBtn.type = 'button';
          authorBtn.className = 'username-link';
          authorBtn.textContent = `@${item.username}`;
          authorBtn.addEventListener('click', () => { closeModal('postModal'); openProfile(item.username); });
          const span = document.createElement('span');
          span.className = 'comment-text';
          appendRichText(span, item.text);
          row.append(authorBtn, span);

          if (me && (item.user_id === me.id || post.user_id === me.id)) {
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'comment-del';
            del.textContent = '×';
            del.title = 'Delete comment';
            del.addEventListener('click', async () => {
              try {
                await api(`/comments/${item.comment_id}`, { method: 'DELETE' });
                post.comments_count = Math.max(0, (post.comments_count || 1) - 1);
                commentsBtn.querySelector('span').textContent = String(post.comments_count);
                syncProfileGridTile(post);
                await loadComments(true);
              } catch (err) {
                notify(err.message, true);
              }
            });
            row.append(del);
          }
          commentsList.append(row);
        }
        commentsLoaded = true;
        commentsList.classList.remove('hidden');
        form.classList.remove('hidden');
        commentsToggle.textContent = 'Hide comments';
      } catch (err) {
        notify(err.message, true);
      }
    }

    async function toggleLike(forceLikeOnly = false) {
      if (forceLikeOnly && post.liked_by_me) return;
      likeBtn.disabled = true;
      try {
        const result = await api(`/posts/${post.post_id}/like`, { method: 'POST' });
        post.liked_by_me = result.liked;
        post.likes_count = result.likes_count;
        likesLine.textContent = `${Number(result.likes_count || 0).toLocaleString()} likes`;
        likeBtn.classList.toggle('liked', result.liked);
        likeBtn.querySelector('span').textContent = result.liked ? 'Liked' : 'Like';
        syncProfileGridTile(post);
      } catch (err) {
        notify(err.message, true);
      } finally {
        likeBtn.disabled = false;
      }
    }

    imageWrap.addEventListener('dblclick', () => {
      burst.classList.add('pop');
      setTimeout(() => burst.classList.remove('pop'), 550);
      toggleLike(true);
    });
    likeBtn.addEventListener('click', () => toggleLike(false));

    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        const res = await api(`/posts/${post.post_id}/save`, { method: 'POST' });
        post.saved_by_me = res.saved;
        saveBtn.classList.toggle('saved', res.saved);
        notify(res.saved ? 'Post saved to bookmarks.' : 'Removed from saved posts.');
      } catch (err) {
        notify(err.message, true);
      } finally {
        saveBtn.disabled = false;
      }
    });

    shareBtn.addEventListener('click', () => openSharePostModal(post));
    commentsToggle.addEventListener('click', () => loadComments(false));
    commentsBtn.addEventListener('click', () => loadComments(false));

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      submitComment.disabled = true;
      try {
        await api(`/posts/${post.post_id}/comments`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text }),
        });
        input.value = '';
        post.comments_count = (post.comments_count || 0) + 1;
        commentsBtn.querySelector('span').textContent = String(post.comments_count);
        syncProfileGridTile(post);
        await loadComments(true);
      } catch (err) {
        notify(err.message, true);
      } finally {
        submitComment.disabled = false;
      }
    });

    body.append(actions, likesLine, caption, commentsToggle, commentsList, form);
    article.append(header, imageWrap, body);
    return article;
  }

  // ---- Stories & Feed ----
  async function loadStories() {
    const bar = $('storiesBar');
    bar.replaceChildren();

    const addBtn = document.createElement('button');
    addBtn.className = 'story';
    addBtn.type = 'button';
    const addRing = document.createElement('span');
    addRing.className = 'story-ring add-ring';
    const addInner = document.createElement('span');
    addInner.className = 'story-ring-inner';
    addInner.textContent = '+';
    addRing.append(addInner);
    const addLabel = document.createElement('span');
    addLabel.textContent = 'Your story';
    addBtn.append(addRing, addLabel);
    addBtn.addEventListener('click', () => openCreate('story'));
    bar.append(addBtn);

    try {
      storyGroups = await api('/stories');
      storyGroups.forEach((group, idx) => {
        const btn = document.createElement('button');
        btn.className = 'story';
        btn.type = 'button';
        const ring = document.createElement('span');
        const allViewed = !group.is_me && !group.has_unviewed;
        ring.className = `story-ring${allViewed ? ' viewed' : ''}`;
        const inner = document.createElement('span');
        inner.className = 'story-ring-inner';
        if (group.profile_pic_url) {
          const img = document.createElement('img');
          img.src = group.profile_pic_url;
          img.alt = group.username;
          inner.append(img);
        } else {
          inner.textContent = group.username.charAt(0).toUpperCase();
        }
        ring.append(inner);
        const name = document.createElement('span');
        name.textContent = group.is_me ? 'You' : group.username;
        btn.append(ring, name);
        btn.addEventListener('click', () => openStoryViewer(idx));
        bar.append(btn);
      });
    } catch {}
  }

  function renderEmptyFeed(titleText, descText, ctaText, onCta) {
    const feed = $('feed');
    feed.replaceChildren();
    const empty = document.createElement('section');
    empty.className = 'empty-state';
    const glyph = document.createElement('div');
    glyph.className = 'empty-icon';
    glyph.innerHTML = iconSvg('heart');
    const title = document.createElement('h2');
    title.textContent = titleText;
    const desc = document.createElement('p');
    desc.textContent = descText;
    empty.append(glyph, title, desc);
    if (ctaText && onCta) {
      const btn = document.createElement('button');
      btn.className = 'primary-btn';
      btn.type = 'button';
      btn.textContent = ctaText;
      btn.addEventListener('click', onCta);
      empty.append(btn);
    }
    feed.append(empty);
  }

  async function loadFeed(mode = feedMode, append = false) {
    feedMode = mode;
    if (!append) {
      feedOffset = 0;
      setActiveView('appView');
      setHashSilently(mode === 'following' ? '#following' : '#home');
      $('feedTabs').classList.remove('hidden');
      $('feedTitle').classList.add('hidden');
      $('clearFilterBtn').classList.add('hidden');
      $('tabDiscover').classList.toggle('active', mode === 'all');
      $('tabFollowing').classList.toggle('active', mode === 'following');
    }

    const feed = $('feed');
    feed.setAttribute('aria-busy', 'true');
    $('loadMoreFeedBtn').disabled = true;
    try {
      const reqs = [api(`/feed?mode=${mode}&limit=15&offset=${feedOffset}`)];
      if (!append) reqs.push(loadStories());
      const [data] = await Promise.all(reqs);

      if (!append) feed.replaceChildren();
      if (!append && (!data.posts || !data.posts.length)) {
        $('feedMoreWrap').classList.add('hidden');
        if (mode === 'following') {
          renderEmptyFeed(
            'No posts from people you follow yet',
            'Follow creators from Suggested profiles or switch to Discover to explore the community.',
            'Switch to Discover',
            () => loadFeed('all')
          );
        } else {
          renderEmptyFeed(
            'Your feed is waiting',
            'Share your first photo or check back when the community starts posting.',
            'Create your first post',
            () => openCreate('post')
          );
        }
      } else {
        data.posts.forEach((p) => feed.append(makePost(p)));
        feedOffset = data.next_offset ?? (feedOffset + data.posts.length);
        feedHasMore = Boolean(data.has_more);
        $('feedMoreWrap').classList.toggle('hidden', !feedHasMore);
      }
    } catch (err) {
      if (!append) renderEmptyFeed('Could not load feed', err.message, 'Try again', () => loadFeed(mode));
      else notify(err.message, true);
    } finally {
      feed.setAttribute('aria-busy', 'false');
      $('loadMoreFeedBtn').disabled = false;
    }
  }

  async function loadExplore(append = false) {
    if (!append) {
      exploreOffset = 0;
      exploreHasMore = false;
      exploreRequestId += 1;
      setActiveView('searchView');
      $('searchPageInput').value = '';
      $('searchPageResults').classList.add('hidden');
      $('exploreGrid').classList.remove('hidden');
      $('refreshExploreBtn').classList.remove('hidden');
      setHashSilently('#search');
      $('exploreGrid').replaceChildren();
    }

    const requestId = exploreRequestId;
    const grid = $('exploreGrid');
    grid.setAttribute('aria-busy', 'true');
    $('loadMoreExploreBtn').disabled = true;
    try {
      const data = await api(`/feed?mode=all&limit=30&offset=${exploreOffset}`);
      if (requestId !== exploreRequestId || location.hash !== '#search' || $('searchPageInput').value.trim()) return;

      if (!append) grid.replaceChildren();
      if (!append && !data.posts.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-state explore-empty';
        const title = document.createElement('h2');
        title.textContent = 'Nothing to explore yet';
        const description = document.createElement('p');
        description.textContent = 'New community posts will show up here.';
        empty.append(title, description);
        grid.append(empty);
        exploreHasMore = false;
        $('exploreMoreWrap').classList.add('hidden');
      } else {
        data.posts.forEach((post) => grid.append(makePostGridTile(post)));
        exploreOffset = data.next_offset ?? (exploreOffset + data.posts.length);
        exploreHasMore = Boolean(data.has_more);
        $('exploreMoreWrap').classList.toggle('hidden', !exploreHasMore);
      }
    } catch (err) {
      if (requestId !== exploreRequestId || location.hash !== '#search' || $('searchPageInput').value.trim()) return;
      if (append) {
        notify(err.message, true);
      } else {
        const empty = document.createElement('div');
        empty.className = 'empty-state explore-empty';
        const title = document.createElement('h2');
        title.textContent = 'Could not load Explore';
        const description = document.createElement('p');
        description.textContent = err.message;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'primary-btn';
        retry.textContent = 'Try again';
        retry.addEventListener('click', () => loadExplore());
        empty.append(title, description, retry);
        grid.replaceChildren(empty);
        exploreHasMore = false;
        $('exploreMoreWrap').classList.add('hidden');
      }
    } finally {
      if (requestId === exploreRequestId) {
        grid.setAttribute('aria-busy', 'false');
        $('loadMoreExploreBtn').disabled = false;
      }
    }
  }

  async function openTagFeed(tag) {
    const clean = String(tag || '').trim().replace(/^#/, '');
    if (!clean) return;
    setActiveView('appView');
    setHashSilently(`#tag/${encodeURIComponent(clean)}`);
    $('feedTabs').classList.add('hidden');
    $('feedTitle').classList.remove('hidden');
    $('feedTitle').textContent = `#${clean}`;
    $('clearFilterBtn').classList.remove('hidden');
    $('feedMoreWrap').classList.add('hidden');
    try {
      const posts = await api(`/posts/tag/${encodeURIComponent(clean)}`);
      $('feed').replaceChildren();
      if (!posts.length) {
        renderEmptyFeed(`No posts for #${clean}`, 'Try searching another hashtag or return to your feed.', 'Back to feed', () => loadFeed('all'));
      } else {
        posts.forEach((p) => $('feed').append(makePost(p)));
      }
    } catch (err) {
      notify(err.message, true);
    }
  }

  async function loadSuggestions() {
    const box = $('suggestions');
    try {
      const list = await api('/users/suggestions');
      box.replaceChildren();
      if (!list.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = 'You are following everyone in the community!';
        box.append(p);
        return;
      }
      list.slice(0, 5).forEach((u) => box.append(makeUserListRow(u)));
    } catch {}
  }

  function makeUserListRow(user, customAction = null) {
    const row = document.createElement('div');
    row.className = 'user-row';
    const avBtn = document.createElement('button');
    avBtn.type = 'button';
    avBtn.className = 'avatar-btn';
    avBtn.append(makeAvatar(user.username, user.profile_pic_url, 'small'));
    avBtn.addEventListener('click', () => {
      closeModal('listModal');
      openProfile(user.username);
    });

    const meta = document.createElement('div');
    meta.className = 'user-meta';
    const nameBtn = document.createElement('button');
    nameBtn.type = 'button';
    nameBtn.className = 'username-link';
    nameBtn.textContent = `@${user.username}`;
    nameBtn.addEventListener('click', () => {
      closeModal('listModal');
      openProfile(user.username);
    });
    const sub = document.createElement('div');
    sub.className = 'post-time';
    sub.textContent = user.bio || (typeof user.followers === 'number' ? `${user.followers} followers` : 'InstaCloud member');
    meta.append(nameBtn, sub);

    row.append(avBtn, meta);

    if (customAction) {
      row.append(customAction(user));
    } else if (me && user.id !== me.id) {
      const followBtn = document.createElement('button');
      followBtn.type = 'button';
      followBtn.className = 'text-btn';
      followBtn.textContent = user.is_following ? 'Following' : 'Follow';
      followBtn.addEventListener('click', async () => {
        followBtn.disabled = true;
        try {
          const res = await api(`/users/${user.id}/follow`, { method: 'POST' });
          user.is_following = res.following;
          followBtn.textContent = res.following ? 'Following' : 'Follow';
          loadSuggestions();
        } catch (err) {
          notify(err.message, true);
        } finally {
          followBtn.disabled = false;
        }
      });
      row.append(followBtn);
    }
    return row;
  }

  // ---- Profiles ----
  async function openProfile(username, savedTab = false) {
    if (!username) return;
    setActiveView('profileView');
    setHashSilently(`#user/${encodeURIComponent(username)}`);
    try {
      const data = await api(`/users/${encodeURIComponent(username)}`);
      currentProfileData = data;
      renderProfileHeader(data);
      $('profileSavedTab').classList.toggle('hidden', !data.is_me);
      if (savedTab && data.is_me) {
        document.querySelectorAll('.profile-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'saved'));
        const saved = await api('/posts/saved');
        renderProfileGrid(saved, true);
      } else {
        document.querySelectorAll('.profile-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === 'posts'));
        renderProfileGrid(data.items || [], false);
      }
    } catch (err) {
      notify(err.message, true);
    }
  }

  function renderProfileHeader(data) {
    const header = $('profileHeader');
    header.replaceChildren();

    const avWrap = document.createElement('div');
    avWrap.className = 'profile-avatar-wrap';
    avWrap.append(makeAvatar(data.username, data.profile_pic_url, 'xl'));

    const info = document.createElement('div');
    const titleRow = document.createElement('div');
    titleRow.className = 'profile-title-row';
    const h1 = document.createElement('h1');
    h1.className = 'profile-username';
    h1.textContent = `@${data.username}`;
    titleRow.append(h1);

    if (data.is_me) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'secondary-btn';
      editBtn.textContent = 'Edit profile';
      editBtn.addEventListener('click', openEditProfile);
      titleRow.append(editBtn);

      const logoutProfileBtn = document.createElement('button');
      logoutProfileBtn.type = 'button';
      logoutProfileBtn.className = 'secondary-btn';
      logoutProfileBtn.textContent = 'Log out';
      logoutProfileBtn.addEventListener('click', () => logout());
      titleRow.append(logoutProfileBtn);
    } else {
      const followBtn = document.createElement('button');
      followBtn.type = 'button';
      followBtn.className = data.is_following ? 'secondary-btn' : 'primary-btn';
      followBtn.textContent = data.is_following ? 'Following' : 'Follow';
      followBtn.addEventListener('click', async () => {
        followBtn.disabled = true;
        try {
          const res = await api(`/users/${data.id}/follow`, { method: 'POST' });
          data.is_following = res.following;
          data.followers += res.following ? 1 : -1;
          renderProfileHeader(data);
          loadSuggestions();
        } catch (err) {
          notify(err.message, true);
        } finally {
          followBtn.disabled = false;
        }
      });

      const msgBtn = document.createElement('button');
      msgBtn.type = 'button';
      msgBtn.className = 'secondary-btn';
      msgBtn.textContent = 'Message';
      msgBtn.addEventListener('click', () => openChatWithUser({
        id: data.id,
        username: data.username,
        profile_pic_url: data.profile_pic_url,
      }));
      titleRow.append(followBtn, msgBtn);
    }

    const stats = document.createElement('div');
    stats.className = 'profile-stats';
    const postsStat = document.createElement('span');
    postsStat.className = 'stat-btn';
    postsStat.innerHTML = `<strong>${data.posts}</strong> posts`;

    const followersBtn = document.createElement('button');
    followersBtn.type = 'button';
    followersBtn.className = 'stat-btn';
    followersBtn.innerHTML = `<strong>${data.followers}</strong> followers`;
    followersBtn.addEventListener('click', () => openFollowListModal(data.id, 'Followers', 'followers'));

    const followingBtn = document.createElement('button');
    followingBtn.type = 'button';
    followingBtn.className = 'stat-btn';
    followingBtn.innerHTML = `<strong>${data.following}</strong> following`;
    followingBtn.addEventListener('click', () => openFollowListModal(data.id, 'Following', 'following'));

    stats.append(postsStat, followersBtn, followingBtn);

    const bio = document.createElement('p');
    bio.className = 'profile-bio';
    bio.textContent = data.bio || (data.is_me ? 'Add a bio to tell people about yourself.' : '');

    info.append(titleRow, stats, bio);
    header.append(avWrap, info);
  }

  function makePostGridTile(post) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'grid-tile';
    tile.dataset.postId = String(post.post_id);
    const img = document.createElement('img');
    img.src = post.image_url;
    img.alt = post.caption || 'Post';
    img.loading = 'lazy';
    const overlay = document.createElement('div');
    overlay.className = 'grid-overlay';
    overlay.textContent = `♥ ${post.likes_count || 0}   💬 ${post.comments_count || 0}`;
    tile.append(img, overlay);
    tile.addEventListener('click', () => openPostDetailModal(post));
    return tile;
  }

  function renderProfileGrid(posts, isSavedTab) {
    const grid = $('profileGrid');
    grid.replaceChildren();
    if (!posts.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const h2 = document.createElement('h2');
      h2.textContent = isSavedTab ? 'No saved posts yet' : 'No posts yet';
      const p = document.createElement('p');
      p.textContent = isSavedTab
        ? 'Tap the bookmark icon on any post to save it here.'
        : 'Photos shared on this account will appear here.';
      empty.append(h2, p);
      grid.append(empty);
      return;
    }

    for (const post of posts) grid.append(makePostGridTile(post));
  }

  document.querySelectorAll('.profile-tab').forEach((tab) => {
    tab.addEventListener('click', async () => {
      document.querySelectorAll('.profile-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      if (tab.dataset.tab === 'saved') {
        try {
          const saved = await api('/posts/saved');
          renderProfileGrid(saved, true);
        } catch (err) {
          notify(err.message, true);
        }
      } else if (currentProfileData) {
        renderProfileGrid(currentProfileData.items || [], false);
      }
    });
  });

  async function openFollowListModal(userId, title, kind) {
    $('listModalTitle').textContent = title;
    const body = $('listModalBody');
    body.textContent = 'Loading...';
    $('listModal').classList.remove('hidden');
    try {
      const users = await api(`/users/${userId}/${kind}`);
      body.replaceChildren();
      if (!users.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = `No ${kind} yet.`;
        body.append(p);
      } else {
        users.forEach((u) => body.append(makeUserListRow(u)));
      }
    } catch (err) {
      body.textContent = err.message;
    }
  }

  function openEditProfile() {
    if (!me) return;
    $('bioInput').value = me.bio || '';
    $('currentPasswordInput').value = '';
    $('newPasswordInput').value = '';
    $('deletePasswordInput').value = '';
    renderAvatarContent($('editAvatarPreview'), me.username, me.profile_pic_url);
    $('editProfileModal').dataset.pendingAvatar = '';
    $('editProfileModal').dataset.removeAvatar = '';
    $('editProfileModal').classList.remove('hidden');
  }

  $('avatarFile').addEventListener('change', async () => {
    const file = $('avatarFile').files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return notify('Please choose an image file.', true);
    $('saveProfileBtn').disabled = true;
    try {
      const url = await uploadToCloudinary(file);
      $('editProfileModal').dataset.pendingAvatar = url;
      $('editProfileModal').dataset.removeAvatar = '';
      renderAvatarContent($('editAvatarPreview'), me.username, url);
      notify('Photo uploaded. Click Save profile to apply.');
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('saveProfileBtn').disabled = false;
      $('avatarFile').value = '';
    }
  });

  $('removeAvatarBtn').addEventListener('click', () => {
    $('editProfileModal').dataset.pendingAvatar = '';
    $('editProfileModal').dataset.removeAvatar = '1';
    renderAvatarContent($('editAvatarPreview'), me.username, '');
  });

  $('saveProfileBtn').addEventListener('click', async () => {
    const payload = { bio: $('bioInput').value.trim() };
    if ($('editProfileModal').dataset.removeAvatar === '1') {
      payload.profile_pic_url = '';
    } else if ($('editProfileModal').dataset.pendingAvatar) {
      payload.profile_pic_url = $('editProfileModal').dataset.pendingAvatar;
    }
    $('saveProfileBtn').disabled = true;
    try {
      const updated = await api('/users/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      me.bio = updated.bio;
      me.profile_pic_url = updated.profile_pic_url;
      updateMyHeaderUI();
      closeModal('editProfileModal');
      notify('Profile updated.');
      openProfile(me.username);
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('saveProfileBtn').disabled = false;
    }
  });

  $('changePasswordBtn').addEventListener('click', async () => {
    const current_password = $('currentPasswordInput').value;
    const new_password = $('newPasswordInput').value;
    if (!current_password || new_password.length < 6) {
      return notify('Enter your current password and a new password (min 6 chars).', true);
    }
    $('changePasswordBtn').disabled = true;
    try {
      await api('/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password, new_password }),
      });
      $('currentPasswordInput').value = '';
      $('newPasswordInput').value = '';
      notify('Password updated.');
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('changePasswordBtn').disabled = false;
    }
  });

  $('deleteAccountBtn').addEventListener('click', async () => {
    const password = $('deletePasswordInput').value;
    if (!password) return notify('Enter your password to confirm account deletion.', true);
    if (!confirm('Permanently delete your account, posts, and messages? This cannot be undone.')) return;
    $('deleteAccountBtn').disabled = true;
    try {
      await api('/users/me', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      closeModal('editProfileModal');
      logout('Your account has been deleted.');
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('deleteAccountBtn').disabled = false;
    }
  });

  // ---- Direct Messages / Chat ----
  async function openChatView(targetUser = null) {
    setActiveView('chatView');
    setHashSilently(targetUser ? `#chat/${targetUser.id}` : '#chat');
    await loadConversations();
    if (targetUser) {
      await openChatWithUser(targetUser);
    }
  }

  async function loadConversations() {
    const listEl = $('conversationList');
    try {
      const conversations = await api('/messages/conversations');
      listEl.replaceChildren();
      if (!conversations.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.style.padding = '16px';
        p.textContent = 'No conversations yet. Search a user above to start chatting!';
        listEl.append(p);
        return;
      }

      for (const conv of conversations) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `conv-item${activeChatPartner?.id === conv.user_id ? ' active' : ''}`;
        btn.append(makeAvatar(conv.username, conv.profile_pic_url, ''));

        const meta = document.createElement('div');
        meta.className = 'conv-meta';
        const top = document.createElement('div');
        top.className = 'conv-top';
        const name = document.createElement('strong');
        name.textContent = `@${conv.username}`;
        const time = document.createElement('span');
        time.className = 'post-time';
        time.textContent = formatRelative(conv.last_message_at);
        top.append(name, time);

        const preview = document.createElement('div');
        preview.className = 'conv-preview';
        preview.textContent = (conv.sender_id === me?.id ? 'You: ' : '') + conv.last_message;
        meta.append(top, preview);
        btn.append(meta);

        if (conv.unread_count > 0) {
          const badge = document.createElement('span');
          badge.className = 'conv-unread';
          badge.textContent = String(conv.unread_count);
          btn.append(badge);
        }

        btn.addEventListener('click', () => openChatWithUser({
          id: conv.user_id,
          username: conv.username,
          profile_pic_url: conv.profile_pic_url,
        }));
        listEl.append(btn);
      }
    } catch (err) {
      notify(err.message, true);
    }
  }

  function renderChatThreadHead(user) {
    const head = $('chatThreadHead');
    head.replaceChildren();
    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'secondary-btn';
    backBtn.textContent = '←';
    backBtn.style.padding = '5px 10px';
    backBtn.addEventListener('click', () => {
      $('chatView').classList.remove('thread-open');
      activeChatPartner = null;
      setHashSilently('#chat');
    });
    const avBtn = document.createElement('button');
    avBtn.type = 'button';
    avBtn.className = 'avatar-btn';
    avBtn.append(makeAvatar(user.username, user.profile_pic_url, 'small'));
    avBtn.addEventListener('click', () => openProfile(user.username));
    const titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'username-link';
    titleBtn.textContent = `@${user.username}`;
    titleBtn.addEventListener('click', () => openProfile(user.username));
    head.append(backBtn, avBtn, titleBtn);
  }

  async function openChatWithUser(user) {
    const requestId = ++chatOpenRequestId;
    setActiveView('chatView');
    setHashSilently(`#chat/${user.id}`);
    activeChatPartner = user;
    oldestChatMessageId = null;
    chatHasMore = false;
    $('chatView').classList.add('thread-open');
    $('chatEmptyState').classList.add('hidden');
    $('chatActivePane').classList.remove('hidden');
    $('chatTypingIndicator').classList.add('hidden');
    $('chatOlderWrap').classList.add('hidden');
    renderChatThreadHead(user);

    try {
      const data = await api(`/messages/with/${user.id}?limit=40`);
      if (
        requestId !== chatOpenRequestId ||
        activeChatPartner?.id !== user.id ||
        $('chatView').classList.contains('hidden')
      ) return;
      activeChatPartner = data.partner;
      renderChatThreadHead(data.partner);
      const box = $('chatMessages');
      box.replaceChildren();
      data.messages.forEach((m) => appendChatBubble(m, false));
      oldestChatMessageId = data.messages[0]?.message_id || null;
      chatHasMore = Boolean(data.has_more);
      $('chatOlderWrap').classList.toggle('hidden', !chatHasMore);
      box.scrollTop = box.scrollHeight;
      await Promise.all([loadConversations(), refreshUnreadCounts()]);
      $('chatInput').focus();
    } catch (err) {
      if (requestId === chatOpenRequestId) notify(err.message, true);
    }
  }

  $('loadOlderMsgsBtn').addEventListener('click', async () => {
    if (!activeChatPartner || !oldestChatMessageId) return;
    $('loadOlderMsgsBtn').disabled = true;
    const box = $('chatMessages');
    const prevHeight = box.scrollHeight;
    try {
      const data = await api(`/messages/with/${activeChatPartner.id}?limit=40&before=${oldestChatMessageId}`);
      if (data.messages.length) {
        const frag = document.createDocumentFragment();
        data.messages.forEach((m) => {
          const el = buildChatBubbleElement(m);
          if (!box.querySelector(`[data-msg-id="${m.message_id}"]`)) frag.append(el);
        });
        box.prepend(frag);
        oldestChatMessageId = data.messages[0].message_id;
        box.scrollTop = box.scrollHeight - prevHeight;
      }
      chatHasMore = Boolean(data.has_more);
      $('chatOlderWrap').classList.toggle('hidden', !chatHasMore);
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('loadOlderMsgsBtn').disabled = false;
    }
  });

  function buildChatBubbleElement(msg) {
    const mine = me && msg.sender_id === me.id;
    const row = document.createElement('div');
    row.className = `msg-row ${mine ? 'mine' : 'theirs'}`;
    row.dataset.msgId = msg.message_id;

    if (msg.media_url) {
      const img = document.createElement('img');
      img.className = 'msg-media';
      img.src = msg.media_url;
      img.alt = 'Shared photo';
      img.loading = 'lazy';
      row.append(img);
    }

    if (msg.shared_post) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'msg-shared-card';
      const img = document.createElement('img');
      img.src = msg.shared_post.image_url;
      img.alt = `Post by @${msg.shared_post.username}`;
      const info = document.createElement('div');
      info.className = 'msg-shared-info';
      const strong = document.createElement('strong');
      strong.textContent = `@${msg.shared_post.username}`;
      const cap = document.createElement('span');
      cap.textContent = msg.shared_post.caption || 'View post';
      info.append(strong, cap);
      card.append(img, info);
      card.addEventListener('click', async () => {
        try {
          const full = await api(`/posts/${msg.shared_post.post_id}`);
          openPostDetailModal(full);
        } catch (err) {
          notify(err.message, true);
        }
      });
      row.append(card);
    }

    if (msg.body) {
      const bubble = document.createElement('div');
      bubble.className = 'msg-bubble';
      bubble.textContent = msg.body;
      row.append(bubble);
    }

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = formatRelative(msg.created_at) + (mine && msg.is_read ? ' · Seen' : '');
    if (mine) {
      const unsendBtn = document.createElement('button');
      unsendBtn.type = 'button';
      unsendBtn.className = 'msg-unsend';
      unsendBtn.textContent = 'Unsend';
      unsendBtn.title = 'Unsend message';
      unsendBtn.addEventListener('click', async () => {
        if (!confirm('Unsend this message?')) return;
        unsendBtn.disabled = true;
        try {
          await api(`/messages/${msg.message_id}`, { method: 'DELETE' });
          handleUnsentChatMessage(msg.message_id);
        } catch (err) {
          notify(err.message, true);
          unsendBtn.disabled = false;
        }
      });
      meta.append(document.createTextNode(' · '), unsendBtn);
    }
    row.append(meta);
    return row;
  }

  function handleUnsentChatMessage(messageId) {
    const row = document.querySelector(`.msg-row[data-msg-id="${messageId}"]`);
    if (row) row.remove();
    if (!$('chatView').classList.contains('hidden')) loadConversations();
  }

  function appendChatBubble(msg, scroll = true) {
    const box = $('chatMessages');
    if (box.querySelector(`[data-msg-id="${msg.message_id}"]`)) return;
    box.append(buildChatBubbleElement(msg));
    if (scroll) box.scrollTop = box.scrollHeight;
  }

  function handleIncomingChatMessage(msg) {
    const isForActiveThread =
      activeChatPartner &&
      ((msg.sender_id === activeChatPartner.id && msg.recipient_id === me?.id) ||
        (msg.sender_id === me?.id && msg.recipient_id === activeChatPartner.id));

    if (isForActiveThread && !$('chatView').classList.contains('hidden')) {
      $('chatTypingIndicator').classList.add('hidden');
      appendChatBubble(msg);
      if (msg.sender_id === activeChatPartner.id) {
        api(`/messages/with/${activeChatPartner.id}/read`, { method: 'POST' }).catch(() => {});
      }
    } else if (msg.sender_id !== me?.id) {
      const preview = msg.body ? msg.body.slice(0, 60) : (msg.media_url ? 'sent a photo' : 'shared a post');
      notify(`@${msg.sender_username}: ${preview}`);
    }

    if (!$('chatView').classList.contains('hidden')) loadConversations();
    refreshUnreadCounts();
  }

  $('chatComposer').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!activeChatPartner) return;
    const body = $('chatInput').value.trim();
    if (!body) return;
    $('chatSendBtn').disabled = true;
    try {
      const msg = await api(`/messages/with/${activeChatPartner.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      $('chatInput').value = '';
      $('chatEmojiBar').classList.add('hidden');
      appendChatBubble(msg);
      loadConversations();
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('chatSendBtn').disabled = false;
      $('chatInput').focus();
    }
  });

  $('chatEmojiBtn').addEventListener('click', () => {
    $('chatEmojiBar').classList.toggle('hidden');
  });
  document.querySelectorAll('.emoji-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('chatInput').value += btn.textContent;
      $('chatInput').focus();
    });
  });

  $('chatPhotoBtn').addEventListener('click', () => $('chatPhotoInput').click());
  $('chatPhotoInput').addEventListener('change', async () => {
    const file = $('chatPhotoInput').files[0];
    if (!file || !activeChatPartner) return;
    if (!file.type.startsWith('image/')) {
      notify('Please choose an image file.', true);
      $('chatPhotoInput').value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      notify('Photo must be smaller than 10 MB.', true);
      $('chatPhotoInput').value = '';
      return;
    }
    $('chatPhotoBtn').disabled = true;
    $('chatPhotoBtn').setAttribute('aria-label', 'Uploading photo...');
    try {
      const mediaUrl = await uploadToCloudinary(file);
      const msg = await api(`/messages/with/${activeChatPartner.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ media_url: mediaUrl }),
      });
      appendChatBubble(msg);
      loadConversations();
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('chatPhotoBtn').disabled = false;
      $('chatPhotoBtn').setAttribute('aria-label', 'Send photo');
      $('chatPhotoInput').value = '';
    }
  });

  $('chatInput').addEventListener('input', () => {
    if (!ws || ws.readyState !== WebSocket.OPEN || !activeChatPartner) return;
    clearTimeout(typingSendTimer);
    ws.send(JSON.stringify({ type: 'chat:typing', to_user_id: activeChatPartner.id, is_typing: true }));
    typingSendTimer = setTimeout(() => {
      if (ws && ws.readyState === WebSocket.OPEN && activeChatPartner) {
        ws.send(JSON.stringify({ type: 'chat:typing', to_user_id: activeChatPartner.id, is_typing: false }));
      }
    }, 1500);
  });

  let chatSearchTimer = null;
  let chatSearchDismissed = false;
  let chatSearchRequest = 0;
  $('chatQuickSearch').addEventListener('input', () => {
    clearTimeout(chatSearchTimer);
    chatSearchDismissed = false;
    const q = $('chatQuickSearch').value.trim().replace(/^@/, '');
    const resBox = $('chatQuickResults');
    if (!q) {
      resBox.classList.add('hidden');
      resBox.replaceChildren();
      return;
    }
    const requestId = ++chatSearchRequest;
    chatSearchTimer = setTimeout(async () => {
      try {
        const users = await api(`/users/search?q=${encodeURIComponent(q)}`);
        if (chatSearchDismissed || requestId !== chatSearchRequest) return;
        resBox.replaceChildren();
        const others = users.filter((u) => !me || u.id !== me.id);
        if (!others.length) {
          resBox.classList.add('hidden');
          resBox.replaceChildren();
          return;
        }
        for (const u of others) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'search-item';
          item.append(makeAvatar(u.username, u.profile_pic_url, 'small'));
          const span = document.createElement('span');
          span.textContent = `@${u.username}`;
          item.append(span);
          item.addEventListener('click', () => {
            resBox.classList.add('hidden');
            $('chatQuickSearch').value = '';
            chatSearchDismissed = true;
            openChatWithUser(u);
          });
          resBox.append(item);
        }
        resBox.classList.remove('hidden');
      } catch {}
    }, 200);
  });

  $('chatQuickSearch').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      chatSearchDismissed = true;
      clearTimeout(chatSearchTimer);
      $('chatQuickResults').classList.add('hidden');
      $('chatQuickSearch').blur();
    } else if (event.key === 'Enter') {
      const firstResult = $('chatQuickResults').querySelector('.search-item');
      if (firstResult) {
        event.preventDefault();
        firstResult.click();
      }
    }
  });

  async function openSharePostModal(post) {
    $('listModalTitle').textContent = 'Share post';
    const body = $('listModalBody');
    body.replaceChildren();

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'secondary-btn';
    copyBtn.textContent = 'Copy post link';
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(`${location.origin}/#post-${post.post_id}`);
        notify('Post link copied.');
      } catch {
        notify('Could not copy link.', true);
      }
    });
    body.append(copyBtn);

    const heading = document.createElement('div');
    heading.className = 'muted';
    heading.style.marginTop = '8px';
    heading.textContent = 'Send to a conversation:';
    body.append(heading);
    $('listModal').classList.remove('hidden');

    try {
      const [convs, suggestions] = await Promise.all([
        api('/messages/conversations'),
        api('/users/suggestions'),
      ]);
      const targets = new Map();
      convs.forEach((c) => targets.set(c.user_id, { id: c.user_id, username: c.username, profile_pic_url: c.profile_pic_url }));
      suggestions.forEach((u) => { if (!targets.has(u.id)) targets.set(u.id, u); });

      for (const user of targets.values()) {
        body.append(
          makeUserListRow(user, (target) => {
            const sendBtn = document.createElement('button');
            sendBtn.type = 'button';
            sendBtn.className = 'primary-btn';
            sendBtn.textContent = 'Send';
            sendBtn.addEventListener('click', async () => {
              sendBtn.disabled = true;
              try {
                await api(`/messages/with/${target.id}`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ shared_post_id: post.post_id }),
                });
                sendBtn.textContent = 'Sent';
                notify(`Sent to @${target.username}`);
              } catch (err) {
                notify(err.message, true);
                sendBtn.disabled = false;
              }
            });
            return sendBtn;
          })
        );
      }
    } catch {}
  }

  // ---- Search Page (Users + Hashtags) ----
  function showSearchMessage(message) {
    const hint = document.createElement('p');
    hint.className = 'search-page-hint';
    hint.textContent = message;
    $('searchPageResults').replaceChildren(hint);
  }

  function searchPage(query) {
    clearTimeout(searchTimer);
    const requestId = ++searchRequestId;
    const raw = query.trim();
    const tag = raw.replace(/^[#@]/, '').trim();
    const results = $('searchPageResults');
    results.replaceChildren();
    if (!raw) {
      results.classList.add('hidden');
      $('exploreGrid').classList.remove('hidden');
      $('refreshExploreBtn').classList.remove('hidden');
      $('exploreMoreWrap').classList.toggle('hidden', !exploreHasMore);
      if (!$('exploreGrid').children.length) loadExplore();
      return;
    }

    results.classList.remove('hidden');
    $('exploreGrid').classList.add('hidden');
    $('exploreMoreWrap').classList.add('hidden');
    $('refreshExploreBtn').classList.add('hidden');
    if (!tag) {
      showSearchMessage('Search for people or hashtags');
      return;
    }

    const tagBtn = document.createElement('button');
    tagBtn.type = 'button';
    tagBtn.className = 'search-item search-page-result';
    tagBtn.textContent = `# Search hashtag #${tag}`;
    tagBtn.addEventListener('click', () => {
      closeSearch();
      openTagFeed(tag);
    });
    results.append(tagBtn);
    const loading = document.createElement('p');
    loading.className = 'search-page-hint';
    loading.textContent = 'Searching people...';
    results.append(loading);

    searchTimer = setTimeout(async () => {
      try {
        const users = await api(`/users/search?q=${encodeURIComponent(tag)}`);
        if (requestId !== searchRequestId) return;
        loading.remove();
        const others = users.filter((user) => !me || user.id !== me.id);
        if (!others.length) {
          const empty = document.createElement('p');
          empty.className = 'search-page-hint';
          empty.textContent = 'No accounts found.';
          results.append(empty);
          return;
        }
        for (const user of others) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'search-item search-page-result';
          item.append(makeAvatar(user.username, user.profile_pic_url, 'small'));
          const name = document.createElement('span');
          name.textContent = `@${user.username}`;
          item.append(name);
          item.addEventListener('click', () => {
            closeSearch();
            openProfile(user.username);
          });
          results.append(item);
        }
      } catch (err) {
        if (requestId !== searchRequestId) return;
        loading.textContent = 'Could not load results. Try again.';
        notify(err.message, true);
      }
    }, 180);
  }

  $('search').addEventListener('click', openSearchPage);
  $('search').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openSearchPage();
    }
  });
  $('searchPageInput').addEventListener('input', () => searchPage($('searchPageInput').value));
  $('searchPageInput').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const raw = $('searchPageInput').value.trim();
    if (!raw) return;
    closeSearch();
    if (raw.startsWith('@')) openProfile(raw.slice(1));
    else openTagFeed(raw.replace(/^#/, ''));
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('searchView').classList.contains('hidden')) {
      closeSearch();
      setHashSilently('#home');
      setActiveView('appView');
    }
  });

  document.addEventListener('click', (event) => {
    if (!$('chatQuickResults').contains(event.target) && event.target !== $('chatQuickSearch')) {
      chatSearchDismissed = true;
      chatSearchRequest += 1;
      clearTimeout(chatSearchTimer);
      $('chatQuickResults').classList.add('hidden');
    }
  });

  // ---- Notifications Modal ----
  async function openNotificationsModal() {
    const body = $('notifModalBody');
    body.textContent = 'Loading...';
    $('notifModal').classList.remove('hidden');
    try {
      const data = await api('/notifications');
      body.replaceChildren();
      if (!data.notifications.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = 'You are all caught up.';
        body.append(p);
      } else {
        for (const n of data.notifications) {
          const row = document.createElement('div');
          row.className = 'user-row';
          row.append(makeAvatar(n.actor_username, n.actor_profile_pic_url, 'small'));
          const meta = document.createElement('div');
          meta.className = 'user-meta';
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'username-link';
          btn.textContent = `@${n.actor_username}`;
          btn.addEventListener('click', () => {
            closeModal('notifModal');
            openProfile(n.actor_username);
          });
          const text = document.createElement('span');
          text.textContent = ` ${n.message} · ${formatRelative(n.created_at)}`;
          meta.append(btn, text);
          row.append(meta);
          if (n.post_id) {
            const viewBtn = document.createElement('button');
            viewBtn.type = 'button';
            viewBtn.className = 'text-btn';
            viewBtn.textContent = 'View';
            viewBtn.addEventListener('click', async () => {
              closeModal('notifModal');
              const post = await api(`/posts/${n.post_id}`);
              openPostDetailModal(post);
            });
            row.append(viewBtn);
          }
          body.append(row);
        }
      }
      if (data.unread_count > 0) {
        await api('/notifications/read', { method: 'POST' });
        setBadge('notifBadge', 0);
      }
    } catch (err) {
      body.textContent = err.message;
    }
  }

  // ---- Story Viewer ----
  function openStoryViewer(groupIdx) {
    activeStoryGroupIdx = groupIdx;
    activeStoryIdx = 0;
    $('storyModal').classList.remove('hidden');
    renderActiveStory();
  }

  function renderActiveStory() {
    clearTimeout(storyTimer);
    const group = storyGroups[activeStoryGroupIdx];
    if (!group || !group.stories[activeStoryIdx]) {
      closeStoryViewer();
      return;
    }
    const story = group.stories[activeStoryIdx];

    if (!group.is_me && !story.viewed_by_me) {
      story.viewed_by_me = true;
      api(`/stories/${story.story_id}/view`, { method: 'POST' }).catch(() => {});
      group.has_unviewed = group.stories.some((s) => !s.viewed_by_me);
    }

    const prog = $('storyProgressRow');
    prog.replaceChildren();
    group.stories.forEach((_s, idx) => {
      const bar = document.createElement('div');
      bar.className = `story-bar${idx < activeStoryIdx ? ' done' : ''}`;
      const fill = document.createElement('div');
      fill.className = 'story-bar-fill';
      if (idx === activeStoryIdx) {
        fill.style.transition = 'width 5s linear';
        requestAnimationFrame(() => { fill.style.width = '100%'; });
      }
      bar.append(fill);
      prog.append(bar);
    });

    const userEl = $('storyViewerUser');
    userEl.replaceChildren();
    userEl.append(makeAvatar(group.username, group.profile_pic_url, 'small'));
    const nameSpan = document.createElement('span');
    nameSpan.textContent = `@${group.username} · ${formatRelative(story.created_at)}`;
    userEl.append(nameSpan);

    $('deleteStoryBtn').classList.toggle('hidden', !group.is_me);
    $('storyViewsBtn').classList.toggle('hidden', !group.is_me);
    $('storyViewsBtn').textContent = `Seen by ${story.views_count || 0}`;
    $('storyReplyForm').classList.toggle('hidden', group.is_me);
    $('storyReplyInput').value = '';
    $('storyMedia').src = story.media_url;
    $('storyCaption').textContent = story.caption || '';
    $('storyCaption').classList.toggle('hidden', !story.caption);

    storyTimer = setTimeout(nextStory, 5200);
  }

  function nextStory() {
    const group = storyGroups[activeStoryGroupIdx];
    if (group && activeStoryIdx + 1 < group.stories.length) {
      activeStoryIdx++;
      renderActiveStory();
    } else if (activeStoryGroupIdx + 1 < storyGroups.length) {
      activeStoryGroupIdx++;
      activeStoryIdx = 0;
      renderActiveStory();
    } else {
      closeStoryViewer();
    }
  }

  function prevStory() {
    if (activeStoryIdx > 0) {
      activeStoryIdx--;
      renderActiveStory();
    } else if (activeStoryGroupIdx > 0) {
      activeStoryGroupIdx--;
      activeStoryIdx = Math.max(0, storyGroups[activeStoryGroupIdx].stories.length - 1);
      renderActiveStory();
    }
  }

  function closeStoryViewer() {
    clearTimeout(storyTimer);
    $('storyModal').classList.add('hidden');
    loadStories();
  }

  $('storyNextBtn').addEventListener('click', nextStory);
  $('storyPrevBtn').addEventListener('click', prevStory);
  $('closeStoryModal').addEventListener('click', closeStoryViewer);

  $('storyViewsBtn').addEventListener('click', async () => {
    clearTimeout(storyTimer);
    const story = storyGroups[activeStoryGroupIdx]?.stories[activeStoryIdx];
    if (!story) return;
    $('listModalTitle').textContent = 'Story viewers';
    const body = $('listModalBody');
    body.textContent = 'Loading...';
    $('listModal').classList.remove('hidden');
    try {
      const viewers = await api(`/stories/${story.story_id}/views`);
      body.replaceChildren();
      if (!viewers.length) {
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = 'No viewers yet.';
        body.append(p);
      } else {
        viewers.forEach((v) => body.append(makeUserListRow(v)));
      }
    } catch (err) {
      body.textContent = err.message;
    }
  });

  $('storyReplyForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const group = storyGroups[activeStoryGroupIdx];
    const story = group?.stories[activeStoryIdx];
    const text = $('storyReplyInput').value.trim();
    if (!group || !story || !text) return;
    try {
      await api(`/messages/with/${group.user_id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body: `Replied to your story: ${text}` }),
      });
      $('storyReplyInput').value = '';
      notify(`Reply sent to @${group.username}`);
    } catch (err) {
      notify(err.message, true);
    }
  });
  $('storyReplyInput').addEventListener('focus', () => clearTimeout(storyTimer));

  $('deleteStoryBtn').addEventListener('click', async () => {
    const story = storyGroups[activeStoryGroupIdx]?.stories[activeStoryIdx];
    if (!story) return;
    try {
      await api(`/stories/${story.story_id}`, { method: 'DELETE' });
      closeStoryViewer();
      notify('Story deleted.');
    } catch (err) {
      notify(err.message, true);
    }
  });

  // ---- Create & Edit Post Modals ----
  function setCreateKind(kind) {
    createKind = kind;
    $('kindPostBtn').classList.toggle('active', kind === 'post');
    $('kindStoryBtn').classList.toggle('active', kind === 'story');
    $('createTitle').textContent = kind === 'story' ? 'Add to your story' : 'Create a new post';
    $('modalShare').textContent = kind === 'story' ? 'Share story' : 'Share post';
    $('captionInput').placeholder = kind === 'story'
      ? 'Optional story caption (expires in 24 hours)...'
      : 'Write a caption... Add #hashtags or @mentions.';
  }

  function openCreate(kind = 'post') {
    setCreateKind(kind);
    $('createModal').classList.remove('hidden');
    $('photoFile').focus();
  }

  function closeCreate() {
    $('createModal').classList.add('hidden');
    $('photoFile').value = '';
    $('captionInput').value = '';
    $('photoPreview').classList.add('hidden');
    $('photoPreview').removeAttribute('src');
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
  }

  $('kindPostBtn').addEventListener('click', () => setCreateKind('post'));
  $('kindStoryBtn').addEventListener('click', () => setCreateKind('story'));
  $('photoFile').addEventListener('change', () => {
    const file = $('photoFile').files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      notify('Please choose an image file.', true);
      $('photoFile').value = '';
      return;
    }
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = URL.createObjectURL(file);
    $('photoPreview').src = previewObjectUrl;
    $('photoPreview').classList.remove('hidden');
  });

  async function publishCreate() {
    const file = $('photoFile').files[0];
    if (!file) return notify('Choose a photo before sharing.', true);
    if (file.size > 10 * 1024 * 1024) return notify('Image must be smaller than 10 MB.', true);
    $('modalShare').disabled = true;
    $('sharePostBtn').disabled = true;
    try {
      const secureUrl = await uploadToCloudinary(file);
      const caption = $('captionInput').value.trim();
      if (createKind === 'story') {
        await api('/stories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ media_url: secureUrl, caption }),
        });
        closeCreate();
        await loadStories();
        notify('Your 24h story is live!');
      } else {
        await api('/posts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image_url: secureUrl, caption }),
        });
        closeCreate();
        await loadFeed(feedMode);
        notify('Your post has been shared!');
      }
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('modalShare').disabled = false;
      $('sharePostBtn').disabled = false;
    }
  }

  $('savePostCaptionBtn').addEventListener('click', async () => {
    if (!editingPostTarget) return;
    const caption = $('editPostCaptionInput').value.trim();
    $('savePostCaptionBtn').disabled = true;
    try {
      const updated = await api(`/posts/${editingPostTarget.post.post_id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caption }),
      });
      editingPostTarget.onUpdate(updated);
      closeModal('editPostModal');
      notify('Caption updated.');
    } catch (err) {
      notify(err.message, true);
    } finally {
      $('savePostCaptionBtn').disabled = false;
      editingPostTarget = null;
    }
  });

  // ---- Modals & Navigation Helpers ----
  function openPostDetailModal(post) {
    const body = $('postModalBody');
    body.replaceChildren(makePost(post));
    $('postModal').classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  [
    ['closeModal', 'createModal', closeCreate],
    ['cancelPost', 'createModal', closeCreate],
    ['closeEditPost', 'editPostModal'],
    ['cancelEditPost', 'editPostModal'],
    ['closeEditProfile', 'editProfileModal'],
    ['closeListModal', 'listModal'],
    ['closeNotifModal', 'notifModal'],
    ['closePostModal', 'postModal'],
  ].forEach(([btnId, modalId, customFn]) => {
    $(btnId).addEventListener('click', () => (customFn ? customFn() : closeModal(modalId)));
  });

  ['createModal', 'editPostModal', 'editProfileModal', 'listModal', 'notifModal', 'postModal', 'storyModal'].forEach((id) => {
    $(id).addEventListener('click', (event) => {
      if (event.target === $(id)) {
        if (id === 'createModal') closeCreate();
        else if (id === 'storyModal') closeStoryViewer();
        else closeModal(id);
      }
    });
  });

  // ---- Wiring Events ----
  $('tabDiscover').addEventListener('click', () => loadFeed('all'));
  $('tabFollowing').addEventListener('click', () => loadFeed('following'));
  $('refreshBtn').addEventListener('click', () => loadFeed(feedMode));
  $('loadMoreFeedBtn').addEventListener('click', () => loadFeed(feedMode, true));
  $('clearFilterBtn').addEventListener('click', () => { $('search').value = ''; loadFeed('all'); });
  $('refreshSuggestions').addEventListener('click', loadSuggestions);

  $('brandHome').addEventListener('click', (e) => { e.preventDefault(); if (me) loadFeed('all'); });
  $('homeBtn').addEventListener('click', () => loadFeed(feedMode));
  $('mobileHome').addEventListener('click', () => { window.scrollTo({ top: 0, behavior: 'smooth' }); loadFeed(feedMode); });
  $('exploreBtn').addEventListener('click', () => loadExplore());
  $('footerExplore').addEventListener('click', (e) => { e.preventDefault(); loadExplore(); });
  $('refreshExploreBtn').addEventListener('click', () => loadExplore());
  $('loadMoreExploreBtn').addEventListener('click', () => loadExplore(true));

  $('createBtn').addEventListener('click', () => openCreate('post'));
  $('mobileCreate').addEventListener('click', () => openCreate('post'));
  $('modalShare').addEventListener('click', publishCreate);
  $('sharePostBtn').addEventListener('click', publishCreate);

  $('chatBtn').addEventListener('click', () => openChatView());
  $('mobileChat').addEventListener('click', () => openChatView());
  $('footerChat').addEventListener('click', (e) => { e.preventDefault(); openChatView(); });
  $('newChatBtn').addEventListener('click', () => $('chatQuickSearch').focus());
  $('emptyNewChatBtn').addEventListener('click', () => $('chatQuickSearch').focus());

  $('notificationBtn').addEventListener('click', openNotificationsModal);
  $('markNotifsReadBtn').addEventListener('click', async () => {
    await api('/notifications/read', { method: 'POST' });
    setBadge('notifBadge', 0);
    closeModal('notifModal');
  });

  $('profileBtn').addEventListener('click', () => me && openProfile(me.username));
  $('mobileProfile').addEventListener('click', () => me && openProfile(me.username));
  $('sideProfileTrigger').addEventListener('click', () => me && openProfile(me.username));
  $('sideUsernameBtn').addEventListener('click', () => me && openProfile(me.username));
  $('footerSaved').addEventListener('click', (e) => {
    e.preventDefault();
    if (me) openProfile(me.username, true);
  });

  $('logoutBtn').addEventListener('click', () => logout());
  $('mobileSearch').addEventListener('click', openSearchPage);

  // ---- Bootstrap & Hash Routing ----
  async function handleHashRoute() {
    if (!me) return;
    const hash = location.hash || '';
    if (hash.startsWith('#user/')) {
      await openProfile(decodeURIComponent(hash.slice(6)));
    } else if (hash === '#saved') {
      await openProfile(me.username, true);
    } else if (hash.startsWith('#tag/')) {
      await openTagFeed(decodeURIComponent(hash.slice(5)));
    } else if (hash.startsWith('#chat/')) {
      const uid = parseInt(hash.slice(6), 10);
      await openChatView(uid > 0 && uid !== me.id ? { id: uid, username: 'loading...', profile_pic_url: '' } : null);
    } else if (hash === '#chat') {
      await openChatView();
    } else if (hash === '#search') {
      await loadExplore();
      $('searchPageInput').focus();
    } else if (hash === '#explore') {
      await loadExplore();
    } else if (hash === '#following') {
      await loadFeed('following');
    } else if (hash.startsWith('#post-')) {
      const pid = parseInt(hash.slice(6), 10);
      await loadFeed('all');
      if (pid > 0) {
        try {
          const post = await api(`/posts/${pid}`);
          openPostDetailModal(post);
        } catch {}
      }
    } else {
      await loadFeed('all');
    }
  }

  window.addEventListener('hashchange', () => {
    if (!suppressHashChange) handleHashRoute();
  });

  async function bootstrapApp() {
    try {
      me = await api('/users/me');
      updateMyHeaderUI();
      connectWebSocket();
      startFallbackPolling();
      refreshUnreadCounts();
      loadSuggestions();
      await handleHashRoute();
    } catch (err) {
      if (err && err.status === 401) {
        logout('');
      } else {
        setActiveView('appView');
        renderEmptyFeed('Could not connect to server', err?.message || 'Network error', 'Retry', () => bootstrapApp());
      }
    } finally {
      document.documentElement.classList.remove('auth-checking');
    }
  }

  if (token) {
    bootstrapApp();
  } else {
    document.documentElement.classList.remove('auth-checking');
    setActiveView('authView');
  }
})();
