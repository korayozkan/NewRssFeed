/**
 * Cloudflare Worker — RSS Proxy
 *
 * Kullanım: GET https://<worker>.workers.dev/rss?url=<encoded-rss-url>
 *
 * ── Rate Limiting ──────────────────────────────────────────────────────────
 * Cloudflare native Rate Limiting API kullanılır (wrangler.toml'da tanımlı).
 * In-memory Map değil — Cloudflare'in dağıtık altyapısı üzerinde çalışır.
 * Key: istemci IP — her IP için dakikada 60 istek limiti.
 * Referans: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
 *
 * ── Cache ──────────────────────────────────────────────────────────────────
 * Cache API (caches.default) + cf fetch options ile edge'de 15 dk cache.
 * Referans: https://developers.cloudflare.com/cache/how-to/cache-using-fetch/
 *
 * ── Deploy ─────────────────────────────────────────────────────────────────
 * 1. npm install -g wrangler
 * 2. wrangler login
 * 3. wrangler.toml içindeki name / account_id alanlarını doldurun.
 * 4. cloudflare-worker/ klasöründen: wrangler deploy
 * 5. Worker URL'sini env.js dosyasına yazın:
 *      window.ENV_CF_WORKER_URL = 'https://rss-proxy.yourname.workers.dev';
 */

const CACHE_TTL_SECONDS = 15 * 60; // 15 dakika

const CORS_HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization',
  'Access-Control-Max-Age':       '86400',
};

export default {
  /**
   * @param {Request}     request
   * @param {{ RSS_RATE_LIMITER: RateLimit }} env
   * @param {ExecutionContext} ctx
   */
  async fetch(request, env, ctx) {

    const requestUrl = new URL(request.url);
    if (requestUrl.pathname.startsWith('/social/')) {
      return handleSocialRequest(request, env);
    }

    // ── OPTIONS preflight ───────────────────────────────────────────────
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method !== 'GET') {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
    }

    // ── Native Rate Limiting ────────────────────────────────────────────
    // Key olarak istemci IP kullanılır; her Cloudflare lokasyonunda ayrı sayılır.
    // https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
    const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';

    const { success } = await env.RSS_RATE_LIMITER.limit({ key: clientIp });
    if (!success) {
      return new Response('Too Many Requests — rate limit exceeded', {
        status:  429,
        headers: { ...CORS_HEADERS, 'Retry-After': '60' },
      });
    }

    // ── Parametre kontrolü ──────────────────────────────────────────────
    const reqUrl  = new URL(request.url);
    const feedUrl = reqUrl.searchParams.get('url');

    if (!feedUrl) {
      return new Response('Missing ?url= parameter', { status: 400, headers: CORS_HEADERS });
    }

    let parsedFeedUrl;
    try {
      parsedFeedUrl = new URL(feedUrl);
      if (parsedFeedUrl.protocol !== 'http:' && parsedFeedUrl.protocol !== 'https:') {
        throw new Error('Invalid protocol');
      }
    } catch (_) {
      return new Response('Invalid URL', { status: 400, headers: CORS_HEADERS });
    }

    // ── Cache API — edge cache lookup ───────────────────────────────────
    // https://developers.cloudflare.com/cache/how-to/cache-using-fetch/
    const cache    = caches.default;
    const cacheKey = new Request(parsedFeedUrl.toString(), { method: 'GET' });

    const cachedResponse = await cache.match(cacheKey);
    if (cachedResponse) {
      const headers = new Headers(cachedResponse.headers);
      Object.entries(CORS_HEADERS).forEach(([k, v]) => headers.set(k, v));
      headers.set('X-Cache', 'HIT');
      return new Response(cachedResponse.body, {
        status:  cachedResponse.status,
        headers,
      });
    }

    // ── Cache MISS — origin fetch ───────────────────────────────────────
    // cf objesi Cloudflare edge cache'ini de devreye alır.
    // https://developers.cloudflare.com/cache/how-to/cache-using-fetch/#caching-html-resources
    let originResponse;
    try {
      originResponse = await fetch(parsedFeedUrl.toString(), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; NewRssFeed/1.0)',
          'Accept':     'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
        },
        cf: {
          cacheTtl:        CACHE_TTL_SECONDS,
          cacheEverything: true,
        },
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      return new Response('Upstream fetch failed: ' + err.message, {
        status:  502,
        headers: CORS_HEADERS,
      });
    }

    if (!originResponse.ok) {
      return new Response('Upstream returned ' + originResponse.status, {
        status:  502,
        headers: CORS_HEADERS,
      });
    }

    const contentType = originResponse.headers.get('Content-Type') || 'text/xml; charset=utf-8';
    const body        = await originResponse.text();

    // Cache'e yaz — ctx.waitUntil response'u bloklamaz
    // https://developers.cloudflare.com/workers/runtime-apis/context/#waituntil
    const responseToCache = new Response(body, {
      status:  200,
      headers: {
        'Content-Type':  contentType,
        'Cache-Control': 'public, max-age=' + CACHE_TTL_SECONDS,
      },
    });
    ctx.waitUntil(cache.put(cacheKey, responseToCache));

    return new Response(body, {
      status:  200,
      headers: {
        ...CORS_HEADERS,
        'Content-Type':  contentType,
        'X-Cache':       'MISS',
        'Cache-Control': 'public, max-age=' + CACHE_TTL_SECONDS,
      },
    });
  },
};

