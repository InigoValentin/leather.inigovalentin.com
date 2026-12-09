const express = require("express");
const { transaction } = require("../../data/admin/db.js");
const { normalizeBoolean } = require("../../data/admin/model.js");
const {
    project, projectImage, resolveProjectId, loadProjects, getProjectDetail,
} = require("../../data/admin/models.js");
const { context, body, locationOf, mountCollection } = require("./helpers.js");

const router = express.Router();

/**
 * GET /admin/projects
 *
 * All projects with every translation and their images. By default only root
 * projects are returned, each with a nested `children` array; ?flat=true
 * returns every project in a single list without `children`.
 */
router.get("/", async (req, res) => {
    const flat = normalizeBoolean(req.query.flat) === true;
    res.json((await loadProjects({ tree: !flat })).list);
});

/** POST /admin/projects (permalink and title required). */
router.post("/", async (req, res) => {
    const ctx = context(req);
    const payload = body(req);
    const keys = await transaction(() => project.create({}, payload, ctx));
    res.status(201).location(locationOf(req, keys.id)).json(await getProjectDetail(keys.id));
});

/** GET /admin/projects/:project (id or permalink). */
router.get("/:projectId", async (req, res) => {
    res.json(await getProjectDetail(await resolveProjectId(req.params.projectId)));
});

/** PUT|PATCH /admin/projects/:project — partial update. */
const update = async (req, res) => {
    const id = await resolveProjectId(req.params.projectId);
    const ctx = context(req);
    const payload = body(req);
    await transaction(() => project.update({ id }, payload, ctx));
    res.json(await getProjectDetail(id));
};
router.put("/:projectId", update);
router.patch("/:projectId", update);

/**
 * DELETE /admin/projects/:project
 *
 * Deletes the project, its images and their texts. Fails with 409 if it has
 * child projects unless ?cascade=true.
 */
router.delete("/:projectId", async (req, res) => {
    const id = await resolveProjectId(req.params.projectId);
    const ctx = context(req);
    await transaction(() => project.remove({ id }, ctx));
    res.status(204).end();
});

/** /admin/projects/:project/images[/:imageId] */
mountCollection(router, "/:projectId/images", {
    model: projectImage,
    param: "imageId",
    parentKeys: async (req) => ({ project: await resolveProjectId(req.params.projectId) }),
});

module.exports = router;
