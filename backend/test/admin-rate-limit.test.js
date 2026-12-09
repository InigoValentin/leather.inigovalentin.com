const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { once } = require('node:events');

// Each test file runs in its own process, so these low limits can't leak.
process.env.ADMIN_AUTH_FAILURE_LIMIT = '3';
process.env.ADMIN_RATE_LIMIT = '8';

const tempDbPath = path.join(os.tmpdir(), `leather-rl-${process.pid}-${Date.now()}.sqlite3`);
const tempKeysPath = path.join(os.tmpdir(), `leather-rl-keys-${process.pid}-${Date.now()}.sqlite3`);
fs.copyFileSync(path.join(__dirname, '..', 'data-dev.sqlite3'), tempDbPath);
process.env.DB = tempDbPath;
process.env.KEYS_DB = tempKeysPath;
process.env.DEFAULT_LANGUAGE = 'es';
process.env.AVAILABLE_LANGUAGES = 'es en eu';

const store = require('../src/data/apiKeyStore.js');

async function startServer() {
  delete require.cache[require.resolve('../src/routers/admin/router.js')];
  const app = express();
  app.use(express.json());
  app.use('/admin', require('../src/routers/admin/router.js'));
  const server = app.listen(0);
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${server.address().port}/admin` };
}

test.after(async () => {
  await store.close();
  fs.unlinkSync(tempDbPath);
  fs.unlinkSync(tempKeysPath);
});

test('repeated failed authentications lock the IP out', async () => {
  const { key } = await store.createKey('rate-limit');
  const { server, url } = await startServer();
  try {
    const headers = { 'x-api-key': key };
    // Successful and non-401 requests don't count as failures.
    assert.equal((await fetch(url, { headers })).status, 200);
    assert.equal((await fetch(`${url}/projects/nope`, { headers })).status, 404);

    for (let i = 0; i < 3; i++) assert.equal((await fetch(url, { headers: { 'x-api-key': 'wrong' } })).status, 401);
    const blocked = await fetch(url, { headers: { 'x-api-key': 'wrong' } });
    assert.equal(blocked.status, 429);
    assert.deepEqual(await blocked.json(), { error: 'Too many failed authentication attempts, try again later' });
    assert.equal((await fetch(url, { headers })).status, 429, 'even a valid key is blocked from that IP');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('general request cap', async () => {
  const { key } = await store.createKey('rate-limit-2');
  const { server, url } = await startServer();
  try {
    const statuses = [];
    for (let i = 0; i < 9; i++) statuses.push((await fetch(url, { headers: { 'x-api-key': key } })).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 200, 200, 429]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
