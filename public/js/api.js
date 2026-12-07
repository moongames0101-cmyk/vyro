import { DEFAULT_SERVER_URL } from './config.js';

const STORAGE_TOKEN = 'vyro_token';
const STORAGE_SERVER = 'vyro_server_url';
const STORAGE_SAVED_ACCOUNTS = 'vyro_saved_accounts';
const STORAGE_MOVED_ONLINE = 'vyro_moved_to_online_server';

let apkMode = false;
let apkLocalIps = [];

export function getSavedAccounts() {
  try {
    const raw = localStorage.getItem(STORAGE_SAVED_ACCOUNTS);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveRememberedAccount(user, token) {
  if (!user || !user.id) return;
  try {
    const list = getSavedAccounts().filter((a) => a.id !== user.id);
    list.unshift({
      id: user.id,
      email: user.email,
      username: user.username,
      discriminator: user.discriminator,
      displayName: user.displayName,
      avatarType: user.avatarType,
      avatarConfig: user.avatarConfig,
      avatarUrl: user.avatarUrl,
      token: token || '',
      savedAt: Date.now()
    });
    localStorage.setItem(STORAGE_SAVED_ACCOUNTS, JSON.stringify(list.slice(0, 8)));
  } catch {}
}

export function removeSavedAccount(userId) {
  try {
    const list = getSavedAccounts().filter((a) => a.id !== userId);
    localStorage.setItem(STORAGE_SAVED_ACCOUNTS, JSON.stringify(list));
  } catch {}
}

export function isPrivateOrLocalHost(hostname) {
  if (!hostname) return false;
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  if (/^192\.168\.\d+\.\d+$/.test(h) || /^10\.\d+\.\d+\.\d+$/.test(h)) return true;
  const m172 = h.match(/^172\.(\d+)\.\d+\.\d+$/);
  if (m172) {
    const second = Number(m172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function normalizeServerUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { valid: true, url: '' };
  if (/\s/.test(trimmed)) return { valid: false, url: '' };

  let candidate = trimmed;
  const hadScheme = /^https?:\/\//i.test(candidate);
  if (!hadScheme) {
    const hostPart = candidate.split('/')[0];
    const hostOnly = hostPart.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    const proto = isPrivateOrLocalHost(hostOnly) || /^\d+\.\d+\.\d+\.\d+$/.test(hostOnly) ? 'http://' : 'https://';
    candidate = `${proto}${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (!parsed.hostname || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return { valid: false, url: '' };
    }
    const bareIpWithoutPort =
      !parsed.port &&
      !/:(\d+)$/.test(candidate.split('/')[2] || '') &&
      (/^\d+\.\d+\.\d+\.\d+$/.test(parsed.hostname) || parsed.hostname === 'localhost');
    const origin = bareIpWithoutPort ? `${parsed.protocol}//${parsed.hostname}:3847` : parsed.origin;
    return { valid: true, url: origin.replace(/\/+$/, '') };
  } catch {
    return { valid: false, url: '' };
  }
}

export function isLanUrl(url) {
  try {
    const host = new URL(url).hostname;
    return isPrivateOrLocalHost(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

// The server someone picked in settings, if any.
function getStoredServerUrl() {
  const stored = (localStorage.getItem(STORAGE_SERVER) || '').trim();
  if (!stored) return '';
  const { valid, url } = normalizeServerUrl(stored);
  return valid ? url : stored.replace(/\/+$/, '');
}

// The Windows and Android apps use the online server by default. The website
// keeps talking to the server it was opened from.
export function getDefaultServerUrl() {
  if (!DEFAULT_SERVER_URL) return '';
  if (!window.vyroDesktop && !apkMode) return '';
  return normalizeServerUrl(DEFAULT_SERVER_URL).url;
}

export function isUsingDefaultServer() {
  return !getStoredServerUrl() && !!getDefaultServerUrl();
}

export function getServerUrl() {
  return getStoredServerUrl() || getDefaultServerUrl();
}

// The first time an app opens with an online server available, a saved home
// Wi-Fi address is dropped so the app starts working away from home. It only
// happens once: someone can still pick their PC again in settings afterwards.
function moveOffHomeServerOnce() {
  if (!DEFAULT_SERVER_URL) return false;
  try {
    if (localStorage.getItem(STORAGE_MOVED_ONLINE)) return false;
    localStorage.setItem(STORAGE_MOVED_ONLINE, '1');
    const stored = getStoredServerUrl();
    if (!stored || !isLanUrl(stored)) return false;
    localStorage.removeItem(STORAGE_SERVER);
    return true;
  } catch {
    return false;
  }
}

async function syncServerUrlToApk(clean) {
  if (!apkMode) return;
  try {
    await fetch('/_apk/server-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: clean })
    });
  } catch {}
}

export function setServerUrl(url) {
  const { valid, url: clean } = normalizeServerUrl(url);
  // Picking the online server is the same as picking nothing, so the app keeps following the default.
  const next = valid && clean !== getDefaultServerUrl() ? clean : '';
  if (!next) localStorage.removeItem(STORAGE_SERVER);
  else localStorage.setItem(STORAGE_SERVER, next);
  syncServerUrlToApk(next);
  return next;
}

export async function saveServerUrl(url) {
  const { valid, url: clean } = normalizeServerUrl(url);
  if (!valid) {
    throw new Error('Invalid server URL. Example: 192.168.0.10:3847 or https://vyro.onrender.com');
  }
  const next = clean === getDefaultServerUrl() ? '' : clean;
  if (!next) localStorage.removeItem(STORAGE_SERVER);
  else localStorage.setItem(STORAGE_SERVER, next);
  await syncServerUrlToApk(next);
  return clean;
}

export function isApkMode() {
  return apkMode;
}

export function isApkUnconfigured() {
  return apkMode && !getServerUrl();
}

export function getApkLocalIps() {
  return apkLocalIps.slice();
}

export async function initApkEnvironment() {
  if (window.vyroDesktop) {
    apkMode = false;
    moveOffHomeServerOnce();
    return { isApk: false };
  }
  if (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') {
    apkMode = false;
    return { isApk: false };
  }
  try {
    const res = await fetch('/_apk/status', { cache: 'no-store' });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      apkMode = false;
      return { isApk: false };
    }
    const data = await res.json();
    if (data && data.isApk === true) {
      apkMode = true;
      apkLocalIps = Array.isArray(data.localIps) ? data.localIps : [];
      const localStored = getStoredServerUrl();
      const nativeStored = data.serverUrl ? normalizeServerUrl(data.serverUrl).url : '';
      if (!localStored && nativeStored) {
        localStorage.setItem(STORAGE_SERVER, nativeStored);
      } else if (localStored && !nativeStored) {
        await syncServerUrlToApk(localStored);
      }
      if (moveOffHomeServerOnce()) await syncServerUrlToApk('');
      return { isApk: true, serverUrl: getServerUrl(), localIps: apkLocalIps };
    }
  } catch {}
  apkMode = false;
  return { isApk: false };
}

export async function probeServerHealth(candidateUrl, timeoutMs = 2500) {
  const { valid, url } = normalizeServerUrl(candidateUrl);
  if (!valid || !url) {
    return { ok: false, error: 'Enter a valid VYRO server address first.' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const fetchUrl = apkMode ? '/api/health' : `${url}/api/health`;
    const headers = apkMode ? { 'X-Vyro-Target': url } : {};
    const res = await fetch(fetchUrl, { method: 'GET', headers, signal: controller.signal, cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (res.ok && data && data.ok && data.appName === 'VYRO') {
      return { ok: true, url, version: data.version || '', appName: data.appName };
    }
    return {
      ok: false,
      error: (data && data.error) || `Server responded (${res.status}), but it does not appear to be a VYRO server.`
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.name !== 'AbortError'
        ? `Could not reach VYRO server at ${url}.`
        : isLanUrl(url)
          ? `Timed out connecting to ${url}. Make sure your phone and PC are on the same Wi-Fi.`
          : `${url} is taking a while to answer. It may be waking up, so try again in a minute.`
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverLanServers() {
  if (!apkMode) return { found: [], localIps: [] };
  try {
    const res = await fetch('/_apk/discover', { cache: 'no-store' });
    if (!res.ok) return { found: [], localIps: apkLocalIps };
    const data = await res.json();
    if (Array.isArray(data.localIps)) apkLocalIps = data.localIps;
    return {
      found: Array.isArray(data.found) ? data.found : [],
      localIps: apkLocalIps
    };
  } catch {
    return { found: [], localIps: apkLocalIps };
  }
}

// The free online server goes to sleep when nobody has used it for a while, and
// the first request after that can take up to a minute. Keep asking until it
// answers. onSlow runs once if it is not quick, so the app can say why it waits.
export async function wakeServer(onSlow, maxWaitMs = 90000) {
  const url = getServerUrl();
  if (!url || isLanUrl(url)) return true;
  const started = Date.now();
  const slowTimer = setTimeout(() => onSlow?.(), 2500);
  try {
    while (Date.now() - started < maxWaitMs) {
      if (navigator.onLine === false) return false;
      const check = await probeServerHealth(url, 15000);
      if (check.ok) return true;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    return false;
  } finally {
    clearTimeout(slowTimer);
  }
}

export function getToken() {
  return localStorage.getItem(STORAGE_TOKEN) || '';
}

export function setToken(token) {
  if (!token) localStorage.removeItem(STORAGE_TOKEN);
  else localStorage.setItem(STORAGE_TOKEN, token);
}

export async function api(path, options = {}) {
  try {
    return await apiOnce(path, options);
  } catch (err) {
    // Render answers for a sleeping server itself, with a "loading" page. That
    // request never reached VYRO, so it is safe to wait for it and send it again.
    // Seen from the Windows app, that page arrives as a plain network error, so
    // the same goes for those, but only for requests that are safe to repeat:
    // loading things, and signing in or up (which ask for it).
    const method = String(options.method || 'GET').toUpperCase();
    const resendable =
      err.code === 'SERVER_WAKING' ||
      (err.code === 'SERVER_UNREACHABLE' && (method === 'GET' || options.retryWhenWaking));
    const base = getServerUrl();
    if (!resendable || options.targetUrl || options.noWakeRetry || !base || isLanUrl(base)) throw err;
    const awake = await wakeServer(options.onWaking, 75000);
    if (!awake) {
      err.message = 'VYRO online is taking too long to wake up. Check your internet connection and try again.';
      throw err;
    }
    return apiOnce(path, options);
  }
}

async function apiOnce(path, options = {}) {
  const base = options.targetUrl ? normalizeServerUrl(options.targetUrl).url : getServerUrl();
  if (apkMode && !base) {
    const err = new Error('No VYRO server connected yet. Tap Scan Wi-Fi or enter your VYRO server URL first.');
    err.code = 'NO_SERVER_CONFIGURED';
    err.status = 503;
    throw err;
  }

  const token = getToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (apkMode && base) {
    headers['X-Vyro-Target'] = base;
  }

  const targetUrl = apkMode ? path : `${base}${path}`;
  let res;
  try {
    res = await fetch(targetUrl, {
      ...options,
      headers,
      body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body
    });
  } catch (networkErr) {
    if (navigator.onLine === false) {
      const err = new Error("You're offline. Connect to Wi-Fi or mobile data and try again.");
      err.code = 'OFFLINE';
      err.cause = networkErr;
      throw err;
    }
    const err = new Error(
      !base
        ? 'Network connection failed. Check your server connection.'
        : isLanUrl(base)
          ? `Could not reach VYRO server (${base}). Check Wi-Fi or server status.`
          : 'Could not reach VYRO online. Check your internet connection and try again.'
    );
    err.code = 'SERVER_UNREACHABLE';
    err.cause = networkErr;
    throw err;
  }

  const isJson = (res.headers.get('content-type') || '').includes('json');
  if ([502, 503, 504].includes(res.status) && !isJson && base && !isLanUrl(base)) {
    const err = new Error('VYRO online is waking up. This can take up to a minute.');
    err.code = 'SERVER_WAKING';
    err.status = res.status;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let msg = data.error;
    if (!msg) {
      msg = res.status === 404
        ? 'VYRO API endpoint not found on this server (404). Verify the Server URL points to a running VYRO server.'
        : `Request failed (${res.status})`;
    }
    const err = new Error(msg);
    err.status = res.status;
    err.code = data.code || '';
    throw err;
  }
  return data;
}

// The live connection for messages, typing and calls. Phones lose it all the
// time: switching between Wi-Fi and mobile data, going into a tunnel, or the
// app sitting in the background. Often nothing tells the app the old
// connection is dead, so it checks every 20 seconds and reconnects as soon as
// the phone has a network again or the app comes back to the front.
const HEARTBEAT_MS = 15000;
const SILENCE_LIMIT_MS = 35000;
const OPEN_TIMEOUT_MS = 15000;

export class VyroWsClient {
  constructor(onEvent, onStatus) {
    this.onEvent = onEvent;
    this.onStatus = onStatus;
    this.ws = null;
    this.closedManually = false;
    this.reconnectMs = 1000;
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.openTimer = null;
    this.probeTimer = null;
    this.lastHeard = 0;
    this.listening = false;
    this.onNetwork = () => this.checkNow();
    this.onVisible = () => {
      if (document.visibilityState === 'visible') this.checkNow();
    };
  }

  connect() {
    const token = getToken();
    if (!token) return;
    const base = getServerUrl();
    if (apkMode && !base) return;
    this.closedManually = false;
    this.listen();
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.drop();

    let wsUrl;
    if (base) {
      wsUrl = base.replace(/^http/i, 'ws') + `/ws?token=${encodeURIComponent(token)}`;
    } else {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl = `${proto}//${location.host}/ws?token=${encodeURIComponent(token)}`;
    }

    let ws;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    this.lastHeard = Date.now();

    // A connection that never opens (no signal, or the server is still waking) is tried again.
    clearTimeout(this.openTimer);
    this.openTimer = setTimeout(() => {
      if (this.ws === ws && ws.readyState !== WebSocket.OPEN) {
        try { ws.close(); } catch {}
      }
    }, OPEN_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.ws !== ws) return;
      clearTimeout(this.openTimer);
      this.reconnectMs = 1000;
      this.lastHeard = Date.now();
      this.onStatus?.(true);
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.heartbeat(), HEARTBEAT_MS);
    };

    ws.onmessage = (evt) => {
      if (this.ws !== ws) return;
      this.lastHeard = Date.now();
      try {
        const msg = JSON.parse(evt.data);
        if (msg.event === 'pong') return;
        this.onEvent?.(msg.event, msg.data);
      } catch {}
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      clearTimeout(this.openTimer);
      clearInterval(this.pingTimer);
      this.onStatus?.(false);
      if (!this.closedManually && getToken()) this.scheduleReconnect();
    };

    ws.onerror = () => {
      try { ws.close(); } catch {}
    };
  }

  // Close the current connection without it trying to reconnect by itself.
  drop() {
    const old = this.ws;
    this.ws = null;
    clearTimeout(this.openTimer);
    clearTimeout(this.probeTimer);
    clearInterval(this.pingTimer);
    if (!old) return;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try { old.close(); } catch {}
    return true;
  }

  heartbeat() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.lastHeard > SILENCE_LIMIT_MS) {
      this.reconnectNow();
      return;
    }
    this.send('ping', {});
  }

  reconnectNow() {
    if (this.closedManually || !getToken()) return;
    if (this.drop()) this.onStatus?.(false);
    this.reconnectMs = 1000;
    this.connect();
  }

  // Back on a network, or back in the app: make sure the connection still works.
  checkNow() {
    if (this.closedManually || !getToken()) return;
    if (navigator.onLine === false) return;
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
      this.reconnectNow();
      return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;
    const asked = Date.now();
    this.send('ping', {});
    clearTimeout(this.probeTimer);
    this.probeTimer = setTimeout(() => {
      if (this.ws === ws && this.lastHeard < asked) this.reconnectNow();
    }, 6000);
  }

  scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedManually && getToken()) this.connect();
    }, this.reconnectMs);
    this.reconnectMs = Math.min(8000, this.reconnectMs * 1.5);
  }

  listen() {
    if (this.listening) return;
    this.listening = true;
    window.addEventListener('online', this.onNetwork);
    document.addEventListener('visibilitychange', this.onVisible);
    navigator.connection?.addEventListener?.('change', this.onNetwork);
  }

  send(event, data = {}) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ event, data }));
    }
  }

  disconnect() {
    this.closedManually = true;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.drop();
    if (this.listening) {
      window.removeEventListener('online', this.onNetwork);
      document.removeEventListener('visibilitychange', this.onVisible);
      navigator.connection?.removeEventListener?.('change', this.onNetwork);
      this.listening = false;
    }
  }
}