// ── Per-user social account connections ───────────────────────────────────
// Provider tokens stay server-side in Supabase; only service_role can read them.
const SOCIAL_PROVIDERS = new Set(['instagram', 'tiktok', 'pinterest']);

async function handleSocialRequest(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowedOrigins = (env.APP_ORIGINS || '').split(',').map(function(value) { return value.trim(); }).filter(Boolean);
  if (!allowedOrigins.includes(origin)) return socialJson({ error: 'Origin is not allowed' }, 403, origin);
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: socialHeaders(origin) });
  }

  const clientIp = request.headers.get('CF-Connecting-IP') || 'unknown';
  const rateLimit = await env.RSS_RATE_LIMITER.limit({ key: 'social:' + clientIp });
  if (!rateLimit.success) return socialJson({ error: 'Rate limit exceeded' }, 429, origin);

  const url = new URL(request.url);
  const exchange = url.pathname.match(/^\/social\/oauth\/(instagram|tiktok|pinterest)\/exchange$/);
  if (exchange && request.method === 'POST') {
    return exchangeSocialCode(request, env, origin, exchange[1]);
  }
  if (url.pathname === '/social/feed' && request.method === 'GET') {
    return readSocialFeed(request, env, origin, url.searchParams.get('provider'));
  }
  if (url.pathname === '/social/connection' && request.method === 'DELETE') {
    return deleteSocialConnection(request, env, origin, url.searchParams.get('provider'));
  }
  return socialJson({ error: 'Not found' }, 404, origin);
}

function socialHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
    'Cache-Control': 'no-store',
  };
}

function socialJson(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { ...socialHeaders(origin), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function requireSocialUser(request, env) {
  const authorization = request.headers.get('Authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Social account service is not configured');
  }
  const response = await fetch(env.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/user', {
    headers: { 'apikey': env.SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + match[1] },
  });
  if (!response.ok) throw new Error('Sign in to connect a social account');
  const user = await response.json();
  if (!user || !user.id) throw new Error('Invalid user session');
  return { id: user.id, accessToken: match[1] };
}

async function exchangeSocialCode(request, env, origin, provider) {
  try {
    const user = await requireSocialUser(request, env);
    if (!SOCIAL_PROVIDERS.has(provider)) return socialJson({ error: 'Unsupported provider' }, 400, origin);
    const input = await request.json();
    if (!input.code || input.redirect_uri !== env.SOCIAL_REDIRECT_URI) {
      return socialJson({ error: 'Invalid authorization callback' }, 400, origin);
    }

    const connection = await exchangeProviderToken(provider, input, env);
    const profile = await getSocialProfile(provider, connection.access_token, env);
    connection.profile = profile;
    connection.expires_at = new Date(Date.now() + (Number(connection.expires_in) || 3600) * 1000).toISOString();
    await saveSocialConnection(user.id, provider, connection, env);
    return socialJson({ profile }, 200, origin);
  } catch (error) {
    return socialJson({ error: error.message || 'Account connection failed' }, 400, origin);
  }
}

