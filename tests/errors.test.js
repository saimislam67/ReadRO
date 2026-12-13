const test = require("node:test");
const assert = require("node:assert/strict");
const { asyncHandler, toSafeError } = require("../server/utils/errors");
const { executeSupabaseQuery } = require("../server/database/store");
const { runAllSources, runScheduledSync, runSource } = require("../server/jobs/sync");

test("Supabase error objects become safe diagnostic Error instances", () => {
  const error = toSafeError({
    code: "PGRST000",
    status: 503,
    message: "Request failed password=do-not-log sb_secret_private postgres://user:pass@db.example.org/postgres"
  }, "Load sources");

  assert.ok(error instanceof Error);
  assert.equal(error.name, "ReadRoError");
  assert.equal(error.code, "PGRST000");
  assert.equal(error.status, 503);
  assert.match(error.message, /Load sources failed \(PGRST000\)/);
  assert.doesNotMatch(error.message, /do-not-log|sb_secret_private|user:pass/);
});

test("Supabase query rejection is normalized instead of throwing a plain object", async () => {
  await assert.rejects(
    executeSupabaseQuery("Load sources", async () => {
      return { data: null, error: { code: "PGRST301", message: "permission denied" } };
    }),
    (error) => error instanceof Error && error.code === "PGRST301" && /Load sources/.test(error.message)
  );
});

test("scheduled synchronization catches the startup source-query rejection", async () => {
  const diagnostics = [];
  const result = await runScheduledSync({
    sync: () => runAllSources({
      database: {
        enabled: true,
        list: async () => { throw { code: "PGRST000", message: "database temporarily unavailable" }; }
      },
      sourceRegistry: {}
    }),
    logger: { error: (...args) => diagnostics.push(args) }
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /Scheduled synchronization failed \(PGRST000\)/);
  assert.equal(diagnostics.length, 1);
  assert.equal(diagnostics[0][0], "[ReadRo] scheduled_sync_failed");
});

test("source request failure and sync-log failure are safely reported without rejecting", async () => {
  const diagnostics = [];
  const result = await runSource(
    { slug: "example-source", automatic_publishing: false },
    {
      sourceRegistry: {
        "example-source": {
          definition: { name: "Example source", type: "book" },
          testConnection: async () => { throw { status: 502, message: "provider unavailable" }; },
          fetchRecords: async () => []
        }
      },
      database: {
        insert: async () => { throw { code: "08006", message: "database connection unavailable" }; }
      },
      logger: { error: (...args) => diagnostics.push(args) }
    }
  );

  assert.equal(result.status, "failed");
  assert.match(result.error_details, /Synchronize example-source failed/);
  assert.equal(diagnostics.length, 2);
  assert.equal(diagnostics[0][0], "[ReadRo] source_sync_failed");
  assert.equal(diagnostics[1][0], "[ReadRo] source_sync_log_write_failed");
});

test("Express async handler forwards rejected plain objects to error middleware", async () => {
  let forwarded;
  const handler = asyncHandler(async () => { throw { code: "PGRST000", message: "query rejected" }; });
  await handler({}, {}, (error) => { forwarded = error; });
  assert.equal(forwarded.code, "PGRST000");
});
