'use strict';

const SOCIAL_CALLBACK_URL = new URL('oauth-callback.html', window.location.href).href;
const SOCIAL_CONFIG = {
  instagram: {
    label: 'Instagram',
    authorize: 'https://www.instagram.com/oauth/authorize',
    scopes: 'instagram_business_basic',
    clientKey: SOCIAL_APP_IDS.instagram,
    callback: 'code',
  },
  tiktok: {
    label: 'TikTok',
    authorize: 'https://www.tiktok.com/v2/auth/authorize/',
    scopes: 'user.info.basic,video.list',
    clientKey: SOCIAL_APP_IDS.tiktok,
    callback: 'code',
  },
  pinterest: {
    label: 'Pinterest',
    authorize: 'https://www.pinterest.com/oauth/',
    scopes: 'boards:read,pins:read,user_accounts:read',
    clientKey: SOCIAL_APP_IDS.pinterest,
    callback: 'code',
  },
};

function bindSocialEvents() {
  const backdrop = qs('.social-modal-backdrop');
  if (!backdrop) return;

  qs('.social-connect-btn')?.addEventListener('click', openSocialModal);
  qs('.social-modal-close', backdrop).addEventListener('click', closeSocialModal);
  backdrop.addEventListener('click', function(event) {
    if (event.target === backdrop) closeSocialModal();
  });
  backdrop.addEventListener('keydown', function(event) {
    if (event.key === 'Escape') closeSocialModal();
  });
  qsa('.social-add-platform', backdrop).forEach(function(button) {
    button.addEventListener('click', async function() {
      const row = button.closest('.social-platform-row');
      const input = qs('.social-platform-url', row);
      let value = input.value.trim();
      if (!value) {
        input.focus();
        showToast('Hesap veya kanal adresini gir');
        return;
      }
      if (button.dataset.platform === 'youtube' && /^UC[a-zA-Z0-9_-]{20,}$/.test(value)) {
        value = 'https://www.youtube.com/feeds/videos.xml?channel_id=' + encodeURIComponent(value);
      }
      const before = state.feeds.length;
      await addFeed(value);
      if (state.feeds.length > before) {
        const feed = state.feeds[state.feeds.length - 1];
        feed.platform = button.dataset.platform;
        saveState();
        input.value = '';
        updateSocialConnectionRows();
      }
    });
  });
  qsa('.social-oauth-platform', backdrop).forEach(function(button) {
    button.addEventListener('click', function() { beginSocialOAuth(button.dataset.platform); });
  });
  window.addEventListener('message', handleSocialOAuthMessage);
  updateSocialConnectionRows();
}

function openSocialModal() {
  const backdrop = qs('.social-modal-backdrop');
  if (!backdrop) return;
  backdrop.hidden = false;
  const firstInput = qs('.social-platform-url', backdrop);
  if (firstInput) firstInput.focus();
  updateSocialConnectionRows();
}

function closeSocialModal() {
  const backdrop = qs('.social-modal-backdrop');
  if (backdrop) backdrop.hidden = true;
}

function updateSocialConnectionRows() {
  qsa('.social-platform-row').forEach(function(row) {
    const platform = row.dataset.platform;
    const feed = state.feeds.find(function(item) {
      return (item.provider || item.platform) === platform;
    });
    row.classList.toggle('connected', !!feed);
    const button = qs('.social-add-platform, .social-oauth-platform', row);
    if (button) {
      button.textContent = feed ? 'Bağlı' : (button.classList.contains('social-oauth-platform') ? 'Bağla' : 'Ekle');
      button.disabled = !!feed;
      button.setAttribute('aria-label', feed ? platform + ' hesabı bağlı' : platform + ' hesabını ekle');
    }
    const input = qs('.social-platform-url', row);
    if (input) input.disabled = !!feed;
  });
}

