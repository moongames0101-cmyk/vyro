// Network settings for Live video (WebRTC).
//
// Two phones on mobile data usually can't send video straight to each other:
// mobile networks hide phones behind shared addresses. A relay (a TURN server)
// passes the video along when the direct route fails. Without one, Live works
// on most home Wi-Fi but often not between two phones out and about.
//
// Pick one way to add a relay on the online server (Render > Environment):
//
//  - Cloudflare (free for the first 1,000 GB a month):
//      CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN
//    The server swaps these for short-lived logins, so the key never reaches the app.
//
//  - Any other TURN service:
//      TURN_URLS (comma separated, e.g. turn:relay.example.com:3478,turns:relay.example.com:443)
//      TURN_USERNAME and TURN_CREDENTIAL

const STUN = { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] };
const CLOUDFLARE_TTL_SEC = 24 * 60 * 60;
const CACHE_MS = 12 * 60 * 60 * 1000;

let cached = null; // { at, iceServers }
let pending = null;

// Browsers block port 53, so drop those addresses rather than waiting for them to time out.
function usableUrls(urls) {
  const list = Array.isArray(urls) ? urls : [urls];
  return list.filter((u) => typeof u === 'string' && u && !/:53(\?|$)/.test(u));
}

function cleanServers(servers) {
  const list = Array.isArray(servers) ? servers : servers ? [servers] : [];
  const out = [];
  for (const s of list) {
    if (!s || typeof s !== 'object') continue;
    const urls = usableUrls(s.urls);
    if (!urls.length) continue;
    const entry = { urls };
    if (s.username) entry.username = String(s.username);
    if (s.credential) entry.credential = String(s.credential);
    out.push(entry);
  }
  return out;
}

function staticTurn(env) {
  const urls = String(env.TURN_URLS || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (!urls.length || !env.TURN_USERNAME || !env.TURN_CREDENTIAL) return [];
  return cleanServers([{ urls, username: env.TURN_USERNAME, credential: env.TURN_CREDENTIAL }]);
}

async function cloudflareTurn(env, fetchImpl) {
  const keyId = String(env.CLOUDFLARE_TURN_KEY_ID || '').trim();
  const token = String(env.CLOUDFLARE_TURN_API_TOKEN || '').trim();
  if (!keyId || !token || typeof fetchImpl !== 'function') return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchImpl(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: CLOUDFLARE_TTL_SEC }),
      signal: controller.signal
    });
    if (!res.ok) {
      console.warn(`Cloudflare TURN refused the key (${res.status}). Check CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN.`);
      return [];
    }
    const data = await res.json();
    return cleanServers(data.iceServers);
  } catch {
    console.warn('Could not reach Cloudflare TURN. Live falls back to direct connections for now.');
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function getIceServers({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  if (cached && now - cached.at < CACHE_MS) return cached.iceServers;
  if (pending) return pending;
  pending = (async () => {
    const relays = [...(await cloudflareTurn(env, fetchImpl)), ...staticTurn(env)];
    const iceServers = [STUN, ...relays];
    // Only keep a Cloudflare answer for a while; settings typed in by hand never expire.
    cached = { at: now, iceServers };
    if (!relays.length) cached.at = now - CACHE_MS + 5 * 60 * 1000; // try again in 5 minutes
    return iceServers;
  })();
  try {
    return await pending;
  } finally {
    pending = null;
  }
}

function resetIceCache() {
  cached = null;
  pending = null;
}

module.exports = { getIceServers, resetIceCache, cleanServers };
