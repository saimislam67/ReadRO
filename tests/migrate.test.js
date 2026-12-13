const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const {
  getDatabaseUrl,
  discoverMigrations,
  runMigrations,
  loadCaCertificate,
  postgresClientConfig
} = require("../scripts/migrate");

function createFakeClient({ failOnSql = false } = {}) {
  const applied = new Map();
  const statements = [];
  return {
    applied,
    statements,
    async query(sql, params = []) {
      const normalized = sql.trim();
      statements.push(normalized);
      if (normalized === "SELECT checksum FROM public.readro_schema_migrations WHERE name = $1") {
        return { rows: applied.has(params[0]) ? [{ checksum: applied.get(params[0]) }] : [] };
      }
      if (normalized.startsWith("INSERT INTO public.readro_schema_migrations")) {
        applied.set(params[0], params[1]);
        return { rows: [] };
      }
      if (normalized === "BROKEN SQL" || (failOnSql && normalized === "CREATE TABLE example (id integer)")) {
        throw new Error("database detail must not be surfaced");
      }
      return { rows: [] };
    }
  };
}

test("DATABASE_URL is required and errors do not reveal its value", () => {
  assert.throws(() => getDatabaseUrl({}), /DATABASE_URL is required/);
  assert.throws(() => getDatabaseUrl({ DATABASE_URL: "not-a-url" }), /valid PostgreSQL connection URL/);
  assert.throws(() => getDatabaseUrl({ DATABASE_URL: "https://user:secret@example.com/db" }), /postgres:\/\/ or postgresql:\/\//);
});

test("DATABASE_URL requires host, username, password, and database", () => {
  assert.throws(
    () => getDatabaseUrl({ DATABASE_URL: "postgresql://user@db.example.com/postgres" }),
    /host, username, password, and database name/
  );
  assert.throws(
    () => getDatabaseUrl({ DATABASE_URL: "postgresql://user:replace-with-password@db.example.com/postgres" }),
    /contains a placeholder/
  );
});

test("PostgreSQL connection config verifies the supplied Supabase CA certificate", () => {
  const config = postgresClientConfig("postgresql://readro:p%40ss@db.example.com:5432/postgres?sslmode=require", "production");
  assert.equal(config.host, "db.example.com");
  assert.equal(config.password, "p@ss");
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.match(config.ssl.ca, /-----BEGIN CERTIFICATE-----/);
  assert.equal(config.statement_timeout, 60000);
  assert.equal(Object.prototype.hasOwnProperty.call(config, "connectionString"), false);
});

test("bundled Supabase CA parses as a currently valid CA certificate", () => {
  const { X509Certificate } = require("crypto");
  const certificate = new X509Certificate(loadCaCertificate());
  assert.equal(certificate.ca, true);
  assert.ok(Date.parse(certificate.validTo) > Date.now());
});

test("invalid CA path fails safely without including the path", () => {
  assert.throws(
    () => loadCaCertificate("C:\\private\\missing-ca.crt"),
    /Could not read the Supabase PostgreSQL CA certificate/
  );
});

test("migration discovery finds SQL files with stable names and checksums", () => {
  const migrations = discoverMigrations(path.join(__dirname, "..", "database", "migrations"));
  assert.deepEqual(migrations.map((migration) => migration.name), [
    "001_initial_schema.sql",
    "002_source_sync_cursor.sql",
    "003_book_external_reading_url.sql",
    "004_book_external_reading_mode.sql",
    "005_book_reading_sources.sql"
  ]);
  assert.match(migrations[0].checksum, /^[a-f0-9]{64}$/);
});

test("book reading-link migration only adds a nullable column", () => {
  const migration = fs.readFileSync(path.join(
    __dirname,
    "..",
    "database",
    "migrations",
    "003_book_external_reading_url.sql"
  ), "utf8").replace(/\r\n/g, "\n").trim();
  assert.equal(migration, "alter table public.books\n  add column if not exists external_reading_url text;");
});

test("book reading-mode migration only adds a nullable column", () => {
  const migration = fs.readFileSync(path.join(
    __dirname,
    "..",
    "database",
    "migrations",
    "004_book_external_reading_mode.sql"
  ), "utf8").replace(/\r\n/g, "\n").trim();
  assert.equal(migration, "alter table public.books\n  add column if not exists external_reading_mode text;");
});

test("book reading-source migration adds a separate multi-source table and preserves legacy links", () => {
  const migration = fs.readFileSync(path.join(
    __dirname,
    "..",
    "database",
    "migrations",
    "005_book_reading_sources.sql"
  ), "utf8").replace(/\r\n/g, "\n");
  assert.match(migration, /create table if not exists public\.book_reading_sources/);
  assert.match(migration, /book_id uuid not null references public\.books\(id\) on delete cascade/);
  assert.match(migration, /access_type in \('online', 'borrow', 'preview'\)/);
  assert.match(migration, /verification_status in \('verified', 'unverified', 'invalid', 'outdated', 'unavailable', 'restricted'\)/);
  assert.match(migration, /verification_status text not null default 'unverified'/);
  assert.doesNotMatch(migration, /default 'verified'/i);
  assert.match(migration, /source_origin in \('manual', 'automatic'\)/);
  assert.match(migration, /provider in \([\s\S]*'google-books'[\s\S]*'gutenberg'[\s\S]*'wikisource'/);
  assert.match(migration, /match_type in \('isbn', 'title_author', 'manual'\)/);
  assert.match(migration, /exact_match = \(match_type = 'isbn'\)/);
  assert.ok(
    migration.indexOf("drop constraint if exists book_reading_sources_provider_check") <
    migration.indexOf("update public.book_reading_sources\nset provider = case")
  );
  assert.match(migration, /create table if not exists public\.book_reading_discovery_checks/);
  assert.match(migration, /provider in \([\s\S]*'open-library'[\s\S]*'internet-archive'[\s\S]*'google-books'/);
  assert.match(migration, /insert into public\.book_reading_discovery_checks\s*\([\s\S]*?\)\s*select\s+book_id, 'open-library', status, checked_at, error_message[\s\S]*?where provider = 'open-library-read'/);
  assert.match(migration, /on conflict \(book_id, provider\)\s+do update set\s+status = excluded\.status,\s+checked_at = excluded\.checked_at,\s+error_message = excluded\.error_message\s+where excluded\.checked_at >= public\.book_reading_discovery_checks\.checked_at;/);
  assert.match(migration, /delete from public\.book_reading_discovery_checks\s+where provider = 'open-library-read';/);
  assert.match(migration, /add constraint book_reading_discovery_checks_provider_check\s+check \(provider in \(\s*'open-library', 'internet-archive', 'google-books', 'gutenberg', 'wikisource'\s*\)\)/);
  assert.match(migration, /primary key \(book_id, provider\)/);
  assert.match(migration, /books\.external_reading_url/);
  assert.ok(migration.includes(String.raw`([A-Za-z0-9-]+\.)*openlibrary\.org/borrow/ia`));
  assert.ok(migration.includes(String.raw`archive\.org/details`));
  assert.ok(migration.includes(String.raw`en\.wikisource\.org/wiki/special:(redirect/file|filepath)`));
  assert.match(migration, /'unverified',\s*'manual',\s*false,\s*'manual'/);
});

test("a new migration runs once in a transaction and is recorded", async () => {
  const client = createFakeClient();
  const migration = { name: "002_example.sql", sql: "CREATE TABLE example (id integer)", checksum: "abc123" };
  const first = await runMigrations({ client, migrations: [migration] });
  const second = await runMigrations({ client, migrations: [migration] });

  assert.deepEqual(first, [{ name: migration.name, status: "applied" }]);
  assert.deepEqual(second, [{ name: migration.name, status: "skipped" }]);
  assert.equal(client.statements.filter((sql) => sql === migration.sql).length, 1);
  assert.equal(client.applied.get(migration.name), migration.checksum);
  assert.equal(client.statements.filter((sql) => sql === "BEGIN").length, 2);
  assert.equal(client.statements.filter((sql) => sql === "COMMIT").length, 2);
  assert.equal(client.statements.filter((sql) => sql === "SELECT pg_advisory_xact_lock($1, $2)").length, 2);
});

test("a changed applied migration is not rerun", async () => {
  const client = createFakeClient();
  const original = { name: "002_example.sql", sql: "SELECT 1", checksum: "first" };
  await runMigrations({ client, migrations: [original] });
  await assert.rejects(
    runMigrations({ client, migrations: [{ ...original, sql: "SELECT 2", checksum: "second" }] }),
    /has been modified/
  );
  assert.equal(client.statements.filter((sql) => sql === "SELECT 2").length, 0);
  assert.equal(client.statements.filter((sql) => sql === "ROLLBACK").length, 1);
});

test("SQL failures roll back without exposing database error details", async () => {
  const client = createFakeClient({ failOnSql: true });
  await assert.rejects(
    runMigrations({
      client,
      migrations: [{ name: "002_failure.sql", sql: "CREATE TABLE example (id integer)", checksum: "bad" }]
    }),
    (error) => {
      assert.match(error.message, /Migration 002_failure.sql failed/);
      assert.doesNotMatch(error.message, /database detail|password|secret/i);
      return true;
    }
  );
  assert.equal(client.statements.at(-1), "ROLLBACK");
  assert.equal(client.applied.size, 0);
});
