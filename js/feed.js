'use strict';

// ── CLOUDFLARE WORKER ÜZERİNDEN RSS FETCH ─────────────────────────────────
// Tüm feed istekleri env.js içinde tanımlanan CF Worker URL'sine gider.
// CF_WORKER_URL boşsa (local geliştirme ortamı) fetch işlemleri sessizce
// atlanır — kullanıcıya tek seferlik bir banner gösterilir.

/**
 * CF Worker URL'sinin tanımlı olup olmadığını döndürür.
 * @returns {boolean}
 */
function hasWorker() {
  return typeof CF_WORKER_URL !== 'undefined' && !!CF_WORKER_URL;
}

/**
 * CF Worker tanımlı değilse sayfada bir kere uyarı banner'ı gösterir.
 * (localStorage ile tekrar göstermeme özelliği var)
 */
function warnNoWorker() {
  if (sessionStorage.getItem('cf_warn_shown')) return;
  sessionStorage.setItem('cf_warn_shown', '1');
  showToast('env.js içinde CF_WORKER_URL tanımlı değil — feed yüklenemez.');
}

/**
 * CF Worker'a feed URL'sini göndererek ham içeriği döndürür.
 * Önce localStorage cache'i kontrol eder (15 dk TTL).
 * Worker tanımlı değilse null döner (sessizce atlanır).
 *
 * @param {object} feed — { id, name, url, favicon }
 * @returns {Promise<object|null>}
 */
async function fetchFeed(feed) {
  if (feed.provider) {
    const socialCacheKey = 'social:' + feed.provider + ':' + (state.user && state.user.id || 'local');
    const cachedSocialFeed = getCachedFeed(socialCacheKey);
    if (cachedSocialFeed) return cachedSocialFeed;
    const socialData = await fetchSocialFeed(feed);
    setCachedFeed(socialCacheKey, socialData);
    return socialData;
  }

  // CF Worker tanımlı değil — local ortamda sessizce atla
  if (!hasWorker()) {
    warnNoWorker();
    return null;
  }

  // localStorage cache kontrolü
  const cached = getCachedFeed(feed.url);
  if (cached) return cached;

  const workerUrl = CF_WORKER_URL + '/rss?url=' + encodeURIComponent(feed.url);

  let res;
  try {
    res = await fetch(workerUrl, {
      signal:  makeAbortSignal(15000),
      headers: { 'Accept': 'application/rss+xml, application/atom+xml, text/xml, */*' },
    });
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'Zaman aşımı' : 'Bağlantı hatası: ' + err.message);
  }

  if (!res.ok) {
    const msg = res.status === 429
      ? 'Çok fazla istek — lütfen biraz bekleyin'
      : 'Worker HTTP ' + res.status;
    throw new Error(msg);
  }

  const text = await res.text();
  if (!text || !text.trim()) throw new Error('Boş yanıt');

  const result = parseRawXml(text, feed);
  if (!result || !result.items || result.items.length === 0) {
    throw new Error('Feed içeriği okunamadı veya boş');
  }

  setCachedFeed(feed.url, result);
  return result;
}

// ── ABORT SIGNAL YARDIMCISI ────────────────────────────────────────────────
// AbortSignal.timeout modern tarayıcılarda desteklenir; olmayan için fallback.
function makeAbortSignal(ms) {
  try {
    return AbortSignal.timeout(ms);
  } catch (_) {
    const ctrl = new AbortController();
    setTimeout(function() { ctrl.abort(); }, ms);
    return ctrl.signal;
  }
}

