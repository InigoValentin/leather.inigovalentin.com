const { get, all } = require("./db.js");
const { ApiError } = require("./errors.js");
const { defineModel } = require("./model.js");

const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
// Permalinks share the URL segment with numeric ids, so they can't be all digits.
const PERMALINK_PATTERN = /^(?!\d+$)[a-z0-9][a-z0-9_-]{0,127}$/;

/** Single-row table; addressed through SQLite's implicit rowid. */
const profile = defineModel({
    name: "profile",
    label: "Profile",
    table: "profile",
    keys: { rowid: { type: "int", auto: "rowid" } },
    fields: {
        first_name: { type: "string", required: true },
        last_name: { type: "string", nullable: true },
        display_name: { type: "string", nullable: true },
    },
    readOnly: ["images", "texts"],
    order: "rowid",
});

const profileImage = defineModel({
    name: "profile_image",
    label: "Profile image",
    table: "profile_image",
    keys: { id: { type: "int", auto: "rowid" } },
    fields: {
        path: { type: "string", required: true },
        title: { type: "text", prefix: "PROFILE_IMAGE" },
        priority: { type: "int", default: 0 },
        visible: { type: "bool", default: true },
    },
    order: "priority, id",
});

const profileText = defineModel({
    name: "profile_text",
    label: "Profile text",
    table: "profile_text",
    keys: {
        id: {
            type: "string",
            pattern: KEY_PATTERN,
            patternMessage: "'id' may only contain letters, digits, '_' and '-'",
        },
    },
    fields: {
        content: { type: "text", prefix: "PROFILE" },
        priority: { type: "int", default: 0 },
        home: { type: "bool", default: false },
        profile: { type: "bool", default: false },
        visible: { type: "bool", default: true },
    },
    order: "priority, id",
});

const projectImage = defineModel({
    name: "project_image",
    label: "Image",
    table: "project_image",
    keys: {
        project: { type: "int" },
        id: { type: "int", auto: "max" },
    },
    fields: {
        home: { type: "bool", default: false },
        path: { type: "string", required: true },
        video: { type: "bool", default: false },
        title: { type: "text", prefix: "IMG_TITLE" },
        description: { type: "text", prefix: "IMG_DESCRIPTION" },
        priority: { type: "int", default: 0 },
        visible: { type: "bool", default: true },
    },
    order: "priority, id",
});

const project = defineModel({
    name: "project",
    label: "Project",
    table: "project",
    keys: { id: { type: "int", auto: "rowid" } },
    fields: {
        parent: { type: "int", nullable: true, default: null },
        permalink: {
            type: "string",
            required: true,
            pattern: PERMALINK_PATTERN,
            patternMessage: "'permalink' must be lowercase letters, digits, '-' or '_', and not only digits",
        },
        title: { type: "text", required: true, prefix: "PROJECT_TITLE" },
        description: { type: "text", prefix: "PROJECT_DESCRIPTION" },
        priority: { type: "int", default: 0 },
        visible: { type: "bool", default: true },
    },
    readOnly: ["children", "images"],
    order: "priority, id",

    async validate(row, { keys, isNew }) {
        const clash = await get(
            "SELECT id FROM project WHERE permalink = ? AND id IS NOT ?",
            [row.permalink, isNew ? null : keys.id]
        );
        if (clash) throw new ApiError(409, `Permalink '${row.permalink}' is already used by project ${clash.id}`);

        // Parent must exist and must not create a cycle.
        let current = row.parent;
        const seen = new Set();
        while (current != null && !seen.has(current)) {
            if (!isNew && current === keys.id)
                throw new ApiError(400, "A project cannot be its own ancestor");
            seen.add(current);
            const parent = await get("SELECT parent FROM project WHERE id = ?", [current]);
            if (!parent) throw new ApiError(400, `Parent project ${current} does not exist`);
            current = parent.parent;
        }
    },

    async beforeDelete(row, ctx) {
        const children = await all("SELECT id FROM project WHERE parent = ?", [row.id]);
        if (children.length && !ctx.cascade)
            throw new ApiError(409, "Project has child projects; delete them first or use ?cascade=true", {
                children: children.map((child) => child.id),
            });
        for (const child of children) await project.remove({ id: child.id }, ctx);
        const images = await all("SELECT project, id FROM project_image WHERE project = ?", [row.id]);
        for (const image of images) await projectImage.remove(image, ctx);
    },
});

/**
 * Resolves a project URL segment (numeric id or permalink) to its id.
 */
async function resolveProjectId(idOrPermalink) {
    const value = String(idOrPermalink);
    const row = /^\d+$/.test(value)
        ? await get("SELECT id FROM project WHERE id = ?", [Number(value)])
        : await get("SELECT id FROM project WHERE permalink = ?", [value]);
    if (!row) throw new ApiError(404, "Project not found");
    return row.id;
}

/**
 * Loads all projects with their images. With `tree`, each project gets a
 * `children` array and only root projects are returned.
 */
async function loadProjects({ tree = true } = {}) {
    const [projects, images] = await Promise.all([project.list(), projectImage.list()]);
    const byId = new Map(projects.map((p) => [p.id, { ...p, images: [] }]));
    for (const image of images) {
        const owner = byId.get(image.project);
        if (owner) owner.images.push(image);
    }
    if (!tree) return { byId, list: [...byId.values()] };

    for (const p of byId.values()) p.children = [];
    const roots = [];
    for (const p of byId.values()) {
        const parent = p.parent != null ? byId.get(p.parent) : null;
        if (parent) parent.children.push(p);
        else roots.push(p);
    }
    return { byId, list: roots };
}

async function getProjectDetail(id) {
    const { byId } = await loadProjects({ tree: true });
    const found = byId.get(id);
    if (!found) throw new ApiError(404, "Project not found");
    return found;
}

async function getProfileDetail() {
    const [row] = await profile.list();
    if (!row) throw new ApiError(404, "Profile not found");
    const { rowid, ...data } = row;
    data.images = await profileImage.list();
    data.texts = await profileText.list();
    return data;
}

module.exports = {
    profile,
    profileImage,
    profileText,
    project,
    projectImage,
    resolveProjectId,
    loadProjects,
    getProjectDetail,
    getProfileDetail,
};
