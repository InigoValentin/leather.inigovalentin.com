const sqlite3 = require('sqlite3');

/**
 * Connection used by the PUBLIC API. It is read-only and separate from the
 * admin connection (see admin/db.js), so public requests can never see the
 * uncommitted changes of an admin transaction, and can't write by mistake.
 * SQLite serves readers the last committed state; during an admin COMMIT a
 * reader waits (busy timeout) for a few milliseconds.
 */
let data = new sqlite3.Database(process.env.DB, sqlite3.OPEN_READONLY, (err) => {
    if (err) console.log("Error connecting to database " + process.env.DB + ": " + err.message);
    else console.log("Conected to database " + process.env.DB + " (read-only)");
});
data.configure("busyTimeout", 5000);

/**
 * SQL fragment selecting the text referenced by column `param` in `lang`
 * (falling back to the language-neutral text). It contains ONE `?`
 * placeholder: bind `data.langValue(lang)` for each fragment, in order,
 * before any other parameter. `param` must be a trusted column name.
 */
data.langQuery = function(param){
    if (!/^[a-z_]+$/.test(param)) throw new Error("Invalid column name " + param);
    return(
      "(SELECT text FROM text WHERE id = " + param + " AND (lang IS NULL OR lang = ?) "
      + "ORDER BY lang IS NULL DESC LIMIT 1) AS " + param
    );
}

data.langValue = function(lang = null){
    return lang == null ? process.env.DEFAULT_LANGUAGE : String(lang);
}

module.exports = data;
