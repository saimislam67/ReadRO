if (process.env.NODE_ENV !== "test") require("dotenv").config();
const crypto = require("crypto");
const { validateEnvironment } = require("./config/env");
const config = validateEnvironment();
for (const warning of config.warnings) console.warn(`[ReadRo config] ${warning}`);
const path = require("path");
const express = require("express");
const helmet = require("helmet");
const session = require("express-session");
const rateLimit = require("express-rate-limit");
const apiRouter = require("./routes/api");
const adminRouter = require("./routes/admin");
const pagesRouter = require("./routes/pages");
const { startScheduler } = require("./jobs/sync");
const { logSafeError, toSafeError } = require("./utils/errors");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  name: "readro_admin",
  secret: config.SESSION_SECRET || crypto.randomBytes(48).toString("hex"),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 8 * 60 * 60 * 1000
  }
}));

app.use("/api", rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: "draft-7" }));
app.use("/api", apiRouter);
function hasValidCsrfToken(req) {
  const expected = req.session?.csrfToken;
  const provided = req.get("x-csrf-token");
  if (typeof expected !== "string" || typeof provided !== "string") return false;
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  return expectedBytes.length === providedBytes.length &&
    crypto.timingSafeEqual(expectedBytes, providedBytes);
}

app.use("/api/admin", (req, res, next) => {
  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
      req.path !== "/login" &&
      !hasValidCsrfToken(req)) {
    return res.status(403).json({ error: "Invalid CSRF token" });
  }
  next();
});
app.use("/api/admin", adminRouter);

app.use(express.static(path.join(__dirname, ".."), {
  dotfiles: "deny",
  extensions: ["html"]
}));
app.use(pagesRouter);

app.use((err, req, res, next) => {
  const safeError = err instanceof Error && err.name === "ReadRoError"
    ? err
    : toSafeError(err, "HTTP request");
  if (res.headersSent) return next(safeError);
  logSafeError(console, "http_request_failed", safeError);
  const status = safeError.status || 500;
  res.status(status).json({
    error: status >= 500 ? "Internal server error" : safeError.message
  });
});

if (process.env.NODE_ENV !== "test") startScheduler();
module.exports = app;
