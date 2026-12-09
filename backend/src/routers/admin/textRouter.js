const express = require("express");
const { transaction } = require("../../data/admin/db.js");
const { ApiError } = require("../../data/admin/errors.js");
const textData = require("../../data/admin/textData.js");
const { textUsages } = require("../../data/admin/model.js");
const { context, body } = require("./helpers.js");

/**
 * Raw access to the translation table, for texts shared between models or
 * bulk translation work. Model endpoints are usually more convenient.
 */
const router = express.Router();

/** GET /admin/texts[?q=search] */
router.get("/", async (req, res) => {
    const search = typeof req.query.q === "string" && req.query.q !== "" ? req.query.q : null;
    res.json(await textData.listTexts(search));
});

/** GET /admin/texts/:ref — translations plus the models using the text. */
router.get("/:ref", async (req, res) => {
    const ref = textData.validateRef(req.params.ref);
    if (!(await textData.textExists(ref))) throw new ApiError(404, "Text not found");
    res.json({ ...(await textData.readText(ref)), usedBy: await textUsages(ref) });
});

/**
 * PUT|PATCH /admin/texts/:ref — merges translations into the text, creating
 * it if needed. Body: { "es": "...", "en": "..." }; null/"" removes a language.
 */
const update = async (req, res) => {
    const ref = textData.validateRef(req.params.ref);
    const ctx = context(req);
    const payload = body(req);
    if (payload.ref != null && payload.ref !== ref)
        throw new ApiError(400, "'ref' in the body must match the URL");
    const created = await transaction(async () => {
        const existed = await textData.textExists(ref);
        await textData.writeText(ref, payload, { lang: ctx.lang, field: "text" });
        return !existed && (await textData.textExists(ref));
    });
    res.status(created ? 201 : 200).json(await textData.readText(ref));
};
router.put("/:ref", update);
router.patch("/:ref", update);

/** DELETE /admin/texts/:ref — refused with 409 while a model uses it. */
router.delete("/:ref", async (req, res) => {
    const ref = textData.validateRef(req.params.ref);
    await transaction(async () => {
        const usages = await textUsages(ref);
        if (usages.length) throw new ApiError(409, "Text is in use", { usedBy: usages });
        if (!(await textData.deleteText(ref))) throw new ApiError(404, "Text not found");
    });
    res.status(204).end();
});

module.exports = router;
