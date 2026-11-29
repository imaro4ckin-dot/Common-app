import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

async function run() {
  const port = await getFreePort();
  const dir = mkdtempSync(join(tmpdir(), 'common-smoke-'));
  const dbPath = join(dir, 'smoke.db');
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [join(ROOT, 'src/server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      COMMON_DB_PATH: dbPath,
      AUTH0_DOMAIN: '',
      AUTH0_CLIENT_ID: '',
      ALLOW_DEMO_RESET: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let logs = '';
  try {
    await new Promise((ready, fail) => {
      const timer = setTimeout(() => fail(new Error(`Server failed to start within 10s.\nLogs:\n${logs}`)), 10000);
      child.stdout.on('data', chunk => {
        logs += chunk.toString('utf8');
        if (logs.includes(`Common running at ${baseUrl}`)) {
          clearTimeout(timer);
          ready();
        }
      });
      child.stderr.on('data', chunk => { logs += chunk.toString('utf8'); });
      child.once('exit', code => {
        clearTimeout(timer);
        fail(new Error(`Server exited early with code ${code}.\nLogs:\n${logs}`));
      });
    });

    // 1. SPA shell
    const home = await fetch(`${baseUrl}/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') || '', /text\/html/);
    const homeHtml = await home.text();
    assert.match(homeHtml, /src="\/app\.js"/);

    // 2. PWA manifest & icon
    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') || '', /application\/manifest\+json/);
    const manifest = await manifestRes.json();
    assert.equal(manifest.short_name, 'Common');

    const iconRes = await fetch(`${baseUrl}/icon.svg`);
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type') || '', /image\/svg\+xml/);

    // 3. Public auth config & discovery state
    const cfgRes = await fetch(`${baseUrl}/api/auth/config`);
    assert.equal(cfgRes.status, 200);
    const cfg = await cfgRes.json();
    assert.equal('clientSecret' in cfg, false);

    const stateRes = await fetch(`${baseUrl}/api/state`);
    assert.equal(stateRes.status, 200);
    const st = await stateRes.json();
    assert.equal(st.authenticated, false);
    assert.ok(st.groups.some(g => g.id === 'run'));
    assert.ok(st.groups.some(g => g.id === 'tokyo-photo' && g.currency === 'JPY'));
    assert.ok(st.groups.every(g => g.friendsOnly === false));

    // 4. Shareable OG page & ICS calendar
    const ogRes = await fetch(`${baseUrl}/g/tokyo-photo`);
    assert.equal(ogRes.status, 200);
    assert.match(await ogRes.text(), /og:title.*Shibuya Dusk Photo Walk/);

    const icsRes = await fetch(`${baseUrl}/api/groups/tokyo-photo/calendar.ics`);
    assert.equal(icsRes.status, 200);
    assert.match(icsRes.headers.get('content-type') || '', /text\/calendar/);
    const icsText = await icsRes.text();
    assert.match(icsText, /BEGIN:VCALENDAR/);
    assert.match(icsText, /TZID=Asia\/Tokyo/);

    // 5. Protected endpoint rejects unauthenticated writes & traversal blocked
    const unauth = await fetch(`${baseUrl}/api/groups/run/join`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    const trav = await fetch(`${baseUrl}/..%2fpackage.json`);
    assert.equal((await trav.text()).includes('"scripts"'), false);

    console.log(`HTTP smoke suite passed against live server on ${baseUrl}.`);
  } finally {
    child.kill('SIGTERM');
    await new Promise(r => child.once('exit', r));
    rmSync(dir, { recursive: true, force: true });
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