// ── XML PARSE ─────────────────────────────────────────────────────────────
// Ham RSS veya Atom XML metnini standart bir veri nesnesine dönüştürür.
function parseRawXml(xmlText, feed) {
  if (!xmlText || xmlText.trim() === '') return null;
  try {
    const parser = new DOMParser();
    const doc    = parser.parseFromString(xmlText, 'text/xml');
    if (doc.querySelector('parseerror, parsererror')) return null;

    const isAtom = !!doc.querySelector('feed > entry, feed');
    const items  = [];

    if (isAtom) {
      // ── Atom formatı ──────────────────────────────────────────────────
      const t = doc.querySelector('feed > title');
      if (t) {
        try { if (feed.name === new URL(feed.url).hostname) feed.name = t.textContent.trim(); } catch (_) {}
      }
      doc.querySelectorAll('entry').forEach(function(entry) {
        const linkEl    = entry.querySelector('link[rel="alternate"]') || entry.querySelector('link');
        const link      = linkEl ? (linkEl.getAttribute('href') || linkEl.textContent.trim()) : '';
        const contentEl = entry.querySelector('content') || entry.querySelector('summary');

        // YouTube Atom feed: <yt:videoId> ve <media:group> <media:thumbnail>
        var ytVideoIdEl = entry.querySelector('videoId') || Array.from(entry.childNodes).find(function(n){ return n.localName === 'videoId'; });
        var mediaThumbnailEl = entry.querySelector('thumbnail') || entry.querySelector('[medium="image"]');
        var mediaContentEl  = entry.querySelector('[medium="video"], [medium="video/mp4"]');

        var enclosure = null;
        if (mediaContentEl) {
          var cUrl = mediaContentEl.getAttribute('url');
          if (cUrl) enclosure = { link: cUrl };
        }

        var thumbnail = mediaThumbnailEl
          ? (mediaThumbnailEl.getAttribute('url') || mediaThumbnailEl.getAttribute('src') || null)
          : null;

        items.push({
          title:       (entry.querySelector('title')   || {}).textContent || '',
          link,
          pubDate:     (entry.querySelector('published') || entry.querySelector('updated') || {}).textContent || '',
          description: contentEl ? contentEl.textContent : '',
          content:     contentEl ? contentEl.innerHTML   : '',
          enclosure,
          thumbnail,
        });
      });
    } else {
      // ── RSS formatı ───────────────────────────────────────────────────
      const t = doc.querySelector('channel > title');
      if (t) {
        try { if (feed.name === new URL(feed.url).hostname) feed.name = t.textContent.trim(); } catch (_) {}
      }
      doc.querySelectorAll('item').forEach(function(item) {
        const encEl   = item.querySelector('enclosure');
        const mediaEl = item.querySelector('thumbnail, [medium="image"]');
        // media:content ile video URL'si
        const mediaVideoEl = item.querySelector('[medium="video"], [medium="video/mp4"]') ||
                             Array.from(item.childNodes).find(function(n){ return n.localName === 'content' && n.getAttribute && (n.getAttribute('medium') || '').startsWith('video'); });
        const descEl  = item.querySelector('description');
        let contentEl = null;
        item.childNodes.forEach(function(n) { if (n.localName === 'encoded') contentEl = n; });

        var enclosure = null;
        if (encEl) {
          enclosure = { link: encEl.getAttribute('url') };
        } else if (mediaVideoEl) {
          var vUrl = mediaVideoEl.getAttribute('url');
          if (vUrl) enclosure = { link: vUrl };
        }

        items.push({
          title:       (item.querySelector('title') || {}).textContent || '',
          link:        (item.querySelector('link')  || {}).textContent || '',
          pubDate:     (item.querySelector('pubDate') || {}).textContent || '',
          description: descEl    ? descEl.textContent    : '',
          content:     contentEl ? contentEl.textContent : (descEl ? descEl.textContent : ''),
          enclosure,
          thumbnail:   mediaEl ? (mediaEl.getAttribute('url') || mediaEl.getAttribute('src')) : null,
        });
      });
    }

    if (items.length === 0) return null;
    return { status: 'ok', feed: { title: feed.name }, items };
  } catch (_) { return null; }
}

// ── YARDIMCI FONKSİYONLAR ─────────────────────────────────────────────────

function stripHtml(html) {
  return html ? html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim() : '';
}

function cleanDesc(raw) {
  const txt = stripHtml(raw);
  return txt.length > 200 ? txt.slice(0, 200) + '…' : txt;
}

function extractImage(item) {
  if (item.enclosure && item.enclosure.link) return item.enclosure.link;
  if (item.thumbnail) return item.thumbnail;
  const m = (item.description || item.content || '').match(/<img[^>]+src=["']([^"'>]+)["']/i);
  return m ? m[1] : null;
}

function getFavicon(feedUrl) {
  try {
    const domain = new URL(feedUrl).hostname;
    return 'https://favicon.im/' + domain + '?larger=true';
  } catch (_) { return ''; }
}

