const { run, get, all } = require("./db.js");
const { ApiError } = require("./errors.js");

/**
 * Multilanguage texts.
 *
 * Every translatable column stores a reference to `text.id`. The `text` table
 * holds one row per language; a row with `lang IS NULL` is language-neutral
 * and is exposed in the API under the key "all".
 *
 * API representation of a translatable field:
 *     { "ref": "PROJECT_BELT_TITLE", "es": "Cinturón", "en": "Belt", "eu": "Gerriko" }
 *     { "ref": "PROJECT_DITTY_BAG_TITLE", "all": "Ditty Bag" }
 *     { "ref": null }                                     (field not set)
 *
 * Accepted input for a translatable field:
 *     "Belt"                     -> sets the language given by ?lang (default
 *                                   language if absent; ?lang=all for neutral)
 *     { "en": "Belt", "es": .. } -> merges these translations; a null or ""
 *                                   value removes that language
 *     { "ref": "SOME_ID", ... }  -> links the field to text SOME_ID (and merges
 *                                   any translations given into it)
 *     null                       -> clears the field
 *
 * "all" and language-specific translations are mutually exclusive: setting
 * "all" removes the per-language rows, and setting a language removes "all".
 */

const NEUTRAL = "all";
const REF_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;

function languages() {
    return (process.env.AVAILABLE_LANGUAGES || process.env.DEFAULT_LANGUAGE || "")
        .split(/\s+/)
        .filter(Boolean)
        .map((lang) => lang.toLowerCase());
}

function defaultLanguage() {
    return (process.env.DEFAULT_LANGUAGE || languages()[0] || NEUTRAL).toLowerCase();
}

function resolveLang(lang) {
    if (lang == null || lang === "") return defaultLanguage();
    const code = String(lang).toLowerCase();
    if (code === NEUTRAL || languages().includes(code)) return code;
    throw new ApiError(
        400, `Unsupported language '${lang}'. Use one of: ${[...languages(), NEUTRAL].join(", ")}`
    );
}

function validateRef(ref, label = "ref") {
    if (typeof ref !== "string" || !REF_PATTERN.test(ref))
        throw new ApiError(400, `'${label}' must match ${REF_PATTERN}`);
    return ref;
}

/**
 * Reads the translations of many text references at once.
 * Returns a Map ref -> { ref, <lang>: text, ... }.
 */
async function readTexts(refs) {
    const ids = [...new Set(refs.filter((ref) => ref != null))];
    const map = new Map(ids.map((id) => [id, { ref: id }]));
    for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const rows = await all(
            `SELECT id, lang, text FROM text WHERE id IN (${chunk.map(() => "?").join(", ")})`
            + " ORDER BY id, lang",
            chunk
        );
        for (const row of rows) map.get(row.id)[row.lang == null ? NEUTRAL : row.lang] = row.text;
    }
    return map;
}

async function readText(ref) {
    if (ref == null) return { ref: null };
    return (await readTexts([ref])).get(ref);
}

async function textExists(ref) {
    return Boolean(await get("SELECT 1 AS found FROM text WHERE id = ? LIMIT 1", [ref]));
}

/**
 * Normalizes client input for a translatable field.
 * Returns undefined (no change), null (clear) or { ref, translations }.
 */
function parseTextInput(value, lang, field) {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value === "string" || typeof value === "number") {
        const text = String(value);
        return { ref: undefined, translations: { [resolveLang(lang)]: text === "" ? null : text } };
    }
    if (typeof value !== "object" || Array.isArray(value))
        throw new ApiError(400, `'${field}' must be a string, an object of translations or null`);

    const translations = {};
    let ref;
    for (const [key, text] of Object.entries(value)) {
        if (key === "ref") {
            if (text != null) ref = validateRef(text, `${field}.ref`);
            continue;
        }
        const code = key.toLowerCase();
        if (code !== NEUTRAL && !languages().includes(code))
            throw new ApiError(400, `Unsupported language '${key}' in '${field}'`);
        if (text !== null && typeof text !== "string")
            throw new ApiError(400, `'${field}.${key}' must be a string or null`);
        translations[code] = text === "" ? null : text;
    }
    const hasNeutral = translations[NEUTRAL] != null;
    const hasSpecific = Object.entries(translations).some(([code, t]) => code !== NEUTRAL && t != null);
    if (hasNeutral && hasSpecific)
        throw new ApiError(400, `'${field}' cannot mix '${NEUTRAL}' with language-specific translations`);
    return { ref, translations };
}

/**
 * Upserts/removes translations of a text. Returns true if the text still has
 * at least one translation afterwards.
 */
async function applyTranslations(ref, translations) {
    for (const [code, text] of Object.entries(translations)) {
        const lang = code === NEUTRAL ? null : code;
        if (text == null) {
            await run("DELETE FROM text WHERE id = ? AND lang IS ?", [ref, lang]);
            continue;
        }
        // Neutral and per-language translations are mutually exclusive.
        if (lang === null) await run("DELETE FROM text WHERE id = ? AND lang IS NOT NULL", [ref]);
        else await run("DELETE FROM text WHERE id = ? AND lang IS NULL", [ref]);
        const updated = await run("UPDATE text SET text = ? WHERE id = ? AND lang IS ?", [text, ref, lang]);
        if (updated.changes === 0)
            await run("INSERT INTO text (id, lang, text) VALUES (?, ?, ?)", [ref, lang, text]);
    }
    return textExists(ref);
}

async function generateRef(prefix = "TEXT") {
    for (;;) {
        const ref = `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
            .toUpperCase();
        if (!(await textExists(ref))) return ref;
    }
}

/**
 * Writes a translatable field.
 *
 * @param currentRef  Reference currently stored in the column (or null).
 * @param value       Client input (see top of file).
 * @param options     { lang, prefix, field }
 * @return { ref, release } where `ref` must be stored in the column and
 *         `release` lists references that may have become orphaned.
 */
async function writeText(currentRef, value, { lang, prefix = "TEXT", field = "text" } = {}) {
    const input = parseTextInput(value, lang, field);
    if (input === undefined) return { ref: currentRef ?? null, release: [] };
    if (input === null) return { ref: null, release: currentRef ? [currentRef] : [] };

    const release = [];
    let ref = currentRef;
    if (input.ref && input.ref !== currentRef) {
        if (currentRef) release.push(currentRef);
        ref = input.ref;
    }
    if (!ref) ref = await generateRef(prefix);
    const exists = await applyTranslations(ref, input.translations);
    return { ref: exists ? ref : null, release };
}

/**
 * Lists texts, optionally filtered by a substring of the id or any translation.
 */
async function listTexts(search = null) {
    const rows = search
        ? await all(
            "SELECT id, lang, text FROM text WHERE id IN "
            + "(SELECT id FROM text WHERE id LIKE ? OR text LIKE ?) ORDER BY id, lang",
            [`%${search}%`, `%${search}%`]
          )
        : await all("SELECT id, lang, text FROM text ORDER BY id, lang");
    const map = new Map();
    for (const row of rows) {
        if (!map.has(row.id)) map.set(row.id, { ref: row.id });
        map.get(row.id)[row.lang == null ? NEUTRAL : row.lang] = row.text;
    }
    return [...map.values()];
}

async function deleteText(ref) {
    return (await run("DELETE FROM text WHERE id = ?", [ref])).changes > 0;
}

module.exports = {
    NEUTRAL,
    languages,
    resolveLang,
    validateRef,
    readText,
    readTexts,
    textExists,
    writeText,
    listTexts,
    deleteText,
};