async function beginSocialOAuth(provider) {
  const config = SOCIAL_CONFIG[provider];
  if (!config || !config.clientKey) {
    showToast(config ? config.label + ' uygulama kimliği env.js içinde eksik' : 'Platform desteklenmiyor');
    return;
  }
  if (!CF_WORKER_URL) {
    showToast('Önce Cloudflare Worker bağlantısını yapılandır');
    return;
  }
  const client = getSupabaseClient();
  if (!client) {
    showToast('Sosyal hesap bağlantısı için Supabase oturumu gerekli');
    return;
  }

  const popup = window.open('about:blank', 'social-account-connect', 'popup,width=600,height=760');
  if (!popup) {
    showToast('Bağlantı penceresi açılamadı; açılır pencere iznini etkinleştir');
    return;
  }

  try {
    const stateToken = provider + '.' + randomUrlToken(24);
    const pending = { provider: provider, state: stateToken, createdAt: Date.now() };
    const params = new URLSearchParams({
      client_id: config.clientKey,
      redirect_uri: SOCIAL_CALLBACK_URL,
      response_type: 'code',
      scope: config.scopes,
      state: stateToken,
    });

    if (provider === 'instagram') {
      params.set('enable_fb_login', '0');
      params.set('force_authentication', '1');
    }
    if (provider === 'tiktok') {
      const verifier = randomUrlToken(48);
      pending.verifier = verifier;
      params.set('client_key', config.clientKey);
      params.delete('client_id');
      params.set('code_challenge', await sha256UrlToken(verifier));
      params.set('code_challenge_method', 'S256');
    }

    sessionStorage.setItem('social_oauth_pending', JSON.stringify(pending));
    popup.location = config.authorize + '?' + params.toString();
  } catch (error) {
    popup.close();
    showToast('Bağlantı başlatılamadı: ' + error.message);
  }
}

async function handleSocialOAuthMessage(event) {
  if (event.origin !== window.location.origin || !event.data || event.data.type !== 'social-oauth-callback') return;
  let pending;
  try { pending = JSON.parse(sessionStorage.getItem('social_oauth_pending') || 'null'); } catch (_) {}
  if (!pending || pending.state !== event.data.state || pending.provider !== event.data.provider || Date.now() - pending.createdAt > 10 * 60 * 1000) {
    showToast('Hesap doğrulaması başarısız; bağlantıyı yeniden başlat');
    return;
  }
  sessionStorage.removeItem('social_oauth_pending');
  if (event.data.error || !event.data.code) {
    showToast('Hesap bağlantısı iptal edildi');
    return;
  }

  const provider = pending.provider;
  const sessionResult = await getSession();
  const session = sessionResult.data && sessionResult.data.session;
  if (!session || !session.access_token) {
    showToast('Oturum süresi doldu; yeniden giriş yap');
    return;
  }

  const button = qs('.social-oauth-platform[data-platform="' + CSS.escape(provider) + '"]');
  if (button) { button.disabled = true; button.textContent = 'Bağlanıyor…'; }
  try {
    const response = await fetch(CF_WORKER_URL + '/social/oauth/' + encodeURIComponent(provider) + '/exchange', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + session.access_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        code: event.data.code,
        redirect_uri: SOCIAL_CALLBACK_URL,
        code_verifier: pending.verifier || '',
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Hesap bağlanamadı');

    state.feeds = state.feeds.filter(function(feed) { return feed.provider !== provider; });
    state.feeds.push({
      id: 'social-' + provider,
      name: data.profile.name || SOCIAL_CONFIG[provider].label,
      url: data.profile.url,
      favicon: data.profile.avatar || null,
      provider: provider,
      platform: provider,
    });
    saveState();
    renderFeedList();
    updateSocialConnectionRows();
    showToast(SOCIAL_CONFIG[provider].label + ' hesabı bağlandı');
    refreshAll();
  } catch (error) {
    showToast(error.message || 'Hesap bağlanamadı');
  } finally {
    if (button) { button.disabled = false; button.textContent = 'Bağla'; }
  }
}

async function fetchSocialFeed(feed) {
  const client = getSupabaseClient();
  if (!client || !CF_WORKER_URL) throw new Error('Sosyal hesap servisi yapılandırılmamış');
  const sessionResult = await getSession();
  const session = sessionResult.data && sessionResult.data.session;
  if (!session || !session.access_token) throw new Error('Oturum süresi doldu');
  const response = await fetch(CF_WORKER_URL + '/social/feed?provider=' + encodeURIComponent(feed.provider), {
    headers: { 'Authorization': 'Bearer ' + session.access_token, 'Accept': 'application/json' },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Sosyal akış yüklenemedi');
  return data;
}

async function disconnectSocialProvider(provider) {
  if (!CF_WORKER_URL || !getSupabaseClient()) return;
  try {
    const sessionResult = await getSession();
    const session = sessionResult.data && sessionResult.data.session;
    if (!session || !session.access_token) return;
    await fetch(CF_WORKER_URL + '/social/connection?provider=' + encodeURIComponent(provider), {
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + session.access_token },
    });
  } catch (error) {
    console.warn('[social] Could not revoke provider connection:', error.message);
  }
}

function randomUrlToken(length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode.apply(null, bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256UrlToken(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return btoa(String.fromCharCode.apply(null, new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
