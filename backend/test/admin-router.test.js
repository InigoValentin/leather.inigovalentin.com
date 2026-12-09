const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const { once } = require('node:events');
const sqlite3 = require('sqlite3');

let KEY;
let store;
let server;
let base;
let tempDbPath;
let tempKeysPath;
let rawDb;

function sql(method, query, params = []) {
  return new Promise((resolve, reject) => {
    rawDb[method](query, params, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

async function api(method, url, body, { key = KEY, lang } = {}) {
  const headers = {};
  if (key) headers['x-api-key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const full = `${base}${url}${lang ? `${url.includes('?') ? '&' : '?'}lang=${lang}` : ''}`;
  const res = await fetch(full, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

test.before(async () => {
  tempDbPath = path.join(os.tmpdir(), `leather-admin-${process.pid}-${Date.now()}.sqlite3`);
  fs.copyFileSync(path.join(__dirname, '..', 'data-dev.sqlite3'), tempDbPath);
  rawDb = new sqlite3.Database(tempDbPath);
  tempKeysPath = path.join(os.tmpdir(), `leather-keys-${process.pid}-${Date.now()}.sqlite3`);

  process.env.DB = tempDbPath;
  process.env.KEYS_DB = tempKeysPath;
  process.env.DEFAULT_LANGUAGE = 'es';
  process.env.AVAILABLE_LANGUAGES = 'es en eu';
  for (const id of Object.keys(require.cache)) if (id.includes(`${path.sep}src${path.sep}`)) delete require.cache[id];
  store = require('../src/data/apiKeyStore.js');
  KEY = (await store.createKey('test')).key;

  const app = express();
  app.use(express.json());
  app.use('/admin', require('../src/routers/admin/router.js'));
  server = app.listen(0);
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => rawDb.close(resolve));
  await store.close();
  fs.unlinkSync(tempDbPath);
  fs.unlinkSync(tempKeysPath);
});

test('requires a valid API key', async () => {
  assert.equal((await api('GET', '/admin/projects', undefined, { key: null })).status, 401);
  assert.equal((await api('GET', '/admin/projects', undefined, { key: 'nope' })).status, 401);
  assert.equal((await api('GET', '/admin/projects')).status, 200);

  // Bearer header works; query parameter does not.
  const bearer = await fetch(`${base}/admin/projects`, { headers: { authorization: `Bearer ${KEY}` } });
  assert.equal(bearer.status, 200);
  assert.equal((await fetch(`${base}/admin/projects?api_key=${KEY}`)).status, 401);
});

test('keys are stored hashed and can be disabled', async () => {
  const keysDb = new sqlite3.Database(tempKeysPath);
  const rows = await new Promise((resolve, reject) => keysDb.all('SELECT * FROM api_key', (e, r) => (e ? reject(e) : resolve(r))));
  await new Promise((resolve) => keysDb.close(resolve));
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((row) => !Object.values(row).includes(KEY)), 'plaintext key not stored');
  assert.ok(rows[0].last_used_at, 'last use is recorded');

  const other = await store.createKey('to disable');
  assert.match(other.key, /^lk_[A-Za-z0-9_-]{43}$/);
  assert.equal((await api('GET', '/admin', undefined, { key: other.key })).status, 200);
  await store.setEnabled(other.id, false);
  assert.equal((await api('GET', '/admin', undefined, { key: other.key })).status, 401);
  await store.deleteKey(other.id);
  assert.deepEqual((await store.listKeys()).map((k) => k.name), ['test']);

  const tables = await sql('all', "SELECT name FROM sqlite_master WHERE name = 'api_key'");
  assert.deepEqual(tables, [], 'nothing key-related in the content database');
});

test('lists projects as a tree with all translations', async () => {
  const { status, body } = await api('GET', '/admin/projects');
  assert.equal(status, 200);
  const belt = body.find((p) => p.permalink === 'belt');
  const ref = (await sql('get', "SELECT title FROM project WHERE permalink = 'belt'")).title;
  const rows = await sql('all', 'SELECT lang, text FROM text WHERE id = ?', [ref]);
  assert.deepEqual(belt.title, { ref, ...Object.fromEntries(rows.map((r) => [r.lang ?? 'all', r.text])) });
  assert.ok(Array.isArray(belt.images) && Array.isArray(belt.children));
  assert.equal(typeof belt.visible, 'boolean');
  assert.ok(body.every((p) => p.parent === null));

  const flat = await api('GET', '/admin/projects?flat=true');
  assert.ok(flat.body.length >= body.length);
  assert.ok(flat.body.every((p) => p.children === undefined));

  const byPermalink = await api('GET', '/admin/projects/belt');
  assert.equal(byPermalink.body.id, belt.id);
});

test('project CRUD with multilanguage fields', async () => {
  // String input goes to ?lang; object input sets several languages.
  const created = await api('POST', '/admin/projects', {
    permalink: 'test-satchel',
    title: { es: 'Bolso', en: 'Satchel' },
    description: 'A test',
    priority: '3',
    visible: 'false',
  }, { lang: 'en' });
  assert.equal(created.status, 201);
  assert.match(created.headers.get('location'), new RegExp(`/admin/projects/${created.body.id}$`));
  const p = created.body;
  assert.equal(p.title.es, 'Bolso');
  assert.equal(p.title.en, 'Satchel');
  assert.deepEqual(Object.keys(p.description).sort(), ['en', 'ref']);
  assert.equal(p.priority, 3);
  assert.equal(p.visible, false);

  // Updating one language keeps the others and the same ref.
  const updated = await api('PATCH', `/admin/projects/${p.id}`, { title: 'Zorroa' }, { lang: 'eu' });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.body.title, { ref: p.title.ref, en: 'Satchel', es: 'Bolso', eu: 'Zorroa' });
  assert.equal(updated.body.priority, 3, 'untouched fields are kept');

  // null removes a language; "all" replaces per-language rows.
  let r = await api('PUT', `/admin/projects/${p.id}`, { title: { en: null } });
  assert.deepEqual(r.body.title, { ref: p.title.ref, es: 'Bolso', eu: 'Zorroa' });
  r = await api('PUT', `/admin/projects/${p.id}`, { title: { all: 'Satchel' } });
  assert.deepEqual(r.body.title, { ref: p.title.ref, all: 'Satchel' });
  r = await api('PUT', `/admin/projects/${p.id}`, { title: 'Bolsa' }); // default language es
  assert.deepEqual(r.body.title, { ref: p.title.ref, es: 'Bolsa' });

  // Clearing an optional text deletes its rows.
  const descRef = p.description.ref;
  r = await api('PUT', `/admin/projects/${p.id}`, { description: null });
  assert.deepEqual(r.body.description, { ref: null });
  assert.equal((await sql('get', 'SELECT COUNT(*) AS n FROM text WHERE id = ?', [descRef])).n, 0);

  // Round-tripping a GET response is accepted.
  r = await api('PUT', `/admin/projects/${p.id}`, r.body);
  assert.equal(r.status, 200);

  // Delete removes texts too.
  assert.equal((await api('DELETE', `/admin/projects/${p.id}`)).status, 204);
  assert.equal((await api('GET', `/admin/projects/${p.id}`)).status, 404);
  assert.equal((await sql('get', 'SELECT COUNT(*) AS n FROM text WHERE id = ?', [p.title.ref])).n, 0);
});

test('project validation', async () => {
  assert.equal((await api('POST', '/admin/projects', { title: 'x' })).status, 400, 'permalink required');
  assert.equal((await api('POST', '/admin/projects', { permalink: 'no-title' })).status, 400, 'title required');
  assert.equal((await api('POST', '/admin/projects', { permalink: '123', title: 'x' })).status, 400);
  assert.equal((await api('POST', '/admin/projects', { permalink: 'belt', title: 'x' })).status, 409);
  assert.equal((await api('POST', '/admin/projects', { permalink: 'x1', title: 'x', bogus: 1 })).status, 400);
  assert.equal((await api('POST', '/admin/projects', { permalink: 'x2', title: { fr: 'x' } })).status, 400);
  assert.equal((await api('POST', '/admin/projects', { permalink: 'x3', title: 'x', parent: 999999 })).status, 400);
  assert.equal((await api('POST', '/admin/projects', { permalink: 'x4', title: 'x' }, { lang: 'fr' })).status, 400);
  assert.equal((await api('POST', '/admin/projects', { permalink: 'x5', title: { all: 'a', es: 'b' } })).status, 400);
  assert.equal((await api('GET', '/admin/projects/does-not-exist')).status, 404);
});

test('child projects: cycles and cascading delete', async () => {
  const parent = (await api('POST', '/admin/projects', { permalink: 'test-parent', title: 'Parent' })).body;
  const child = (await api('POST', '/admin/projects', { permalink: 'test-child', title: 'Child', parent: parent.id })).body;
  assert.equal(child.parent, parent.id);

  const tree = (await api('GET', '/admin/projects/test-parent')).body;
  assert.deepEqual(tree.children.map((c) => c.id), [child.id]);

  assert.equal((await api('PUT', `/admin/projects/${parent.id}`, { parent: child.id })).status, 400, 'cycle');
  assert.equal((await api('PUT', `/admin/projects/${parent.id}`, { parent: parent.id })).status, 400, 'self');

  await api('POST', `/admin/projects/${child.id}/images`, { path: '/x.jpg', title: 'img' });
  assert.equal((await api('DELETE', `/admin/projects/${parent.id}`)).status, 409);
  assert.equal((await api('DELETE', `/admin/projects/${parent.id}?cascade=true`)).status, 204);
  assert.equal((await api('GET', `/admin/projects/${child.id}`)).status, 404);
  assert.equal((await sql('get', 'SELECT COUNT(*) AS n FROM project_image WHERE project = ?', [child.id])).n, 0);
});

test('project image CRUD', async () => {
  const p = (await api('POST', '/admin/projects', { permalink: 'test-imgs', title: 'Imgs' })).body;
  const a = await api('POST', '/admin/projects/test-imgs/images', {
    path: '/assets/a.jpg', title: { es: 'Frente', en: 'Front' }, home: true,
  });
  assert.equal(a.status, 201);
  assert.equal(a.body.project, p.id);
  assert.equal(a.body.id, 1);
  assert.equal(a.body.home, true);
  assert.equal(a.body.video, false);
  const b = await api('POST', `/admin/projects/${p.id}/images`, { path: '/assets/b.mp4', video: true });
  assert.equal(b.body.id, 2);

  assert.equal((await api('GET', `/admin/projects/${p.id}/images`)).body.length, 2);
  const upd = await api('PATCH', `/admin/projects/${p.id}/images/1`, { title: 'Aurrea', priority: 5 }, { lang: 'eu' });
  assert.deepEqual(upd.body.title, { ref: a.body.title.ref, en: 'Front', es: 'Frente', eu: 'Aurrea' });
  assert.equal(upd.body.priority, 5);
  assert.equal((await api('PATCH', `/admin/projects/${p.id}/images/1`, { id: 9 })).status, 400, 'key immutable');

  assert.equal((await api('POST', `/admin/projects/${p.id}/images`, {})).status, 400, 'path required');
  assert.equal((await api('POST', '/admin/projects/999999/images', { path: '/x' })).status, 404);
  assert.equal((await api('GET', `/admin/projects/${p.id}/images/abc`)).status, 404);

  assert.equal((await api('DELETE', `/admin/projects/${p.id}/images/1`)).status, 204);
  assert.equal((await api('GET', `/admin/projects/${p.id}/images/1`)).status, 404);
  assert.equal((await sql('get', 'SELECT COUNT(*) AS n FROM text WHERE id = ?', [a.body.title.ref])).n, 0);
  await api('DELETE', `/admin/projects/${p.id}`);
});

test('profile, profile images and profile texts', async () => {
  const profile = await api('GET', '/admin/profile');
  assert.equal(profile.status, 200);
  assert.ok(profile.body.first_name);
  assert.equal(profile.body.rowid, undefined);
  assert.ok(profile.body.texts.find((t) => t.id === 'BIO').content.en);

  const upd = await api('PATCH', '/admin/profile', { display_name: 'Test Name' });
  assert.equal(upd.body.display_name, 'Test Name');
  assert.equal(upd.body.first_name, profile.body.first_name);
  assert.equal((await api('PATCH', '/admin/profile', { first_name: '' })).status, 400);

  const img = await api('POST', '/admin/profile/images', { path: '/p.jpg', title: { all: 'Me' } });
  assert.equal(img.status, 201);
  assert.deepEqual(img.body.title, { ref: img.body.title.ref, all: 'Me' });
  assert.equal((await api('DELETE', `/admin/profile/images/${img.body.id}`)).status, 204);

  const txt = await api('POST', '/admin/profile/texts', { id: 'TEST_QUOTE', content: { es: 'Hola', en: 'Hi' }, home: true });
  assert.equal(txt.status, 201);
  assert.equal(txt.body.id, 'TEST_QUOTE');
  assert.equal(txt.body.profile, false);
  assert.equal((await api('POST', '/admin/profile/texts', { id: 'TEST_QUOTE' })).status, 409);
  assert.equal((await api('POST', '/admin/profile/texts', { content: 'x' })).status, 400, 'id required');
  const t2 = await api('PUT', '/admin/profile/texts/TEST_QUOTE', { content: 'Kaixo' }, { lang: 'eu' });
  assert.deepEqual(t2.body.content, { ref: txt.body.content.ref, en: 'Hi', es: 'Hola', eu: 'Kaixo' });
  assert.equal((await api('DELETE', '/admin/profile/texts/TEST_QUOTE')).status, 204);
});

test('raw text resource', async () => {
  const p0 = (await api('POST', '/admin/projects', { permalink: 'test-texts', title: { es: 'Taburete', en: 'Stool' } })).body;
  const list = await api('GET', '/admin/texts?q=Taburete');
  assert.deepEqual(list.body, [p0.title]);

  const one = await api('GET', `/admin/texts/${p0.title.ref}`);
  assert.equal(one.body.en, 'Stool');
  assert.deepEqual(one.body.usedBy, [{ model: 'project', field: 'title', key: { id: p0.id } }]);
  assert.equal((await api('DELETE', `/admin/texts/${p0.title.ref}`)).status, 409);
  await api('DELETE', `/admin/projects/${p0.id}`);

  const created = await api('PUT', '/admin/texts/TEST_SHARED', { es: 'Compartido', en: 'Shared' });
  assert.equal(created.status, 201);
  const again = await api('PATCH', '/admin/texts/TEST_SHARED', { eu: 'Partekatua' });
  assert.equal(again.status, 200);
  assert.equal(again.body.eu, 'Partekatua');

  // Link a model field to an existing text by ref.
  const p = (await api('POST', '/admin/projects', { permalink: 'test-shared', title: { ref: 'TEST_SHARED' } })).body;
  assert.equal(p.title.ref, 'TEST_SHARED');
  assert.equal(p.title.en, 'Shared');
  assert.equal((await api('DELETE', '/admin/texts/TEST_SHARED')).status, 409);
  await api('DELETE', `/admin/projects/${p.id}`);
  assert.equal((await api('GET', '/admin/texts/TEST_SHARED')).status, 404, 'orphan released with project');
  assert.equal((await api('GET', '/admin/texts/bad%20ref')).status, 400);
});
