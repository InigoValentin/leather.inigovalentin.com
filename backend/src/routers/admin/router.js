const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { requireApiKey } = require("../../data/apiKeyData.js");
const { languages, NEUTRAL } = require("../../data/admin/textData.js");
const { errorHandler } = require("./helpers.js");

/**
 * Admin REST API. Every endpoint requires an API key (X-API-Key header,
 * "Authorization: Bearer <key>" or ?api_key=).
 *
 * Translatable fields are returned as { ref, <lang>: text, ... } and accept a
 * string (stored in ?lang, default language otherwise) or an object of
 * translations. See src/data/admin/textData.js.
 */
const router = express.Router();

function positiveInt(value, fallback) {
    const number = parseInt(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
}

// Per-IP limits. Behind a reverse proxy, set TRUST_PROXY so the client IP is
// used instead of the proxy's (otherwise every client shares one bucket).
// Only failed authentications (401) count towards the failure limit; once it
// is reached, the IP is blocked from /admin until the window expires.
router.use(rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: positiveInt(process.env.ADMIN_AUTH_FAILURE_LIMIT, 10),
    requestWasSuccessful: (req, res) => res.statusCode !== 401,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many failed authentication attempts, try again later" },
}));
router.use(rateLimit({
    windowMs: 60 * 1000,
    limit: positiveInt(process.env.ADMIN_RATE_LIMIT, 300),
    standardHeaders: false,
    legacyHeaders: false,
    message: { error: "Too many requests, slow down" },
}));
router.use(requireApiKey);

router.get("/", (req, res) => {
    res.json({
        languages: languages(),
        defaultLanguage: process.env.DEFAULT_LANGUAGE,
        neutralLanguage: NEUTRAL,
        resources: [
            "/admin/projects",
            "/admin/projects/:project/images",
            "/admin/profile",
            "/admin/profile/images",
            "/admin/profile/texts",
            "/admin/texts",
            "/admin/assets",
        ],
    });
});

router.use("/projects", require("./projectRouter.js"));
router.use("/profile", require("./profileRouter.js"));
router.use("/texts", require("./textRouter.js"));
router.use("/assets", require("./assetRouter.js"));

router.use((req, res) => {
    res.status(404).json({ error: "Not found" });
});
router.use(errorHandler);

module.exports = router;
