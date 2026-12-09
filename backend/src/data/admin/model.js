const { run, get, all } = require("./db.js");
const { ApiError } = require("./errors.js");
const textData = require("./textData.js");

/**
 * Generic CRUD over a table described by a model spec:
 *
 *   defineModel({
 *     name: "project", label: "Project", table: "project",
 *     keys:   { id: { type: "int", auto: "rowid" } },        // primary key
 *     fields: { title: { type: "text", required: true, prefix: "PROJECT_TITLE" }, ... },
 *     readOnly: ["children"],     // ignored in payloads (computed on output)
 *     order: "priority, id",
 *     validate(row, ctx) {},      // after values are built, before writing
 *     beforeDelete(row, ctx) {},  // before the row is deleted
 *   })
 *
 * Field types: "int", "string", "bool" and "text" (multilanguage, see
 * textData.js). Key `auto` modes: "rowid" (SQLite assigns it) and "max"
 * (MAX + 1 within the other key columns). Keys without `auto` are supplied by
 * the client on create, or by the router (parent keys).
 *
 * Write methods do not open transactions themselves: callers wrap them in
 * db.transaction() so that nested operations (cascades) share one.
 */

const registry = [];

function normalizeBoolean(value) {
    if (value === true || value === 1 || value === "1" || value === "true") return true;
    if (value === false || value === 0 || value === "0" || value === "false") return false;
    return null;
}

function coerce(name, field, value) {
    if (value === null || (value === "" && field.type !== "string")) {
        if (field.nullable) return null;
        throw new ApiError(400, `'${name}' cannot be null`);
    }
    switch (field.type) {
        case "int": {
            const number = typeof value === "number"
                ? value
                : (typeof value === "string" && /^\s*-?\d+\s*$/.test(value) ? Number(value) : NaN);
            if (!Number.isSafeInteger(number)) throw new ApiError(400, `'${name}' must be an integer`);
            return number;
        }
        case "bool": {
            const bool = normalizeBoolean(value);
            if (bool === null) throw new ApiError(400, `'${name}' must be a boolean`);
            return bool ? 1 : 0;
        }
        case "string": {
            if (typeof value !== "string") throw new ApiError(400, `'${name}' must be a string`);
            const string = value.trim();
            if (string === "") {
                if (field.nullable) return null;
                throw new ApiError(400, `'${name}' cannot be empty`);
            }
            if (field.pattern && !field.pattern.test(string))
                throw new ApiError(400, field.patternMessage || `'${name}' has an invalid format`);
            return string;
        }
        default:
            throw new Error(`Unsupported field type ${field.type}`);
    }
}

function pick(object, names) {
    const out = {};
    for (const name of names) out[name] = object[name];
    return out;
}

function whereClause(where = {}) {
    const parts = [];
    const params = [];
    for (const [column, value] of Object.entries(where)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
            if (value.length === 0) parts.push("0");
            else {
                parts.push(`${column} IN (${value.map(() => "?").join(", ")})`);
                params.push(...value);
            }
        } else if (value === null) parts.push(`${column} IS NULL`);
        else {
            parts.push(`${column} = ?`);
            params.push(value);
        }
    }
    return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", params };
}

/**
 * Lists every place (model, field, key) referencing a text.
 */
async function textUsages(ref) {
    const usages = [];
    for (const model of registry) {
        for (const field of model.textFields) {
            const rows = await all(
                `SELECT ${model.keyNames.join(", ")} FROM ${model.table} WHERE ${field} = ?`, [ref]
            );
            for (const row of rows) usages.push({ model: model.name, field, key: row });
        }
    }
    return usages;
}

/**
 * Deletes texts no longer referenced by any model.
 */
async function releaseTexts(refs) {
    for (const ref of new Set(refs.filter(Boolean))) {
        if ((await textUsages(ref)).length === 0) await textData.deleteText(ref);
    }
}

