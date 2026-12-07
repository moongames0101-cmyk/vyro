// The online server: apps default to it, and deploy/start.sh starts it with backups.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createVyroServer } = require('../server');

const rootDir = path.resolve(__dirname, '..');
const ONLINE = 'https://vyro-chat.onrender.com';

// api.js with config.js pointing at an online server, loaded fresh each time.
const clientDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vyro-client-'));
fs.copyFileSync(path.join(rootDir, 'public/js/api.js'), path.join(clientDir, 'api.js'));
fs.writeFileSync(path.join(clientDir, 'config.js'), `export const DEFAULT_SERVER_URL = '${ONLINE}';\n`);
fs.writeFileSync(path.join(clientDir, 'package.json'), '{"type":"module"}\n');
let loads = 0;

async function loadClient({ desktop, hostname = 'localhost', store = new Map(), fetchImpl } = {}) {
  globalThis.window = desktop ? { vyroDesktop: { isDesktop: true } } : {};
  globalThis.location = { hostname, origin: `http://${hostname}:3847`, protocol: 'http:', host: `${hostname}:3847` };
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  if (fetchImpl) globalThis.fetch = fetchImpl;
  loads += 1;
  return import(`${pathToFileURL(path.join(clientDir, 'api.js')).href}?load=${loads}`);
}

const saved = { window: globalThis.window, location: globalThis.location, localStorage: globalThis.localStorage, fetch: globalThis.fetch };
test.afterEach(() => Object.assign(globalThis, saved));
test.after(() => fs.rmSync(clientDir, { recursive: true, force: true }));

test('the Windows app uses the online server unless someone picks another', async () => {
  const store = new Map();
  const client = await loadClient({ desktop: true, store });
  await client.initApkEnvironment();
  assert.equal(client.getServerUrl(), ONLINE);
  assert.equal(client.isUsingDefaultServer(), true);

  await client.saveServerUrl('192.168.0.20:3847');
  assert.equal(client.getServerUrl(), 'http://192.168.0.20:3847');
  assert.equal(client.isUsingDefaultServer(), false);

  // Picking the online server again saves nothing, so the app keeps following the default.
  await client.saveServerUrl('vyro-chat.onrender.com');
  assert.equal(store.get('vyro_server_url'), undefined);
  assert.equal(client.getServerUrl(), ONLINE);
});

test('a saved home Wi-Fi server is dropped once, then a choice made afterwards is kept', async () => {
  const store = new Map([['vyro_server_url', 'http://192.168.0.20:3847']]);
  let client = await loadClient({ desktop: true, store });
  await client.initApkEnvironment();
  assert.equal(client.getServerUrl(), ONLINE);

  await client.saveServerUrl('192.168.0.20:3847');
  client = await loadClient({ desktop: true, store });
  await client.initApkEnvironment();
  assert.equal(client.getServerUrl(), 'http://192.168.0.20:3847');
});

test('a saved online server of your own is never dropped', async () => {
  const store = new Map([['vyro_server_url', 'https://my-own-vyro.example.com']]);
  const client = await loadClient({ desktop: true, store });
  await client.initApkEnvironment();
  assert.equal(client.getServerUrl(), 'https://my-own-vyro.example.com');
});

test('the website keeps talking to the server it was opened from', async () => {
  const client = await loadClient({ desktop: false, hostname: 'vyro-chat.onrender.com' });
  await client.initApkEnvironment();
  assert.equal(client.getServerUrl(), '');
  assert.equal(client.isUsingDefaultServer(), false);
});

test('the app keeps asking a sleeping server until it answers', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    assert.equal(url, `${ONLINE}/api/health`);
    calls += 1;
    if (calls < 2) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({ ok: true, appName: 'VYRO', version: '1.2.0' }), {
      headers: { 'Content-Type': 'application/json' }
    });
  };
  const client = await loadClient({ desktop: true, fetchImpl });
  await client.initApkEnvironment();
  assert.equal(await client.wakeServer(() => {}, 20000), true);
  assert.equal(calls, 2);
});

