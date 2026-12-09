const sqlite3 = require("sqlite3");

/**
 * Promise wrappers around the admin sqlite3 connection, plus a serialized
 * transaction helper for the admin (write) API.
 *
 * This is a dedicated read-write connection, separate from the read-only one
 * the public API uses (data/data.js): public reads never run inside an admin
 * transaction.
 */
const db = new sqlite3.Database(process.env.DB, sqlite3.OPEN_READWRITE, (err) => {
    if (err) console.log("Error connecting to database " + process.env.DB + ": " + err.message);
    else console.log("Admin connection to database " + process.env.DB);
});
db.configure("busyTimeout", 5000);

function run(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function(err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function get(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

function all(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows || []);
        });
    });
}

// sqlite3 shares one connection, so transactions must not interleave. Every
// transaction is queued behind the previous one.
let queue = Promise.resolve();

function transaction(fn) {
    const result = queue.then(async () => {
        await run("BEGIN IMMEDIATE");
        try {
            const value = await fn();
            await run("COMMIT");
            return value;
        } catch (err) {
            await run("ROLLBACK").catch(() => {});
            throw err;
        }
    });
    queue = result.catch(() => {});
    return result;
}

module.exports = { run, get, all, transaction };
