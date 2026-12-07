// Using VYRO from anywhere: the online server stays awake, and Live gets a relay
// so it works between phones on mobile data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createVyroServer } = require('../server');
const { startKeepAwake, keepAwakeUrl } = require('../server/keepAwake');
const { getIceServers, resetIceCache } = require('../server/rtc');

const quiet = { log: () => {}, warn: () => {} };

test('the online server works out its own address to visit', () => {
  assert.equal(keepAwakeUrl({ RENDER_EXTERNAL_URL: 'https://vyro-chat-ab12.onrender.com/' }), 'https://vyro-chat-ab12.onrender.com/api/health');
  assert.equal(keepAwakeUrl({ VYRO_PUBLIC_URL: 'https://chat.example.com', RENDER_EXTERNAL_URL: 'https://x.onrender.com' }), 'https://chat.example.com/api/health');
  assert.equal(keepAwakeUrl({ RENDER_EXTERNAL_URL: 'https://x.onrender.com', VYRO_KEEP_AWAKE: 'off' }), '');
  // A PC at home has no public address, so it never does this.
  assert.equal(keepAwakeUrl({}), '');
});

test('the online server visits itself on a timer, and stops when told to', async () => {
  const visits = [];
  const stop = startKeepAwake({
    env: { RENDER_EXTERNAL_URL: 'https://vyro-chat-ab12.onrender.com' },
    intervalMs: 15,
    fetchImpl: async (url) => { visits.push(url); return new Response('{}'); },
    log: quiet
  });
  await new Promise((r) => setTimeout(r, 70));
  stop();
  const seen = visits.length;
  assert.ok(seen >= 2, `expected at least 2 visits, got ${seen}`);
  assert.ok(visits.every((u) => u === 'https://vyro-chat-ab12.onrender.com/api/health'));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(visits.length, seen);
});

test('a failed visit does not crash the server', async () => {
  let calls = 0;
  const stop = startKeepAwake({
    env: { RENDER_EXTERNAL_URL: 'https://x.onrender.com' },
    intervalMs: 10,
    fetchImpl: async () => { calls += 1; throw new TypeError('fetch failed'); },
    log: quiet
  });
  await new Promise((r) => setTimeout(r, 45));
  stop();
  assert.ok(calls >= 2);
});

test('Live uses direct connections when no relay is set up', async () => {
  resetIceCache();
  const servers = await getIceServers({ env: {}, fetchImpl: async () => assert.fail('nothing to fetch') });
  assert.equal(servers.length, 1);
  assert.ok(servers[0].urls.every((u) => u.startsWith('stun:')));
});

test('Live gets a relay typed in by hand', async () => {
  resetIceCache();
  const servers = await getIceServers({
    env: { TURN_URLS: 'turn:relay.example.com:3478, turns:relay.example.com:443', TURN_USERNAME: 'vyro', TURN_CREDENTIAL: 'secret' }
  });
  assert.deepEqual(servers[1], { urls: ['turn:relay.example.com:3478', 'turns:relay.example.com:443'], username: 'vyro', credential: 'secret' });
});

test('Live gets short-lived Cloudflare relay logins, without port 53, and reuses them', async () => {
  resetIceCache();
  const asked = [];
  const fetchImpl = async (url, opts) => {
    asked.push({ url, auth: opts.headers.Authorization, body: JSON.parse(opts.body) });
    return new Response(JSON.stringify({
      iceServers: [
        { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
        {
          urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
          username: 'short-lived-user',
          credential: 'short-lived-pass'
        }
      ]
    }), { headers: { 'Content-Type': 'application/json' } });
  };
  const env = { CLOUDFLARE_TURN_KEY_ID: 'key123', CLOUDFLARE_TURN_API_TOKEN: 'tok456' };
  const servers = await getIceServers({ env, fetchImpl, now: 1000 });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, 'https://rtc.live.cloudflare.com/v1/turn/keys/key123/credentials/generate-ice-servers');
  assert.equal(asked[0].auth, 'Bearer tok456');
  assert.ok(asked[0].body.ttl > 0);
  const all = servers.flatMap((s) => s.urls);
  assert.ok(!all.some((u) => /:53(\?|$)/.test(u)), 'port 53 should be dropped');
  assert.ok(all.includes('turns:turn.cloudflare.com:443?transport=tcp'));
  const relay = servers.find((s) => s.username);
  assert.equal(relay.username, 'short-lived-user');
  // The key itself never goes to the app.
  assert.ok(!JSON.stringify(servers).includes('tok456'));

  await getIceServers({ env, fetchImpl, now: 1000 + 60 * 60 * 1000 });
  assert.equal(asked.length, 1, 'an hour later the same logins are reused');
});

test('a Cloudflare outage falls back to direct connections', async () => {
  resetIceCache();
  const servers = await getIceServers({
    env: { CLOUDFLARE_TURN_KEY_ID: 'k', CLOUDFLARE_TURN_API_TOKEN: 't' },
    fetchImpl: async () => new Response('nope', { status: 401 })
  });
  assert.equal(servers.length, 1);
});

test('the server hands relay settings only to signed-in people, and says whether backups are on', async () => {
  resetIceCache();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vyro-anywhere-'));
  const keep = {};
  for (const k of ['TURN_URLS', 'TURN_USERNAME', 'TURN_CREDENTIAL', 'BACKUP_BUCKET', 'BACKUP_ENDPOINT', 'BACKUP_KEY_ID', 'BACKUP_APP_KEY']) keep[k] = process.env[k];
  Object.assign(process.env, { TURN_URLS: 'turn:relay.example.com:3478', TURN_USERNAME: 'vyro', TURN_CREDENTIAL: 'secret' });
  for (const k of ['BACKUP_BUCKET', 'BACKUP_ENDPOINT', 'BACKUP_KEY_ID', 'BACKUP_APP_KEY']) delete process.env[k];
  const app = createVyroServer({ port: 0, host: '127.0.0.1', dataDir });
  try {
    const { port } = await app.start();
    const base = `http://127.0.0.1:${port}`;
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.backups, false);

    const anon = await fetch(`${base}/api/live/rtc-config`);
    assert.equal(anon.status, 401);

    const su = await (await fetch(`${base}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'roam@test.dev', username: 'roamer', password: 'password123', displayName: 'Roamer', birthday: '2000-01-01', recoveryHint: 'test-phrase' })
    })).json();
    const cfg = await (await fetch(`${base}/api/live/rtc-config`, { headers: { Authorization: `Bearer ${su.token}` } })).json();
    assert.ok(cfg.iceServers.some((s) => s.username === 'vyro' && s.urls.includes('turn:relay.example.com:3478')));
  } finally {
    for (const [k, v] of Object.entries(keep)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
    resetIceCache();
  }
});
