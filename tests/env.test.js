const test = require("node:test");
const assert = require("node:assert/strict");
const { validateEnvironment } = require("../server/config/env");

const production = {
  NODE_ENV: "production",
  PORT: "3000",
  SESSION_SECRET: "test-only-secret-that-is-long-enough-123456",
  SUPABASE_URL: "https://readro-test.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-only-service-role-key"
};

test("development config allows missing Supabase with explicit warnings", () => {
  const config = validateEnvironment({ NODE_ENV: "development" });
  assert.equal(config.PORT, 3000);
  assert.equal(config.supabaseConfigured, false);
  assert.ok(config.warnings.length > 0);
});

test("production config reports all missing mandatory settings safely", () => {
  assert.throws(
    () => validateEnvironment({ NODE_ENV: "production" }),
    /SESSION_SECRET.*SUPABASE_URL.*SUPABASE_SERVICE_ROLE_KEY/
  );
});

test("valid production config is accepted", () => {
  const config = validateEnvironment(production);
  assert.equal(config.supabaseConfigured, true);
  assert.deepEqual(config.warnings, []);
});

test("production rejects a short session secret", () => {
  assert.throws(
    () => validateEnvironment({ ...production, SESSION_SECRET: "too-short" }),
    /SESSION_SECRET must contain at least 32 characters/
  );
});

test("production rejects a non-HTTPS Supabase URL", () => {
  assert.throws(
    () => validateEnvironment({ ...production, SUPABASE_URL: "http://readro-test.supabase.co" }),
    /SUPABASE_URL must use HTTPS/
  );
});

test("administrator username and password must be configured together", () => {
  assert.throws(
    () => validateEnvironment({ ...production, ADMIN_USERNAME: "operator" }),
    /ADMIN_USERNAME and ADMIN_PASSWORD must be set together/
  );
});

test("short fallback administrator password is rejected", () => {
  assert.throws(
    () => validateEnvironment({ ...production, ADMIN_USERNAME: "operator", ADMIN_PASSWORD: "short" }),
    /ADMIN_PASSWORD must contain at least 12 characters/
  );
});

test("invalid port produces an error without exposing configuration values", () => {
  assert.throws(
    () => validateEnvironment({ ...production, PORT: "not-a-port" }),
    /Invalid environment configuration for: PORT/
  );
});
