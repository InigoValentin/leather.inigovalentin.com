const { validateKey } = require("./apiKeyStore.js");

/**
 * Reads the API key from the request headers: "X-API-Key: <key>" or
 * "Authorization: Bearer <key>". Query parameters are deliberately not
 * accepted, since URLs end up in logs, proxies and browser history.
 */
function readApiKey(req) {
    const xApiKey = req.get("x-api-key");
    if (xApiKey) return xApiKey.trim();

    const authorization = req.get("authorization") || "";
    if (authorization.toLowerCase().startsWith("bearer ")) {
        return authorization.slice(7).trim();
    }
    return null;
}

async function requireApiKey(req, res, next) {
    try {
        const valid = await validateKey(readApiKey(req));
        if (!valid) {
            res.status(401).json({ error: "Invalid or missing API key" });
            return;
        }
        next();
    } catch (error) {
        console.error("Unable to validate API key: " + error.message);
        res.status(500).json({ error: "Unable to validate API key" });
    }
}

module.exports = {
    requireApiKey,
    readApiKey,
};