test('an online server gives its public address for phones, not its Wi-Fi ones', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vyro-online-'));
  const prev = process.env.RENDER_EXTERNAL_URL;
  process.env.RENDER_EXTERNAL_URL = `${ONLINE}/`;
  const app = createVyroServer({ port: 0, host: '127.0.0.1', dataDir });
  try {
    const { port } = await app.start();
    const net = await (await fetch(`http://127.0.0.1:${port}/api/network-info`)).json();
    assert.equal(net.publicUrl, ONLINE);
    assert.deepEqual(net.lanUrls, []);
  } finally {
    if (prev === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = prev;
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// deploy/start.sh, with stand-ins for node and litestream that print what they were given.
// It only ever runs on Linux (Render), so the Windows release build skips these.
const needsShell = { skip: process.platform === 'win32' && 'start.sh runs on Linux only' };

function runStartScript(env) {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vyro-bin-'));
  const dataDir = path.join(binDir, 'data');
  for (const name of ['node', 'litestream']) {
    fs.writeFileSync(
      path.join(binDir, name),
      `#!/bin/sh\necho "RAN ${name} $*"\necho "ENDPOINT=$BACKUP_ENDPOINT REGION=$BACKUP_REGION DATA=$VYRO_DATA_DIR"\n`,
      { mode: 0o755 }
    );
  }
  try {
    return execFileSync('sh', [path.join(rootDir, 'deploy/start.sh')], {
      env: { PATH: `${binDir}:/usr/bin:/bin`, VYRO_DATA_DIR: dataDir, ...env },
      encoding: 'utf8'
    }).replaceAll(dataDir, '<data>');
  } finally {
    fs.rmSync(binDir, { recursive: true, force: true });
  }
}

test('start.sh runs VYRO under Litestream when the Backblaze settings are there', needsShell, () => {
  const out = runStartScript({
    VYRO_SECRET: 'x',
    BACKUP_BUCKET: 'vyro-backup',
    BACKUP_ENDPOINT: 's3.eu-central-003.backblazeb2.com',
    BACKUP_KEY_ID: 'key-id',
    BACKUP_APP_KEY: 'app-key'
  });
  assert.match(out, /RAN litestream replicate -config deploy\/litestream\.yml -restore-if-db-not-exists -exec node server\/index\.js/);
  assert.match(out, /ENDPOINT=https:\/\/s3\.eu-central-003\.backblazeb2\.com REGION=eu-central-003 DATA=<data>/);
  assert.doesNotMatch(out, /WARNING/);
});

test('start.sh still starts VYRO without backups, and says what will be lost', needsShell, () => {
  const out = runStartScript({ BACKUP_BUCKET: 'vyro-backup' });
  assert.match(out, /RAN node server\/index\.js/);
  assert.doesNotMatch(out, /RAN litestream/);
  assert.match(out, /WARNING: backups are off/);
  assert.match(out, /WARNING: VYRO_SECRET is not set/);
});

test('the backup settings in litestream.yml match what start.sh and render.yaml provide', () => {
  const yml = fs.readFileSync(path.join(rootDir, 'deploy/litestream.yml'), 'utf8');
  const render = fs.readFileSync(path.join(rootDir, 'render.yaml'), 'utf8');
  for (const key of ['BACKUP_BUCKET', 'BACKUP_ENDPOINT', 'BACKUP_KEY_ID', 'BACKUP_APP_KEY']) {
    assert.ok(yml.includes(`\${${key}}`), `litestream.yml uses ${key}`);
    assert.ok(render.includes(`key: ${key}`), `render.yaml asks for ${key}`);
  }
  assert.ok(yml.includes('path: ${VYRO_DATA_DIR}/vyro.db'));
  assert.match(render, /key: VYRO_SECRET\s+generateValue: true/);
  assert.doesNotMatch(render, /disk:/, 'Render free services cannot have a disk');
});

// ---- Phones out and about: a sleeping server, no signal, and dead connections ----

test('signing in while the online server sleeps waits for it, then goes through', async () => {
  const calls = [];
  let loginTries = 0;
  const fetchImpl = async (url, opts = {}) => {
    calls.push(`${opts.method || 'GET'} ${url}`);
    if (url.endsWith('/api/auth/login')) {
      loginTries += 1;
      // Render answers for a sleeping server with its own loading page.
      if (loginTries === 1) return new Response('<html>Application loading</html>', { status: 503, headers: { 'Content-Type': 'text/html' } });
      return new Response(JSON.stringify({ token: 't', user: { id: 'u1' } }), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true, appName: 'VYRO', version: '1.2.1' }), { headers: { 'Content-Type': 'application/json' } });
  };
  const client = await loadClient({ desktop: true, fetchImpl });
  await client.initApkEnvironment();
  let toldToWait = false;
  const res = await client.api('/api/auth/login', { method: 'POST', body: { identifier: 'a', password: 'b' }, onWaking: () => { toldToWait = true; } });
  assert.equal(res.token, 't');
  assert.equal(loginTries, 2);
  assert.deepEqual(calls, [`POST ${ONLINE}/api/auth/login`, `GET ${ONLINE}/api/health`, `POST ${ONLINE}/api/auth/login`]);
  assert.equal(toldToWait, false, 'it woke quickly, so there was nothing to explain');
});

test('seen from the Windows app, the loading page is a network error, and sign-in still waits it out', async () => {
  let loginTries = 0;
  let healthTries = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('/api/health')) {
      healthTries += 1;
      if (healthTries < 2) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ ok: true, appName: 'VYRO' }), { headers: { 'Content-Type': 'application/json' } });
    }
    loginTries += 1;
    if (loginTries === 1) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ token: 't' }), { headers: { 'Content-Type': 'application/json' } });
  };
  const client = await loadClient({ desktop: true, fetchImpl });
  await client.initApkEnvironment();
  const res = await client.api('/api/auth/login', { method: 'POST', body: {}, retryWhenWaking: true });
  assert.equal(res.token, 't');
  assert.equal(loginTries, 2);
});

