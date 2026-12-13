const { promptLine } = require("./admin-prompts");

const PLACEHOLDER_USERNAME = "YOUR_USERNAME";
const CONFIRMATION_TEXT = "DELETE YOUR_USERNAME";

async function removePlaceholderAdmin({
  db,
  askConfirmation = (prompt) => promptLine(prompt)
} = {}) {
  if (!db || typeof db.from !== "function") {
    throw new Error("Supabase admin database is unavailable.");
  }

  let lookup;
  try {
    lookup = await db.from("admins").select("id").eq("username", PLACEHOLDER_USERNAME).maybeSingle();
  } catch {
    throw new Error("Could not check for the placeholder account. No account was changed.");
  }
  if (lookup.error) throw new Error("Could not check for the placeholder account. No account was changed.");
  if (!lookup.data) return { removed: false, message: "No YOUR_USERNAME placeholder account exists." };

  const confirmation = await askConfirmation(`Type ${CONFIRMATION_TEXT} to confirm: `);
  if (confirmation !== CONFIRMATION_TEXT) {
    return { removed: false, message: "Confirmation did not match; no account was removed." };
  }

  let result;
  try {
    result = await db.from("admins")
      .delete()
      .eq("id", lookup.data.id)
      .eq("username", PLACEHOLDER_USERNAME)
      .select("id")
      .maybeSingle();
  } catch {
    throw new Error("Could not remove the placeholder account.");
  }
  if (result.error) throw new Error("Could not remove the placeholder account.");
  if (!result.data) return { removed: false, message: "The placeholder account was not found; no account was removed." };
  return { removed: true, message: "The YOUR_USERNAME placeholder account was removed." };
}

async function main() {
  if (process.argv.length > 2) {
    throw new Error("This command accepts no arguments. Confirmation is interactive.");
  }
  require("dotenv").config();
  const { requireSupabase } = require("../server/database/supabase");
  const result = await removePlaceholderAdmin({ db: requireSupabase() });
  console.log(result.message);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message || "Placeholder account removal failed.");
    process.exitCode = 1;
  });
}

module.exports = { removePlaceholderAdmin, PLACEHOLDER_USERNAME, CONFIRMATION_TEXT };
