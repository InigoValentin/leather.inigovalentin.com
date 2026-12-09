const express = require("express");
const { transaction } = require("../../data/admin/db.js");
const { profile, profileImage, profileText, getProfileDetail } = require("../../data/admin/models.js");
const { context, body, mountCollection } = require("./helpers.js");

const router = express.Router();

/** GET /admin/profile — profile with all its images and texts. */
router.get("/", async (req, res) => {
    res.json(await getProfileDetail());
});

/** PUT|PATCH /admin/profile — partial update; creates the profile if missing. */
const update = async (req, res) => {
    const ctx = context(req);
    const payload = body(req);
    await transaction(async () => {
        const [existing] = await profile.list();
        if (existing) await profile.update({ rowid: existing.rowid }, payload, ctx);
        else await profile.create({}, payload, ctx);
    });
    res.json(await getProfileDetail());
};
router.put("/", update);
router.patch("/", update);

/** /admin/profile/images[/:imageId] */
mountCollection(router, "/images", { model: profileImage, param: "imageId" });

/** /admin/profile/texts[/:textId] — `id` (e.g. "BIO") is required on create. */
mountCollection(router, "/texts", { model: profileText, param: "textId" });

module.exports = router;
