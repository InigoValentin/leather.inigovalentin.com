const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { ApiError } = require("../../data/admin/errors.js");

/**
 * Asset uploads.
 *
 *   POST /admin/assets?dir=projects/belt&name=photo.jpg
 *
 * The body is the raw file (any Content-Type). The file is stored under
 * assets/images/<dir>/ and, for images, scaled copies are generated in
 * assets/images_scaled/x<width>/ (same widths as assets/generate_srcsets.sh).
 * Responds 201 with { path }, the value to use as an image's `path`.
 * Existing files are never overwritten: a numeric suffix is added instead.
 */
const router = express.Router();

const ROOT = path.join(__dirname, "..", "..", "..", "assets");
const SEGMENT = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
const VIDEO_EXT = new Set([".mp4", ".webm", ".ogv"]);
const WIDTHS = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
const MAX_BYTES = 25 * 1024 * 1024;

function sanitizeName(name) {
    const ext = path.extname(String(name || "")).toLowerCase();
    if (!IMAGE_EXT.has(ext) && !VIDEO_EXT.has(ext))
        throw new ApiError(400, `Unsupported file type '${ext}'`);
    const base = path.basename(String(name), path.extname(String(name)))
        .toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return { base: base || "file", ext };
}

function sanitizeDir(dir) {
    const segments = String(dir || "").split("/").filter(Boolean);
    if (!segments.length || !SEGMENT.test(segments[0]) || !["projects", "profile"].includes(segments[0]))
        throw new ApiError(400, "'dir' must start with 'projects' or 'profile'");
    if (segments.some((s) => !SEGMENT.test(s))) throw new ApiError(400, "Invalid 'dir'");
    return segments;
}

function scale(source, target, width) {
    return new Promise((resolve) => {
        execFile("convert", [source, "-resize", `${width}x${width}>`, target], (err) => {
            if (err) console.error(`Could not scale ${source} to ${width}:`, err.message);
            resolve(!err);
        });
    });
}

router.post(
    "/",
    express.raw({ type: () => true, limit: MAX_BYTES }),
    async (req, res) => {
        const segments = sanitizeDir(req.query.dir);
        const { base, ext } = sanitizeName(req.query.name);
        if (!Buffer.isBuffer(req.body) || req.body.length === 0)
            throw new ApiError(400, "Empty file");

        const dir = path.join(ROOT, "images", ...segments);
        await fs.mkdir(dir, { recursive: true });

        let name = `${base}${ext}`;
        let handle;
        for (let n = 2; !handle; n++) {
            try {
                handle = await fs.open(path.join(dir, name), "wx");
            } catch (err) {
                if (err.code !== "EEXIST") throw err;
                name = `${base}-${n}${ext}`;
            }
        }
        try {
            await handle.writeFile(req.body);
        } finally {
            await handle.close();
        }

        if (IMAGE_EXT.has(ext)) {
            await Promise.all(WIDTHS.map(async (width) => {
                const scaledDir = path.join(ROOT, "images_scaled", `x${width}`, ...segments);
                await fs.mkdir(scaledDir, { recursive: true });
                return scale(path.join(dir, name), path.join(scaledDir, name), width);
            }));
        }

        const publicPath = `/assets/images/${[...segments, name].join("/")}`;
        res.status(201).location(publicPath).json({ path: publicPath, video: VIDEO_EXT.has(ext) });
    }
);

module.exports = router;
