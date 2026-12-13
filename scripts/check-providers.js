const path = require("path");
const { toSafeError } = require("../server/utils/errors");
const sourceRegistry = require("../server/integrations/source-registry");

async function checkProviders(adapters = sourceRegistry) {
  const results = [];
  for (const adapter of Object.values(adapters)) {
    const name = adapter.definition.name;
    if (adapter.definition.mode === "publisher-links-only") {
      results.push({ name, status: "link-only", message: "No API request made; provider links are managed manually." });
      continue;
    }
    if (!adapter.isConfigured()) {
      results.push({
        name,
        status: "configuration-required",
        message: `Set ${adapter.definition.requiredEnv} on the server to test this provider.`
      });
      continue;
    }
    try {
      await adapter.testConnection();
      results.push({
        name,
        status: "reachable",
        message: "Read-only metadata endpoint responded. No catalogue sync or database write was performed."
      });
    } catch (error) {
      const safeError = toSafeError(error, `Test ${name}`);
      results.push({ name, status: "unavailable", message: safeError.message });
    }
  }
  return results;
}

async function main() {
  require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
  const results = await checkProviders();
  for (const result of results) {
    console.log(`${result.name}: ${result.status} — ${result.message}`);
  }
}

if (require.main === module) {
  main().catch(() => {
    console.error("Provider connectivity checks failed before completing.");
    process.exitCode = 1;
  });
}

module.exports = { checkProviders };