test('a message that fails to send is never sent again by itself', async () => {
  let posts = 0;
  const fetchImpl = async (url, opts = {}) => {
    if ((opts.method || 'GET') === 'POST') { posts += 1; throw new TypeError('Failed to fetch'); }
    return new Response(JSON.stringify({ ok: true, appName: 'VYRO' }), { headers: { 'Content-Type': 'application/json' } });
  };
  const client = await loadClient({ desktop: true, fetchImpl });
  await client.initApkEnvironment();
  await assert.rejects(client.api('/api/messages', { method: 'POST', body: { content: 'hi' } }), /Could not reach VYRO online/);
  assert.equal(posts, 1);
});

test('a real error from VYRO is not mistaken for a sleeping server', async () => {
  let tries = 0;
  const fetchImpl = async () => {
    tries += 1;
    return new Response(JSON.stringify({ error: 'Wrong password.' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  };
  const client = await loadClient({ desktop: true, fetchImpl });
  await client.initApkEnvironment();
  await assert.rejects(client.api('/api/auth/login', { method: 'POST', body: {} }), /Wrong password/);
  assert.equal(tries, 1);
});

test('with no signal at all, the app says so plainly', async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true, writable: true });
  try {
    const client = await loadClient({ desktop: true, fetchImpl: async () => { throw new TypeError('fetch failed'); } });
    await client.initApkEnvironment();
    await assert.rejects(client.api('/api/servers'), (err) => err.code === 'OFFLINE' && /offline/i.test(err.message));
  } finally {
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete globalThis.navigator;
  }
});

