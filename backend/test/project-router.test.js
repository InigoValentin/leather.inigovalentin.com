const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { once } = require('node:events');

// Public, read-only project API. Writes live under /admin (see admin-router.test.js).

let server;
let base;
let tempDbPath;

test.before(async () => {
  tempDbPath = path.join(os.tmpdir(), `leather-public-${process.pid}-${Date.now()}.sqlite3`);
  fs.copyFileSync(path.join(__dirname, '..', 'data-dev.sqlite3'), tempDbPath);
  process.env.DB = tempDbPath;
  process.env.DEFAULT_LANGUAGE = 'es';
  process.env.AVAILABLE_LANGUAGES = 'es en eu';
  for (const id of Object.keys(require.cache)) if (id.includes(`${path.sep}src${path.sep}`)) delete require.cache[id];

  const app = express();
  app.use(express.json());
  app.use('/projects', require('../src/routers/projectRouter.js'));
  server = app.listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}/projects`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.unlinkSync(tempDbPath);
});

test('lists projects resolved to the requested language', async () => {
  const es = await (await fetch(base)).json();
  const en = await (await fetch(`${base}?lang=en`)).json();
  assert.ok(Array.isArray(es) && es.length > 0);
  assert.equal(es.find((p) => p.permalink === 'belt').title, 'Cinturón');
  assert.equal(en.find((p) => p.permalink === 'belt').title, 'Belt');
  assert.equal(en.find((p) => p.permalink === 'wallet').title, 'Wallet');
});

test('reads a project by id or permalink, and its images', async () => {
  const byPermalink = await (await fetch(`${base}/belt?lang=eu`)).json();
  assert.equal(byPermalink.title, 'Gerriko');
  const byId = await (await fetch(`${base}/${byPermalink.id}`)).json();
  assert.equal(byId.permalink, 'belt');

  const images = await fetch(`${base}/1/images?max=2`);
  assert.equal(images.status, 200);
  const list = await images.json();
  assert.ok(Array.isArray(list) && list.length <= 2);

  assert.equal((await fetch(`${base}/does-not-exist`)).status, 404);
});

test('does not accept writes', async () => {
  for (const [method, url] of [['POST', base], ['PUT', `${base}/1`], ['DELETE', `${base}/1`]]) {
    const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 404, `${method} ${url}`);
  }
});
