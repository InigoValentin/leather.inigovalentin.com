const express = require("express");
const compression = require("compression");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const dotenv = require("dotenv");
const cors = require("cors");

dotenv.config({ path: `environment/env.${process.env.ENV}`});

const app = express();

// When running behind a reverse proxy (nginx, Apache...), set TRUST_PROXY so
// req.ip is the real client address, which the rate limiters key on. Accepts
// a hop count ("1"), "true", or Express values like "loopback".
const trustProxy = process.env.TRUST_PROXY;
if (trustProxy) {
	if (/^\d+$/.test(trustProxy)) app.set("trust proxy", Number(trustProxy));
	else if (trustProxy === "true" || trustProxy === "false") app.set("trust proxy", trustProxy === "true");
	else app.set("trust proxy", trustProxy);
}

app.use(helmet());
app.use(compression());
app.use(cors({
	origin: '*',
	methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
	allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
	optionsSuccessStatus: 204,
}));
app.use(express.json());

// Per-IP limit for the public API and assets. /admin has its own limiters.
const publicLimit = parseInt(process.env.PUBLIC_RATE_LIMIT);
app.use(rateLimit({
	windowMs: 60 * 1000,
	limit: Number.isInteger(publicLimit) && publicLimit > 0 ? publicLimit : 600,
	skip: (req) => req.path === "/admin" || req.path.startsWith("/admin/"),
	standardHeaders: "draft-8",
	legacyHeaders: false,
	message: { error: "Too many requests, slow down" },
}));

app.use(require("./routers/router.js"));

// Never leak stack traces, whatever NODE_ENV is.
app.use((err, req, res, next) => {
	if (res.headersSent) return next(err);
	console.error(err);
	res.status(err.status >= 400 && err.status < 500 ? err.status : 500)
		.json({ error: err.status >= 400 && err.status < 500 ? "Bad request" : "Internal server error" });
});

const host = process.env.HOST || "localhost";
const port = process.env.PORT || "3000";
app.listen(port, () => {console.log("Server started on " + host + ":" + port);});