function detectTags(text) {
  const lower = text.toLowerCase();
  const found = [];
  SMART_CATEGORIES.forEach(function(cat) {
    for (let i = 0; i < cat.keywords.length; i++) {
      if (lower.indexOf(cat.keywords[i]) !== -1) { found.push(cat.label); break; }
    }
  });
  return found;
}

// ── FEED VERİSİNİ PARSE ET ────────────────────────────────────────────────
// Ham feed JSON'unu article nesnesine dönüştürür.
// 7 günden eski makaleler bu aşamada filtrelenir.
function parseFeedData(data, feed) {
  const items   = data.items || [];
  const favicon = getFavicon(feed.url);

  if (data.feed && data.feed.title) {
    try {
      if (feed.name === new URL(feed.url).hostname) feed.name = data.feed.title;
    } catch (_) {}
  }
  feed.favicon = favicon;

  const cutoff = Date.now() - SEVEN_DAYS;

  return items
    .filter(function(item) {
      if (!item.pubDate) return true;
      const d = new Date(item.pubDate);
      return !isNaN(d) ? d.getTime() >= cutoff : true;
    })
    .map(function(item) {
      const id       = feed.id + '::' + (item.link || item.title || '');
      const existing = state.articles.find(function(a) { return a.id === id; });
      const fullText = (item.title || '') + ' ' + stripHtml(item.description || item.content || '');
      return {
        id,
        feedId:   feed.id,
        feedName: feed.name,
        favicon,
        title:    (item.title && item.title.trim()) || '(Başlıksız)',
        desc:     cleanDesc(item.description || item.content),
        url:      item.link,
        date:     item.pubDate ? new Date(item.pubDate) : new Date(),
        image:    extractImage(item),
        content:  item.content || item.description || '',
        tags:     detectTags(fullText),
        read:     existing ? existing.read    : false,
        starred:  existing ? existing.starred : false,
      };
    });
}

// ── URL → RSS DÖNÜŞTÜRÜCÜ ─────────────────────────────────────────────────
// Kullanıcı herhangi bir platform URL'si yapıştırabilir; sistem RSS URL'sine çevirir.
// Desteklenen: YouTube, Reddit, GitHub, Medium, Substack, Twitch, Mastodon
function convertToRssUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch (_) { return rawUrl; }

  const host = url.hostname.replace(/^www\./, '');
  const path = url.pathname;

  // YouTube
  if (host === 'youtube.com' || host === 'youtu.be') {
    const channelId   = url.searchParams.get('channel_id');
    if (channelId)    return 'https://www.youtube.com/feeds/videos.xml?channel_id=' + channelId;
    const chanMatch   = path.match(/^\/channel\/(UC[\w-]+)/);
    if (chanMatch)    return 'https://www.youtube.com/feeds/videos.xml?channel_id=' + chanMatch[1];
    const handleMatch = path.match(/^\/@([\w.-]+)/);
    if (handleMatch)  return 'https://www.youtube.com/feeds/videos.xml?user=' + handleMatch[1];
    const userMatch   = path.match(/^\/user\/([\w.-]+)/);
    if (userMatch)    return 'https://www.youtube.com/feeds/videos.xml?user=' + userMatch[1];
    const playlistId  = url.searchParams.get('list');
    if (playlistId)   return 'https://www.youtube.com/feeds/videos.xml?playlist_id=' + playlistId;
    return rawUrl;
  }

  // Reddit
  if (host === 'reddit.com' || host === 'old.reddit.com') {
    const subMatch  = path.match(/^\/r\/([\w]+)/);
    const userMatch = path.match(/^\/u(?:ser)?\/([\w-]+)/);
    if (subMatch)  return 'https://www.reddit.com/r/'   + subMatch[1]  + '/.rss';
    if (userMatch) return 'https://www.reddit.com/user/' + userMatch[1] + '/.rss';
    return 'https://www.reddit.com/.rss';
  }

  // GitHub — releases atom feed
  if (host === 'github.com') {
    const parts = path.split('/').filter(Boolean);
    if (parts.length >= 2) return 'https://github.com/' + parts[0] + '/' + parts[1] + '/releases.atom';
    if (parts.length === 1) return 'https://github.com/' + parts[0] + '.atom';
    return rawUrl;
  }

  // Medium
  if (host === 'medium.com') {
    const tagMatch  = path.match(/^\/tag\/([\w-]+)/);
    const userMatch = path.match(/^\/@([\w.-]+)/);
    if (tagMatch)  return 'https://medium.com/feed/tag/'  + tagMatch[1];
    if (userMatch) return 'https://medium.com/feed/@' + userMatch[1];
    return 'https://medium.com/feed' + (path === '/' ? '' : path);
  }

  // Substack
  if (host.endsWith('.substack.com')) return 'https://' + host + '/feed';

  // Twitch — rssbridge üzerinden
  if (host === 'twitch.tv') {
    const chanMatch = path.match(/^\/([\w]+)/);
    if (chanMatch) return 'https://rssbridge.github.io/?action=display&bridge=Twitch&channel=' + chanMatch[1] + '&format=Atom';
    return rawUrl;
  }

  // Mastodon / Fediverse — instance.social/@user
  const mastoMatch = path.match(/^\/@([\w.-]+)$/);
  if (mastoMatch && !['youtube.com','reddit.com','github.com','medium.com'].includes(host)) {
    return url.origin + '/@' + mastoMatch[1] + '.rss';
  }

  return rawUrl;
}

