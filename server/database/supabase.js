const { createClient } = require("@supabase/supabase-js");
const { isPlaceholder } = require("../config/env");
const { toSafeError } = require("../utils/errors");

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = Boolean(!isPlaceholder(url) && !isPlaceholder(key));

let client = null;
if (enabled) {
  try {
    client = createClient(url, key, { auth: { persistSession: false } });
  } catch (error) {
    throw toSafeError(error, "Initialize Supabase client");
  }
}

function requireSupabase() {
  if (!client) {
    const error = new Error("Supabase is not configured");
    error.status = 503;
    throw error;
  }
  return client;
}

module.exports = { client, enabled, requireSupabase };
