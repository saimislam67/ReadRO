const bcrypt = require("bcryptjs");
const { promptLine, promptSecret } = require("./admin-prompts");

const BCRYPT_ROUNDS = 12;
const MAX_BCRYPT_BYTES = 72;

async function createAdmin({
  db,
  askUsername = (prompt) => promptLine(prompt),
  askSecret = (prompt) => promptSecret(prompt),
  bcryptImpl = bcrypt
} = {}) {
  if (!db || typeof db.from !== "function") {
    throw new Error("Supabase admin database is unavailable.");
  }

  const username = String(await askUsername("Admin username: ") || "").trim();
  if (!username || username.length > 100 || /[\u0000-\u001f\u007f]/.test(username)) {
    throw new Error("Enter a valid admin username (1-100 characters).");
  }
  if (username.toUpperCase() === "YOUR_USERNAME") {
    throw new Error("Choose a real admin username; YOUR_USERNAME is a reserved placeholder.");
  }

  let lookup;
  try {
    lookup = await db.from("admins").select("id").eq("username", username).maybeSingle();
  } catch {
    throw new Error("Could not check the username. No account was changed.");
  }
  if (lookup.error) throw new Error("Could not check the username. No account was changed.");
  if (lookup.data) throw new Error("That admin username already exists. Existing accounts are not modified.");

  const password = await askSecret("Admin password: ");
  const confirmation = await askSecret("Confirm admin password: ");
  if (password !== confirmation) throw new Error("Passwords do not match. No account was created.");
  if (password.length < 12) throw new Error("Password must be at least 12 characters.");
  if (Buffer.byteLength(password, "utf8") > MAX_BCRYPT_BYTES) {
    throw new Error("Password must be no more than 72 UTF-8 bytes for bcrypt.");
  }

  let passwordHash;
  try {
    passwordHash = await bcryptImpl.hash(password, BCRYPT_ROUNDS);
  } catch {
    throw new Error("Password hashing failed. No account was created.");
  }

  let result;
  try {
    result = await db.from("admins").insert({ username, password_hash: passwordHash });
  } catch {
    throw new Error("Could not create the admin account. No existing account was changed.");
  }
  if (result.error?.code === "23505") {
    throw new Error("That admin username already exists. Existing accounts are not modified.");
  }
  if (result.error) throw new Error("Could not create the admin account. No existing account was changed.");
  return { username };
}

async function main() {
  if (process.argv.length > 2) {
    throw new Error("Command-line credentials are not accepted. Run npm run create-admin and enter them interactively.");
  }
  require("dotenv").config();
  const { requireSupabase } = require("../server/database/supabase");
  const db = requireSupabase();
  await createAdmin({ db });
  console.log("Administrator created successfully.");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || "Admin account creation failed.");
    process.exitCode = 1;
  });
}

module.exports = { createAdmin, BCRYPT_ROUNDS, MAX_BCRYPT_BYTES };