async function exchangeProviderToken(provider, input, env) {
  let response;
  if (provider === 'instagram') {
    response = await fetchForm('https://api.instagram.com/oauth/access_token', {
      client_id: env.INSTAGRAM_APP_ID,
      client_secret: env.INSTAGRAM_APP_SECRET,
      grant_type: 'authorization_code',
      redirect_uri: input.redirect_uri,
      code: input.code,
    });
    let token = response.access_token;
    try {
      const longLived = await fetchJson('https://graph.instagram.com/' + (env.META_GRAPH_VERSION || 'v26.0') + '/access_token?grant_type=ig_exchange_token&client_secret=' + encodeURIComponent(env.INSTAGRAM_APP_SECRET) + '&access_token=' + encodeURIComponent(token));
      token = longLived.access_token || token;
      response.expires_in = longLived.expires_in || response.expires_in;
    } catch (_) { /* A short-lived token can still be used; refresh will be retried later. */ }
    return { access_token: token, refresh_token: null, expires_in: response.expires_in || 3600 };
  }

  if (provider === 'tiktok') {
    response = await fetchForm('https://open.tiktokapis.com/v2/oauth/token/', {
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      code: input.code,
      grant_type: 'authorization_code',
      redirect_uri: input.redirect_uri,
      code_verifier: input.code_verifier,
    });
    response = response.data || response;
    if (!response.access_token) throw new Error('TikTok token exchange failed');
    return { access_token: response.access_token, refresh_token: response.refresh_token, expires_in: response.expires_in };
  }

  response = await fetchPinterestToken(env, {
    code: input.code,
    grant_type: 'authorization_code',
    redirect_uri: input.redirect_uri,
  });
  if (!response.access_token) throw new Error('Pinterest token exchange failed');
  return { access_token: response.access_token, refresh_token: response.refresh_token, expires_in: response.expires_in };
}

async function getSocialProfile(provider, accessToken, env) {
  let data;
  if (provider === 'instagram') {
    data = await fetchJson('https://graph.instagram.com/' + (env.META_GRAPH_VERSION || 'v26.0') + '/me?fields=id,username,account_type&access_token=' + encodeURIComponent(accessToken));
    if (!data.username) throw new Error('Instagram did not return a username');
    return { id: data.id, username: data.username, name: '@' + data.username, url: 'https://www.instagram.com/' + encodeURIComponent(data.username) + '/' };
  }
  if (provider === 'tiktok') {
    data = await fetchJson('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url,profile_deep_link', null, accessToken);
    const profile = data.data && data.data.user;
    if (!profile) throw new Error('TikTok did not return a profile');
    return { id: profile.open_id, username: profile.display_name, name: profile.display_name, url: profile.profile_deep_link || 'https://www.tiktok.com/' + encodeURIComponent(profile.display_name || '') + '/', avatar: profile.avatar_url || null };
  }
  data = await fetchJson('https://api.pinterest.com/v5/user_account', null, accessToken);
  if (!data.username) throw new Error('Pinterest did not return a username');
  return { id: data.username, username: data.username, name: data.username, url: 'https://www.pinterest.com/' + encodeURIComponent(data.username) + '/', avatar: data.profile_image || null };
}

async function readSocialFeed(request, env, origin, provider) {
  try {
    const user = await requireSocialUser(request, env);
    if (!SOCIAL_PROVIDERS.has(provider)) return socialJson({ error: 'Unsupported provider' }, 400, origin);
    let connection = await loadSocialConnection(user.id, provider, env);
    if (!connection) return socialJson({ error: 'This account is not connected' }, 404, origin);
    connection = await refreshSocialToken(user.id, provider, connection, env);
    const items = await getSocialItems(provider, connection.access_token, env);
    return socialJson({ status: 'ok', feed: { title: connection.profile.name }, items: items }, 200, origin);
  } catch (error) {
    return socialJson({ error: error.message || 'Could not load social feed' }, 400, origin);
  }
}

async function getSocialItems(provider, accessToken, env) {
  if (provider === 'instagram') {
    const fields = 'id,caption,media_type,media_url,permalink,thumbnail_url,timestamp,username';
    const data = await fetchJson('https://graph.instagram.com/' + (env.META_GRAPH_VERSION || 'v26.0') + '/me/media?fields=' + fields + '&limit=50', null, accessToken);
    return (data.data || []).map(function(item) {
      return { title: item.caption || 'Instagram gönderisi', link: item.permalink, pubDate: item.timestamp, description: item.caption || '', thumbnail: item.media_type === 'VIDEO' ? item.thumbnail_url : item.media_url };
    });
  }
  if (provider === 'tiktok') {
    const fields = 'id,title,video_description,cover_image_url,share_url,embed_link,create_time';
    const data = await fetchJson('https://open.tiktokapis.com/v2/video/list/?fields=' + fields, { max_count: 20 }, accessToken);
    return ((data.data && data.data.videos) || []).map(function(item) {
      return { title: item.title || item.video_description || 'TikTok videosu', link: item.share_url, pubDate: item.create_time ? new Date(item.create_time * 1000).toISOString() : '', description: item.video_description || '', thumbnail: item.cover_image_url, content: item.embed_link || '' };
    });
  }
  const data = await fetchJson('https://api.pinterest.com/v5/pins?page_size=50', null, accessToken);
  return (data.items || []).map(function(item) {
    const images = item.media && item.media.images;
    const image = images && ((images['600x'] && images['600x'].url) || (images['400x300'] && images['400x300'].url) || (images['150x150'] && images['150x150'].url));
    return { title: item.title || item.description || 'Pinterest pini', link: 'https://www.pinterest.com/pin/' + item.id + '/', pubDate: item.created_at || '', description: item.description || '', thumbnail: image };
  });
}

