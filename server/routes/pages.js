const path = require("path");
const express = require("express");
const router = express.Router();

const root = path.join(__dirname, "..", "..");
router.get("/", (req, res) => res.sendFile(path.join(root, "index.html")));
router.get("/pages/:page", (req, res, next) => {
  const file = path.join(root, "pages", `${req.params.page}.html`);
  res.sendFile(file, (error) => error ? next(error) : undefined);
});
router.get("/admin/:page", (req, res, next) => {
  const file = path.join(root, "admin", `${req.params.page}.html`);
  res.sendFile(file, (error) => error ? next(error) : undefined);
});

router.use((req, res) => res.status(404).sendFile(path.join(root, "pages", "404.html")));
module.exports = router;