function defineModel(spec) {
    const keyNames = Object.keys(spec.keys);
    const fieldNames = Object.keys(spec.fields);
    const textFields = fieldNames.filter((name) => spec.fields[name].type === "text");
    const allowed = new Set([...keyNames, ...fieldNames, ...(spec.readOnly || [])]);
    const columns = [...keyNames, ...fieldNames].join(", ");
    const label = spec.label || spec.name;

    const notFound = () => new ApiError(404, `${label} not found`);

    async function findRaw(keys) {
        const where = whereClause(pick(keys, keyNames));
        return get(`SELECT ${columns} FROM ${spec.table}${where.sql}`, where.params);
    }

    async function decode(rows) {
        const texts = await textData.readTexts(rows.flatMap((row) => textFields.map((f) => row[f])));
        return rows.map((row) => {
            const out = {};
            for (const key of keyNames) out[key] = row[key];
            for (const name of fieldNames) {
                const field = spec.fields[name];
                if (field.type === "text") out[name] = row[name] == null ? { ref: null } : texts.get(row[name]);
                else if (field.type === "bool") out[name] = row[name] == null ? null : Boolean(row[name]);
                else out[name] = row[name];
            }
            return out;
        });
    }

    function checkPayload(payload) {
        if (payload == null || typeof payload !== "object" || Array.isArray(payload))
            throw new ApiError(400, "Request body must be a JSON object");
        const unknown = Object.keys(payload).filter((key) => !allowed.has(key));
        if (unknown.length) throw new ApiError(400, `Unknown field(s): ${unknown.join(", ")}`);
    }

    async function buildRow(existing, payload, ctx) {
        const row = {};
        const release = [];
        for (const name of fieldNames) {
            const field = spec.fields[name];
            const provided = payload[name] !== undefined;
            if (field.type === "text") {
                const result = await textData.writeText(existing ? existing[name] : null, payload[name], {
                    lang: ctx.lang, prefix: field.prefix, field: name,
                });
                row[name] = result.ref;
                release.push(...result.release);
                if (field.required && row[name] == null && (!existing || provided))
                    throw new ApiError(400, `'${name}' is required`);
            } else if (provided) {
                row[name] = coerce(name, field, payload[name]);
            } else if (existing) {
                row[name] = existing[name];
            } else if (field.default !== undefined) {
                row[name] = field.type === "bool" ? (field.default ? 1 : 0) : field.default;
            } else if (field.required) {
                throw new ApiError(400, `'${name}' is required`);
            } else {
                row[name] = null;
            }
        }
        return { row, release };
    }

    const model = {
        name: spec.name,
        label,
        table: spec.table,
        keyNames,
        fieldNames,
        textFields,

        /** Parses a key from a URL segment; malformed keys are reported as 404. */
        parseKey(name, raw) {
            try {
                return coerce(name, spec.keys[name], raw);
            } catch (err) {
                throw notFound();
            }
        },

        async exists(keys) {
            return Boolean(await findRaw(keys));
        },

        async list(where = {}) {
            const clause = whereClause(where);
            const rows = await all(
                `SELECT ${columns} FROM ${spec.table}${clause.sql}`
                + (spec.order ? ` ORDER BY ${spec.order}` : ""),
                clause.params
            );
            return decode(rows);
        },

        async get(keys) {
            const row = await findRaw(keys);
            if (!row) throw notFound();
            return (await decode([row]))[0];
        },

        /**
         * Creates a row. `fixedKeys` are keys set by the caller (e.g. the parent
         * project of an image). Returns the keys of the new row.
         */
        async create(fixedKeys, payload, ctx = {}) {
            checkPayload(payload);
            const keys = { ...fixedKeys };
            for (const name of keyNames) {
                const key = spec.keys[name];
                if (keys[name] !== undefined || key.auto) continue;
                if (payload[name] == null || payload[name] === "")
                    throw new ApiError(400, `'${name}' is required`);
                keys[name] = coerce(name, key, payload[name]);
            }
            if (keyNames.every((name) => keys[name] !== undefined) && await findRaw(keys))
                throw new ApiError(409, `${label} already exists`);
            for (const name of keyNames) {
                if (spec.keys[name].auto !== "max") continue;
                const scope = whereClause(pick(keys, keyNames.filter((other) => other !== name)));
                const next = await get(
                    `SELECT COALESCE(MAX(${name}), 0) + 1 AS next FROM ${spec.table}${scope.sql}`,
                    scope.params
                );
                keys[name] = next.next;
            }

            const { row, release } = await buildRow(null, payload, ctx);
            if (spec.validate) await spec.validate(row, { ...ctx, keys, isNew: true });

            const insertColumns = [...keyNames.filter((name) => keys[name] !== undefined), ...fieldNames];
            const values = insertColumns.map((column) => (keyNames.includes(column) ? keys[column] : row[column]));
            const result = await run(
                `INSERT INTO ${spec.table} (${insertColumns.join(", ")}) `
                + `VALUES (${insertColumns.map(() => "?").join(", ")})`,
                values
            );
            for (const name of keyNames) if (spec.keys[name].auto === "rowid") keys[name] = result.lastID;
            await releaseTexts(release);
            return keys;
        },

        /** Partially updates a row: fields absent from the payload are kept. */
        async update(keys, payload, ctx = {}) {
            checkPayload(payload);
            const existing = await findRaw(keys);
            if (!existing) throw notFound();
            for (const name of keyNames) {
                if (payload[name] !== undefined && String(payload[name]) !== String(existing[name]))
                    throw new ApiError(400, `'${name}' cannot be changed`);
            }
            const rowKeys = pick(existing, keyNames);
            const { row, release } = await buildRow(existing, payload, ctx);
            if (spec.validate) await spec.validate(row, { ...ctx, keys: rowKeys, isNew: false });
            const where = whereClause(rowKeys);
            await run(
                `UPDATE ${spec.table} SET ${fieldNames.map((name) => `${name} = ?`).join(", ")}${where.sql}`,
                [...fieldNames.map((name) => row[name]), ...where.params]
            );
            await releaseTexts(release);
            return rowKeys;
        },

        /** Deletes a row and any text no longer referenced afterwards. */
        async remove(keys, ctx = {}) {
            const existing = await findRaw(keys);
            if (!existing) throw notFound();
            if (spec.beforeDelete) await spec.beforeDelete(existing, ctx);
            const where = whereClause(pick(existing, keyNames));
            await run(`DELETE FROM ${spec.table}${where.sql}`, where.params);
            await releaseTexts(textFields.map((name) => existing[name]));
        },
    };

    registry.push(model);
    return model;
}

module.exports = { defineModel, textUsages, releaseTexts, normalizeBoolean };