async function refreshSocialToken(userId, provider, connection, env) {
  if (!connection.expires_at || Date.parse(connection.expires_at) - Date.now() > 7 * 86400000) return connection;
  let tokens;
  if (provider === 'instagram') {
    tokens = await fetchJson('https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=' + encodeURIComponent(connection.access_token));
  } else if (provider === 'tiktok') {
    tokens = await fetchForm('https://open.tiktokapis.com/v2/oauth/token/', {
      client_key: env.TIKTOK_CLIENT_KEY,
      client_secret: env.TIKTOK_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: connection.refresh_token,
    });
    tokens = tokens.data || tokens;
  } else {
    tokens = await fetchPinterestToken(env, { grant_type: 'refresh_token', refresh_token: connection.refresh_token });
  }
  if (!tokens.access_token) throw new Error('Hesap erişimi yenilenemedi; hesabı yeniden bağla');
  connection.access_token = tokens.access_token;
  connection.refresh_token = tokens.refresh_token || connection.refresh_token;
  connection.expires_at = new Date(Date.now() + (Number(tokens.expires_in) || 3600) * 1000).toISOString();
  await saveSocialConnection(userId, provider, connection, env);
  return connection;
}

async function fetchPinterestToken(env, values) {
  const credentials = btoa(env.PINTEREST_APP_ID + ':' + env.PINTEREST_APP_SECRET);
  const body = new URLSearchParams(values);
  const response = await fetch('https://api.pinterest.com/v5/oauth/token', {
    method: 'POST',
    headers: { 'Authorization': 'Basic ' + credentials, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body,
  });
  return readJsonResponse(response);
}

async function fetchForm(url, values) {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(values) });
  return readJsonResponse(response);
}

async function fetchJson(url, body, accessToken) {
  const options = { headers: { 'Accept': 'application/json' } };
  if (accessToken) options.headers.Authorization = 'Bearer ' + accessToken;
  if (body) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  return readJsonResponse(await fetch(url, options));
}

async function readJsonResponse(response) {
  const data = await response.json();
  if (!response.ok || (data.error && data.error.code && data.error.code !== 'ok')) {
    throw new Error((data.error && (data.error.message || data.error_description)) || data.error_description || 'Provider request failed');
  }
  if (data.error && !data.access_token && !data.data) throw new Error(data.error.message || 'Provider request failed');
  return data;
}

async function loadSocialConnection(userId, provider, env) {
  const query = new URLSearchParams({ user_id: 'eq.' + userId, provider: 'eq.' + provider, select: '*' });
  const response = await fetch(supabaseRestUrl(env, 'social_connections?' + query.toString()), { headers: supabaseServiceHeaders(env) });
  const rows = await readJsonResponse(response);
  return rows[0] || null;
}

async function saveSocialConnection(userId, provider, connection, env) {
  const response = await fetch(supabaseRestUrl(env, 'social_connections?on_conflict=user_id,provider'), {
    method: 'POST',
    headers: { ...supabaseServiceHeaders(env), 'Content-Type': 'application/json', 'Prefer': 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      user_id: userId,
      provider: provider,
      access_token: connection.access_token,
      refresh_token: connection.refresh_token || null,
      expires_at: connection.expires_at || null,
      profile: connection.profile || {},
      updated_at: new Date().toISOString(),
    }),
  });
  if (!response.ok) throw new Error('Social account could not be saved');
}

async function deleteSocialConnection(request, env, origin, provider) {
  try {
    const user = await requireSocialUser(request, env);
    if (!SOCIAL_PROVIDERS.has(provider)) return socialJson({ error: 'Unsupported provider' }, 400, origin);
    const query = new URLSearchParams({ user_id: 'eq.' + user.id, provider: 'eq.' + provider });
    const response = await fetch(supabaseRestUrl(env, 'social_connections?' + query.toString()), {
      method: 'DELETE', headers: { ...supabaseServiceHeaders(env), 'Prefer': 'return=minimal' },
    });
    if (!response.ok) throw new Error('Social account could not be disconnected');
    return socialJson({ status: 'ok' }, 200, origin);
  } catch (error) {
    return socialJson({ error: error.message }, 400, origin);
  }
}

function supabaseRestUrl(env, path) {
  return env.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/' + path;
}

function supabaseServiceHeaders(env) {
  return { 'apikey': env.SUPABASE_SERVICE_ROLE_KEY, 'Authorization': 'Bearer ' + env.SUPABASE_SERVICE_ROLE_KEY };
}
