#!/usr/bin/env node
/**
 * Manage admin API keys.
 *
 * Run from the backend folder, with ENV selecting environment/env.<ENV>:
 *
 *   ENV=production npm run keys -- create "Laptop manager"
 *   ENV=production npm run keys -- list
 *   ENV=production npm run keys -- disable <id>
 *   ENV=production npm run keys -- enable <id>
 *   ENV=production npm run keys -- delete <id>
 *   ENV=production npm run keys -- import-legacy [content-db]
 *
 * import-legacy moves plaintext keys from the old `api_key` table of the
 * content database (DB by default) into the keys file, hashed, and then drops
 * that table.
 */
const path = require("node:path");
const sqlite3 = require("sqlite3");
const dotenv = require("dotenv");

process.chdir(path.join(__dirname, ".."));
if (process.env.ENV) dotenv.config({ path: `environment/env.${process.env.ENV}`, quiet: true });
const store = require("../src/data/apiKeyStore.js");

function usage() {
    console.log("Usage: npm run keys -- <create <name> | list | enable <id> | disable <id> | delete <id> | import-legacy [db]>");
    process.exitCode = 1;
}

function parseId(raw) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) throw new Error(`Invalid key id '${raw}'`);
    return id;
}

function sqlite(dbPath, method, sql, params = []) {
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE, (err) => {
            if (err) return reject(err);
            db[method](sql, params, (err, result) => {
                db.close(() => (err ? reject(err) : resolve(result)));
            });
        });
    });
}

async function importLegacy(dbPath) {
    if (!dbPath) throw new Error("No content database given and DB is not set");
    const table = await sqlite(dbPath, "get", "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'api_key'");
    if (!table) {
        console.log(`${dbPath}: no legacy api_key table, nothing to do.`);
        return;
    }
    const rows = await sqlite(dbPath, "all", "SELECT id, key, enabled FROM api_key");
    let imported = 0;
    for (const row of rows) {
        if (!row.enabled) continue;
        if (await store.importKey(`Imported from ${path.basename(dbPath)} (#${row.id})`, row.key)) imported++;
    }
    await sqlite(dbPath, "run", "DROP TABLE api_key");
    console.log(`${dbPath}: imported ${imported} of ${rows.length} key(s), dropped the legacy api_key table.`);
}

async function main() {
    const [command, ...args] = process.argv.slice(2);
    console.log(`Keys file: ${path.resolve(store.keysDbPath())}`);
    switch (command) {
        case "create": {
            const { id, name, key } = await store.createKey(args.join(" "));
            console.log(`Created key #${id} (${name}). Store it now, it can't be shown again:\n\n  ${key}\n`);
            break;
        }
        case "list": {
            const keys = await store.listKeys();
            if (keys.length === 0) console.log("No keys.");
            else console.table(keys);
            break;
        }
        case "enable":
        case "disable": {
            const found = await store.setEnabled(parseId(args[0]), command === "enable");
            console.log(found ? `Key #${args[0]} ${command}d.` : `Key #${args[0]} not found.`);
            if (!found) process.exitCode = 1;
            break;
        }
        case "delete": {
            const found = await store.deleteKey(parseId(args[0]));
            console.log(found ? `Key #${args[0]} deleted.` : `Key #${args[0]} not found.`);
            if (!found) process.exitCode = 1;
            break;
        }
        case "import-legacy":
            await importLegacy(args[0] || process.env.DB);
            break;
        default:
            usage();
    }
}

main()
    .catch((err) => {
        console.error(`Error: ${err.message}`);
        process.exitCode = 1;
    })
    .finally(() => store.close());