function detectFeedPlatform(feedUrl) {
  try {
    const host = new URL(feedUrl).hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'youtube.com' || host === 'youtu.be') return 'youtube';
    if (host === 'instagram.com') return 'instagram';
    if (host === 'tiktok.com') return 'tiktok';
    if (host === 'medium.com') return 'medium';
    if (host === 'github.com') return 'github';
    if (host === 'reddit.com' || host === 'old.reddit.com') return 'reddit';
    if (host === 'pinterest.com' || host === 'pin.it') return 'pinterest';
  } catch (_) {}
  return '';
}

// ── FEED CRUD ──────────────────────────────────────────────────────────────

async function addFeed(rawUrl) {
  let url = rawUrl.trim();
  if (!url) return;
  if (!url.startsWith('http://') && !url.startsWith('https://')) url = 'https://' + url;
  try { new URL(url); } catch (_) { showToast('Geçersiz URL'); return; }

  url = convertToRssUrl(url);

  if (state.feeds.some(function(f) { return f.url === url; })) {
    showToast('Bu kaynak zaten mevcut');
    return;
  }

  const feed = { id: uid(), name: new URL(url).hostname, url, favicon: null, platform: detectFeedPlatform(url) };
  setLoading(true);
  try {
    const data = await fetchFeed(feed);
    if (!data) { setLoading(false); return; } // CF Worker yok — sessizce atla
    const newArticles = parseFeedData(data, feed);
    state.feeds.push(feed);
    newArticles.forEach(function(na) {
      if (!state.articles.find(function(a) { return a.id === na.id; })) state.articles.unshift(na);
    });
    state.articles.sort(function(a, b) { return new Date(b.date) - new Date(a.date); });
    saveState();
    renderFeedList();
    if (state.activeFeedId === 'home') { showHomepage(); renderHomepage(); }
    else if (state.activeFeedId === 'reels') { showReels(); renderReels(); }
    else { renderArticles(); }
    renderSmartTags();
    showToast('"' + feed.name + '" eklendi');
  } catch (err) {
    showToast('Akış yüklenemedi: ' + err.message);
  } finally {
    setLoading(false);
  }
}

function removeFeed(feedId) {
  var removedFeed = state.feeds.find(function(feed) { return feed.id === feedId; });
  if (removedFeed && removedFeed.provider) disconnectSocialProvider(removedFeed.provider);
  state.feeds    = state.feeds.filter(function(f) { return f.id !== feedId; });
  state.articles = state.articles.filter(function(a) { return a.feedId !== feedId; });
  if (state.activeFeedId === feedId) state.activeFeedId = 'home';
  saveState();
  renderFeedList();
  if (typeof updateSocialConnectionRows === 'function') updateSocialConnectionRows();
  if (state.activeFeedId === 'home') { showHomepage(); renderHomepage(); }
  else if (state.activeFeedId === 'reels') { showReels(); renderReels(); }
  else { renderArticles(); }
  renderSmartTags();
  updatePageTitle();
  showToast('Kaynak silindi');
}

