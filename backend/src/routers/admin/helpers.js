const { transaction } = require("../../data/admin/db.js");
const { ApiError } = require("../../data/admin/errors.js");
const { resolveLang } = require("../../data/admin/textData.js");
const { normalizeBoolean } = require("../../data/admin/model.js");

/** Write context shared by all admin endpoints (?lang and ?cascade). */
function context(req) {
    return {
        lang: resolveLang(req.query.lang),
        cascade: normalizeBoolean(req.query.cascade) === true,
    };
}

function body(req) {
    const payload = req.body;
    if (payload == null) return {};
    if (typeof payload !== "object" || Array.isArray(payload))
        throw new ApiError(400, "Request body must be a JSON object");
    return payload;
}

function locationOf(req, id) {
    return `${req.originalUrl.split("?")[0].replace(/\/$/, "")}/${encodeURIComponent(id)}`;
}

/**
 * Mounts a full CRUD collection for `model` on `path`:
 *
 *   GET    path            list
 *   POST   path            create  -> 201 + Location
 *   GET    path/:param     read
 *   PUT    path/:param     partial update (PATCH is an alias)
 *   DELETE path/:param     delete  -> 204
 *
 * `parentKeys(req)` returns the keys fixed by the URL (e.g. the project an
 * image belongs to); `keyName` is the key addressed by `:param`.
 */
function mountCollection(router, path, { model, param, keyName = "id", parentKeys = async () => ({}) }) {
    const itemPath = `${path}/:${param}`;
    const itemKeys = async (req) => ({
        ...(await parentKeys(req)),
        [keyName]: model.parseKey(keyName, req.params[param]),
    });

    router.get(path, async (req, res) => {
        res.json(await model.list(await parentKeys(req)));
    });

    router.post(path, async (req, res) => {
        const fixed = await parentKeys(req);
        const ctx = context(req);
        const payload = body(req);
        const keys = await transaction(() => model.create(fixed, payload, ctx));
        res.status(201).location(locationOf(req, keys[keyName])).json(await model.get(keys));
    });

    router.get(itemPath, async (req, res) => {
        res.json(await model.get(await itemKeys(req)));
    });

    const update = async (req, res) => {
        const keys = await itemKeys(req);
        const ctx = context(req);
        const payload = body(req);
        const updated = await transaction(() => model.update(keys, payload, ctx));
        res.json(await model.get(updated));
    };
    router.put(itemPath, update);
    router.patch(itemPath, update);

    router.delete(itemPath, async (req, res) => {
        const keys = await itemKeys(req);
        const ctx = context(req);
        await transaction(() => model.remove(keys, ctx));
        res.status(204).end();
    });
}

function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) {
        res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) });
        return;
    }
    if (err && err.code === "SQLITE_CONSTRAINT") {
        res.status(409).json({ error: "Constraint violation", details: err.message });
        return;
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
}

module.exports = { context, body, locationOf, mountCollection, errorHandler };