// A stand-in for the browser's WebSocket that the test drives by hand.
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all = [];
  constructor(url) {
    this.url = url;
    this.readyState = FakeSocket.CONNECTING;
    this.sent = [];
    FakeSocket.all.push(this);
  }
  open() { this.readyState = FakeSocket.OPEN; this.onopen?.(); }
  hear(event) { this.onmessage?.({ data: JSON.stringify({ event, data: {} }) }); }
  send(text) { this.sent.push(JSON.parse(text).event); }
  close() { if (this.readyState === FakeSocket.CLOSED) return; this.readyState = FakeSocket.CLOSED; this.onclose?.(); }
}

async function wsHarness(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  FakeSocket.all = [];
  const store = new Map([['vyro_token', 'tok']]);
  const client = await loadClient({ desktop: true, store });
  await client.initApkEnvironment();
  const winListeners = {};
  const docListeners = {};
  globalThis.window = { vyroDesktop: { isDesktop: true }, addEventListener: (n, f) => { winListeners[n] = f; }, removeEventListener: () => {} };
  globalThis.document = { visibilityState: 'visible', addEventListener: (n, f) => { docListeners[n] = f; }, removeEventListener: () => {} };
  globalThis.WebSocket = FakeSocket;
  const statuses = [];
  const ws = new client.VyroWsClient(() => {}, (up) => statuses.push(up));
  t.after(() => {
    // The shared clean-up may already have put the real globals back.
    globalThis.window ??= { removeEventListener: () => {} };
    globalThis.document ??= { removeEventListener: () => {} };
    ws.disconnect();
    delete globalThis.WebSocket;
    delete globalThis.document;
  });
  return { ws, statuses, winListeners, docListeners, tick: (ms) => t.mock.timers.tick(ms) };
}

test('a connection that has silently died is replaced within a minute', async (t) => {
  const { ws, statuses, tick } = await wsHarness(t);
  ws.connect();
  assert.equal(FakeSocket.all.length, 1);
  assert.equal(FakeSocket.all[0].url, `${ONLINE.replace('https', 'wss')}/ws?token=tok`);
  FakeSocket.all[0].open();
  tick(15000);
  assert.deepEqual(FakeSocket.all[0].sent, ['ping']);
  FakeSocket.all[0].hear('pong');
  // Then nothing comes back, as when a phone swaps Wi-Fi for mobile data.
  tick(15000);
  tick(15000);
  assert.equal(FakeSocket.all.length, 1, 'quiet for 30 seconds is still fine');
  tick(15000);
  assert.equal(FakeSocket.all.length, 2, 'quiet for 45 seconds: a new connection was made');
  assert.deepEqual(statuses, [true, false]);
  FakeSocket.all[1].open();
  assert.deepEqual(statuses, [true, false, true]);
});

test('getting signal back reconnects straight away instead of waiting', async (t) => {
  const { ws, winListeners, tick } = await wsHarness(t);
  ws.connect();
  FakeSocket.all[0].open();
  FakeSocket.all[0].close();
  // The retry timer has started counting; coming back online skips the wait.
  assert.equal(FakeSocket.all.length, 1);
  winListeners.online();
  assert.equal(FakeSocket.all.length, 2);
  tick(10000);
  assert.equal(FakeSocket.all.length, 2, 'the old retry timer does not open a second connection');
});

test('coming back to the app checks the connection still answers', async (t) => {
  const { ws, docListeners, tick } = await wsHarness(t);
  ws.connect();
  const first = FakeSocket.all[0];
  first.open();

  docListeners.visibilitychange();
  assert.deepEqual(first.sent, ['ping']);
  first.hear('pong');
  tick(6000);
  assert.equal(FakeSocket.all.length, 1, 'it answered, so it is kept');

  docListeners.visibilitychange();
  tick(6000);
  assert.equal(FakeSocket.all.length, 2, 'no answer, so it is replaced');
});

test('a connection that never opens is tried again', async (t) => {
  const { ws, tick } = await wsHarness(t);
  ws.connect();
  tick(15000);
  assert.equal(FakeSocket.all[0].readyState, FakeSocket.CLOSED);
  tick(1000);
  assert.equal(FakeSocket.all.length, 2);
});