// ── TÜMÜNÜ YENİLE ─────────────────────────────────────────────────────────
async function refreshAll() {
  if (state.loading) return;
  if (state.feeds.length === 0) {
    if (state.activeFeedId === 'home') {
      qs('.homepage-empty').hidden    = false;
      qs('.homepage-cards').innerHTML = '';
    } else {
      qs('.empty-state').hidden = false;
    }
    return;
  }

  setLoading(true);
  const btn = qs('.refresh-btn');
  btn.classList.add('spinning');

  // CF Worker tanımlı değilse yenileme atlanır
  if (!hasWorker()) {
    warnNoWorker();
    setLoading(false);
    btn.classList.remove('spinning');
    return;
  }

  const results = await Promise.allSettled(
    state.feeds.map(function(f) { return fetchFeed(f); })
  );

  results.forEach(function(res, i) {
    if (res.status === 'fulfilled') {
      parseFeedData(res.value, state.feeds[i]).forEach(function(na) {
        const idx = state.articles.findIndex(function(a) { return a.id === na.id; });
        if (idx === -1) {
          state.articles.unshift(na);
        } else {
          state.articles[idx] = Object.assign({}, na, {
            read:    state.articles[idx].read,
            starred: state.articles[idx].starred,
          });
        }
      });
    } else {
      showToast('"' + state.feeds[i].name + '" yüklenemedi');
    }
  });

  state.articles.sort(function(a, b) { return new Date(b.date) - new Date(a.date); });
  saveState();
  setLoading(false);
  btn.classList.remove('spinning');
  renderFeedList();
  if (state.activeFeedId === 'home') { showHomepage(); renderHomepage(); }
  else if (state.activeFeedId === 'reels') { showReels(); renderReels(); }
  else { renderArticles(); }
  renderSmartTags();
}

// ── EXPORT / IMPORT ────────────────────────────────────────────────────────

function exportFeeds() {
  if (state.feeds.length === 0) { showToast('Dışa aktarılacak kaynak yok'); return; }
  let opml = '<?xml version="1.0" encoding="UTF-8"?>\n<opml version="1.0">\n  <head><title>NewRssFeed</title></head>\n  <body>\n';
  state.feeds.forEach(function(feed) {
    opml += '    <outline type="rss" text="' + escHtml(feed.name) + '" xmlUrl="' + escHtml(feed.url) + '" />\n';
  });
  opml += '  </body>\n</opml>';
  const blob = new Blob([opml], { type: 'text/xml' });
  const a    = document.createElement('a');
  a.href     = URL.createObjectURL(blob);
  a.download = 'rss-kaynaklar.opml';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(a.href);
  showToast(state.feeds.length + ' kaynak dışa aktarıldı');
}

function importFeeds(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(e) {
    const text = e.target.result;
    let added  = 0;
    if (file.name.endsWith('.json')) {
      try {
        const parsed = JSON.parse(text);
        const list   = Array.isArray(parsed) ? parsed : (parsed.feeds || []);
        list.forEach(function(item) {
          const url = item.url || item.xmlUrl;
          if (url && !state.feeds.some(function(f) { return f.url === url; })) {
            state.feeds.push({ id: uid(), name: item.name || item.text || new URL(url).hostname, url, favicon: null });
            added++;
          }
        });
      } catch (_) { showToast('JSON dosyası okunamadı'); return; }
    } else {
      const parser = new DOMParser();
      const doc    = parser.parseFromString(text, 'text/xml');
      doc.querySelectorAll('outline[xmlUrl]').forEach(function(node) {
        const url = node.getAttribute('xmlUrl');
        if (url && !state.feeds.some(function(f) { return f.url === url; })) {
          state.feeds.push({ id: uid(), name: node.getAttribute('text') || new URL(url).hostname, url, favicon: null });
          added++;
        }
      });
    }
    if (!added) { showToast('Yeni kaynak bulunamadı'); return; }
    saveState();
    renderFeedList();
    showToast(added + ' kaynak eklendi, yükleniyor…');
    refreshAll();
  };
  reader.readAsText(file);
}
