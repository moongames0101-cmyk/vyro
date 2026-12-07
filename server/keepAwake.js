// Render's free plan puts a server to sleep after 15 minutes without any
// visitors, and wipes its files when it does. Waking it again takes up to a
// minute, so the first person to open VYRO would sit and wait.
//
// To stop that, the online server visits its own public address every
// 10 minutes. That counts as a visitor, so Render keeps it running. One
// server running all month uses about 744 of Render's 750 free hours.
//
// It only runs where the server knows its public address (Render fills in
// RENDER_EXTERNAL_URL by itself). Set VYRO_KEEP_AWAKE=off to turn it off.

const DEFAULT_INTERVAL_MS = 10 * 60 * 1000;

function keepAwakeUrl(env = process.env) {
  if (String(env.VYRO_KEEP_AWAKE || '').toLowerCase() === 'off') return '';
  const base = String(env.VYRO_PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return '';
  return `${base}/api/health`;
}

function startKeepAwake({ env = process.env, intervalMs = DEFAULT_INTERVAL_MS, fetchImpl = globalThis.fetch, log = console } = {}) {
  const url = keepAwakeUrl(env);
  if (!url || typeof fetchImpl !== 'function') return () => {};

  let failures = 0;
  const visit = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetchImpl(url, { cache: 'no-store', signal: controller.signal, headers: { 'User-Agent': 'VYRO keep-awake' } });
      if (failures && res.ok) log.log?.('Keep-awake visits are working again.');
      failures = res.ok ? 0 : failures + 1;
    } catch {
      failures += 1;
      // Say so once, not every 10 minutes.
      if (failures === 1) log.warn?.(`Keep-awake could not reach ${url}. The server may fall asleep when nobody is using it.`);
    } finally {
      clearTimeout(timer);
    }
  };

  const timer = setInterval(visit, intervalMs);
  timer.unref?.();
  log.log?.(`Keeping the server awake: visiting ${url} every ${Math.round(intervalMs / 60000)} minutes.`);
  return () => clearInterval(timer);
}

module.exports = { startKeepAwake, keepAwakeUrl };
