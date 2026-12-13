require("dotenv").config();
const { logSafeError, toSafeError } = require("./server/utils/errors");

const port = Number(process.env.PORT || 3000);
try {
  const app = require("./server/app");
  const server = app.listen(port, () => {
    console.log(`ReadRo listening on http://localhost:${port}`);
  });
  server.on("error", (error) => {
    logSafeError(console, "server_listen_failed", error, "Start HTTP server");
    process.exitCode = 1;
  });
} catch (error) {
  logSafeError(console, "startup_failed", toSafeError(error, "Start ReadRo"));
  process.exitCode = 1;
}
