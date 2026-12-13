const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const MIGRATIONS_DIR = path.join(__dirname, "..", "database", "migrations");
const DEFAULT_CA_CERT_PATH = path.join(__dirname, "..", "server", "certs", "supabase-root-ca-2021.crt");
const LOCK_NAMESPACE = 1380207183;
const LOCK_ID = 1;

function getDatabaseUrl(env = process.env) {
  const value = typeof env.DATABASE_URL === "string" ? env.DATABASE_URL.trim() : "";
  if (!value) {
    throw new Error(
      "DATABASE_URL is required for migrations. Set it to the PostgreSQL connection string from Supabase Project Settings > Database."
    );
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL.");
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error("DATABASE_URL must use the postgres:// or postgresql:// scheme.");
  }
  if (!parsed.hostname || !parsed.username || !parsed.password || !parsed.pathname || parsed.pathname === "/") {
    throw new Error("DATABASE_URL must include a PostgreSQL host, username, password, and database name.");
  }
  if (/your-project|replace-with|<.*>/.test(value.toLowerCase())) {
    throw new Error("DATABASE_URL contains a placeholder; provide a real PostgreSQL connection URL.");
  }
  return value;
}

function discoverMigrations(directory = MIGRATIONS_DIR) {
  let files;
  try {
    files = fs.readdirSync(directory);
  } catch {
    throw new Error("Could not read the database/migrations directory.");
  }

  return files
    .filter((name) => /^\d+_[a-z0-9_-]+\.sql$/i.test(name))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((name) => {
      let sql;
      try {
        sql = fs.readFileSync(path.join(directory, name), "utf8");
      } catch {
        throw new Error(`Could not read migration file ${name}.`);
      }
      if (!sql.trim()) throw new Error(`Migration file ${name} is empty.`);
      return {
        name,
        sql,
        checksum: crypto.createHash("sha256").update(sql).digest("hex")
      };
    });
}

async function runMigrations({ client, migrations = discoverMigrations(), onApplied = () => {}, onSkipped = () => {} }) {
  if (!client || typeof client.query !== "function") {
    throw new Error("A connected PostgreSQL client is required to run migrations.");
  }

  const results = [];
  for (const migration of migrations) {
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      await client.query("SELECT pg_advisory_xact_lock($1, $2)", [LOCK_NAMESPACE, LOCK_ID]);
      await client.query(`
        CREATE TABLE IF NOT EXISTS public.readro_schema_migrations (
          name text PRIMARY KEY,
          checksum text NOT NULL,
          applied_at timestamptz NOT NULL DEFAULT now()
        )
      `);

      const applied = await client.query(
        "SELECT checksum FROM public.readro_schema_migrations WHERE name = $1",
        [migration.name]
      );
      if (applied.rows.length) {
        if (applied.rows[0].checksum !== migration.checksum) {
          throw new Error(`Applied migration ${migration.name} has been modified. Restore the original file or create a new migration.`);
        }
        await client.query("COMMIT");
        transactionOpen = false;
        onSkipped(migration.name);
        results.push({ name: migration.name, status: "skipped" });
        continue;
      }

      await client.query(migration.sql);
      await client.query(
        "INSERT INTO public.readro_schema_migrations (name, checksum) VALUES ($1, $2)",
        [migration.name, migration.checksum]
      );
      await client.query("COMMIT");
      transactionOpen = false;
      onApplied(migration.name);
      results.push({ name: migration.name, status: "applied" });
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");
        } catch {
          throw new Error(`Migration ${migration.name} failed, and its transaction could not be rolled back.`);
        }
      }
      if (error.message.startsWith("Applied migration ")) throw error;
      throw new Error(`Migration ${migration.name} failed. No migration SQL or database credentials were logged.`);
    }
  }
  return results;
}

function loadCaCertificate(certPath = process.env.SUPABASE_CA_CERT) {
  const resolvedPath = certPath || DEFAULT_CA_CERT_PATH;
  let pem;
  try {
    pem = fs.readFileSync(resolvedPath, "utf8");
  } catch {
    throw new Error("Could not read the Supabase PostgreSQL CA certificate. Check SUPABASE_CA_CERT or restore the bundled certificate.");
  }

  try {
    const certificate = new crypto.X509Certificate(pem);
    if (!certificate.ca || Date.parse(certificate.validFrom) > Date.now() || Date.parse(certificate.validTo) <= Date.now()) {
      throw new Error("invalid");
    }
  } catch {
    throw new Error("The configured Supabase PostgreSQL CA certificate is invalid, expired, or not a CA certificate.");
  }
  return pem;
}

function postgresClientConfig(databaseUrl, nodeEnv = process.env.NODE_ENV, caCertPath = process.env.SUPABASE_CA_CERT) {
  const parsed = new URL(databaseUrl);
  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 5432,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.slice(1)),
    ssl: { rejectUnauthorized: true, ca: loadCaCertificate(caCertPath) },
    connectionTimeoutMillis: 10000,
    application_name: "readro-migrations",
    keepAlive: true,
    ...(nodeEnv === "production" ? { statement_timeout: 60000 } : {})
  };
}

async function main() {
  let client;
  try {
    const databaseUrl = getDatabaseUrl();
    const { Client } = require("pg");
    client = new Client(postgresClientConfig(databaseUrl));
    await client.connect();
    const results = await runMigrations({
      client,
      onApplied: (name) => console.log(`Applied ${name}`),
      onSkipped: (name) => console.log(`Already applied ${name}`)
    });
    console.log(`Migration run complete (${results.length} migration${results.length === 1 ? "" : "s"} checked).`);
  } catch (error) {
    if (error.code && typeof error.code === "string") {
      console.error(`PostgreSQL connection failed (${error.code}). Check DATABASE_URL and database availability.`);
    } else {
      console.error(error.message || "Migration runner failed.");
    }
    process.exitCode = 1;
  } finally {
    if (client) await client.end().catch(() => {});
  }
}

if (require.main === module) main();

module.exports = { getDatabaseUrl, discoverMigrations, runMigrations, loadCaCertificate, postgresClientConfig };
