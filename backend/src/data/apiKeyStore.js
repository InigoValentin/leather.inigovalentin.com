const crypto = require("node:crypto");
const sqlite3 = require("sqlite3");

/**
 * API keys, kept in their own SQLite file (KEYS_DB, default ./keys.sqlite3).
 *
 * The keys file is separate from the content database because that one is
 * tracked in git and copied to the server on deploy; keys must never travel
 * with it. Only a SHA-256 hash of each key is stored. Keys are long random
 * strings, so a fast hash is enough; the plaintext is shown once, on creation.
 */

const KEY_PREFIX = "lk_";

let connection = null;
let ready = null;

function keysDbPath() {
    return process.env.KEYS_DB || "./keys.sqlite3";
}

function open() {
    if (!ready) {
        ready = new Promise((resolve, reject) => {
            connection = new sqlite3.Database(keysDbPath(), (err) => {
                if (err) return reject(err);
                connection.exec(
                    "CREATE TABLE IF NOT EXISTS api_key ("
                    + " id INTEGER PRIMARY KEY AUTOINCREMENT,"
                    + " name TEXT NOT NULL,"
                    + " key_hash TEXT NOT NULL UNIQUE,"
                    + " key_hint TEXT NOT NULL,"
                    + " enabled INTEGER NOT NULL DEFAULT 1,"
                    + " created_at TEXT NOT NULL DEFAULT (datetime('now')),"
                    + " last_used_at TEXT"
                    + ")",
                    (err) => (err ? reject(err) : resolve(connection))
                );
            });
        });
        ready.catch(() => { ready = null; });
    }
    return ready;
}

async function query(method, sql, params = []) {
    const db = await open();
    return new Promise((resolve, reject) => {
        db[method](sql, params, function(err, result) {
            if (err) reject(err);
            else resolve(method === "run" ? { lastID: this.lastID, changes: this.changes } : result);
        });
    });
}

function hashKey(key) {
    return crypto.createHash("sha256").update(String(key), "utf8").digest("hex");
}

/** Short, non-secret identifier for listings (only the last 4 chars for legacy keys). */
function hintOf(key) {
    if (!key.startsWith(KEY_PREFIX)) return `…${key.slice(-4)}`;
    return `${key.slice(0, KEY_PREFIX.length + 4)}…${key.slice(-4)}`;
}

/** Creates a key. Returns { id, name, key } — the only time `key` is visible. */
async function createKey(name) {
    if (typeof name !== "string" || name.trim() === "") throw new Error("A key needs a name");
    const key = KEY_PREFIX + crypto.randomBytes(32).toString("base64url");
    const result = await query(
        "run", "INSERT INTO api_key (name, key_hash, key_hint) VALUES (?, ?, ?)",
        [name.trim(), hashKey(key), hintOf(key)]
    );
    return { id: result.lastID, name: name.trim(), key };
}

/** Stores an existing plaintext key (used to import legacy keys). */
async function importKey(name, key) {
    const result = await query(
        "run", "INSERT OR IGNORE INTO api_key (name, key_hash, key_hint) VALUES (?, ?, ?)",
        [name, hashKey(key), hintOf(String(key))]
    );
    return result.changes > 0;
}

async function listKeys() {
    const rows = await query(
        "all", "SELECT id, name, key_hint, enabled, created_at, last_used_at FROM api_key ORDER BY id"
    );
    return rows.map((row) => ({ ...row, enabled: Boolean(row.enabled) }));
}

async function setEnabled(id, enabled) {
    return (await query("run", "UPDATE api_key SET enabled = ? WHERE id = ?", [enabled ? 1 : 0, id])).changes > 0;
}

async function deleteKey(id) {
    return (await query("run", "DELETE FROM api_key WHERE id = ?", [id])).changes > 0;
}

/** True if `key` belongs to an enabled API key; records when it was last used. */
async function validateKey(key) {
    if (!key) return false;
    const hash = hashKey(key);
    const row = await query("get", "SELECT id FROM api_key WHERE key_hash = ? AND enabled = 1", [hash]);
    if (!row) return false;
    await query("run", "UPDATE api_key SET last_used_at = datetime('now') WHERE id = ?", [row.id]);
    return true;
}

async function close() {
    if (!ready) return;
    const db = await ready.catch(() => null);
    ready = null;
    if (db) await new Promise((resolve) => db.close(() => resolve()));
}

module.exports = {
    keysDbPath, createKey, importKey, listKeys, setEnabled, deleteKey, validateKey, close,
};
