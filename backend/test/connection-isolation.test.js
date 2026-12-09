const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDbPath = path.join(os.tmpdir(), `leather-isolation-${process.pid}-${Date.now()}.sqlite3`);
fs.copyFileSync(path.join(__dirname, '..', 'data-dev.sqlite3'), tempDbPath);
process.env.DB = tempDbPath;
process.env.DEFAULT_LANGUAGE = 'es';
process.env.AVAILABLE_LANGUAGES = 'es en eu';

const projectData = require('../src/data/projectData.js');
const adminDb = require('../src/data/admin/db.js');
const publicDb = require('../src/data/data.js');

test.after(() => {
  publicDb.close();
  fs.unlinkSync(tempDbPath);
});

test('public reads do not see uncommitted admin changes', async () => {
  const before = await projectData.getProject('belt', false, 'es', false);
  assert.equal(before.permalink, 'belt');

  let seenDuringTransaction;
  await assert.rejects(adminDb.transaction(async () => {
    await adminDb.run("UPDATE project SET visible = 0 WHERE permalink = 'belt'");
    seenDuringTransaction = await projectData.getProject('belt', false, 'es', false);
    throw new Error('rollback');
  }), /rollback/);

  assert.equal(seenDuringTransaction.permalink, 'belt', 'public API saw an uncommitted change');
  const after = await projectData.getProject('belt', false, 'es', false);
  assert.equal(after.permalink, 'belt');
});

test('the public connection is read-only', async () => {
  await assert.rejects(
    new Promise((resolve, reject) => publicDb.run("DELETE FROM project", (err) => (err ? reject(err) : resolve()))),
    /READONLY/
  );
});

test('committed admin changes become visible to the public API', async () => {
  await adminDb.transaction(() => adminDb.run("UPDATE project SET visible = 0 WHERE permalink = 'belt'"));
  assert.equal(await projectData.getProject('belt', false, 'es', false), '[]');
});
