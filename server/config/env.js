const { z } = require("zod");

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().optional(),
  SESSION_SECRET: z.string().optional(),
  SUPABASE_URL: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  SUPABASE_ANON_KEY: z.string().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  SUPABASE_CA_CERT: z.string().optional(),
  SUPABASE_STORAGE_BUCKET: z.string().optional(),
  ADMIN_USERNAME: z.string().optional(),
  ADMIN_PASSWORD: z.string().optional(),
  GOOGLE_BOOKS_API_KEY: z.string().optional(),
  ANILIST_CLIENT_ID: z.string().optional(),
  ANILIST_CLIENT_SECRET: z.string().optional()
});

function isPlaceholder(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return !normalized || /^(replace|your-|keep-this|change-me|<|insert-)/.test(normalized) || normalized.includes("your-project");
}

function validateEnvironment(source = process.env) {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const invalid = parsed.error.issues.map((issue) => issue.path[0]);
    throw new Error(`Invalid environment configuration for: ${[...new Set(invalid)].join(", ")}`);
  }
  const env = parsed.data;
  const errors = [];
  const warnings = [];
  const hasSupabaseUrl = !isPlaceholder(env.SUPABASE_URL);
  const hasServiceKey = !isPlaceholder(env.SUPABASE_SERVICE_ROLE_KEY);

  if (env.NODE_ENV === "production") {
    if (isPlaceholder(env.SESSION_SECRET) || env.SESSION_SECRET.length < 32) {
      errors.push("SESSION_SECRET must contain at least 32 characters");
    }
    if (!hasSupabaseUrl) errors.push("SUPABASE_URL must be configured");
    if (!hasServiceKey) errors.push("SUPABASE_SERVICE_ROLE_KEY must be configured");
  } else {
    if (isPlaceholder(env.SESSION_SECRET)) warnings.push("SESSION_SECRET is unset; a process-local random key will be used");
    if (hasSupabaseUrl !== hasServiceKey) {
      warnings.push("Supabase configuration is incomplete; the app will use the development memory store");
    } else if (!hasSupabaseUrl) {
      warnings.push("Supabase is not configured; the app will use the non-persistent development memory store");
    }
  }

  if (hasSupabaseUrl) {
    try {
      const url = new URL(env.SUPABASE_URL);
      if (url.protocol !== "https:" && env.NODE_ENV === "production") {
        errors.push("SUPABASE_URL must use HTTPS in production");
      }
    } catch {
      errors.push("SUPABASE_URL must be a valid URL");
    }
  }
  if (Boolean(env.ADMIN_USERNAME) !== Boolean(env.ADMIN_PASSWORD)) {
    errors.push("ADMIN_USERNAME and ADMIN_PASSWORD must be set together");
  }
  if (env.ADMIN_PASSWORD && env.ADMIN_PASSWORD.length < 12) {
    errors.push("ADMIN_PASSWORD must contain at least 12 characters");
  }

  if (errors.length) throw new Error(`Environment configuration error: ${errors.join("; ")}`);
  return {
    ...env,
    supabaseConfigured: hasSupabaseUrl && hasServiceKey,
    warnings
  };
}

module.exports = { validateEnvironment, isPlaceholder };
