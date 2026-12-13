const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const rateLimit = require("express-rate-limit");
const store = require("../database/store");
const { requireAdmin } = require("../middleware/auth");
const {
  runAllSources, runSource, runOpenLibraryTestSync, runGutenbergTestSync,
  discoverReadingSourcesForBook
} = require("../jobs/sync");
const sourceRegistry = require("../integrations/source-registry");
const { asyncHandler, toSafeError } = require("../utils/errors");
const {
  getExternalReadingLink,
  getReadingProviderId
} = require("../integrations/reading-links");
const { z } = require("zod");

const router = express.Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: "draft-7" });

router.post("/login", loginLimiter, asyncHandler(async (req, res) => {
  const username = String(req.body.username || "");
  const password = String(req.body.password || "");
  let valid = false;

  if (store.enabled) {
    const { requireSupabase } = require("../database/supabase");
    const db = requireSupabase();
    const { data } = await store.executeSupabaseQuery("Authenticate administrator", () =>
      db.from("admins").select("password_hash").eq("username", username).maybeSingle()
    );
    valid = Boolean(data && await bcrypt.compare(password, data.password_hash));
  } else {
    valid = Boolean(process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) &&
      username === process.env.ADMIN_USERNAME &&
      password === process.env.ADMIN_PASSWORD;
  }
  if (!valid) return res.status(401).json({ error: "Invalid credentials" });
  req.session.regenerate((error) => {
    if (error) return res.status(500).json({ error: "Could not create session" });
    req.session.admin = { username };
    req.session.csrfToken = crypto.randomBytes(32).toString("hex");
    res.json({ ok: true, csrfToken: req.session.csrfToken });
  });
}));

router.post("/logout", requireAdmin, (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

router.get("/session", requireAdmin, (req, res) => res.json({
  authenticated: true,
  username: req.session.admin.username,
  csrfToken: req.session.csrfToken
}));

router.get("/dashboard", requireAdmin, asyncHandler(async (req, res) => {
  const [books, manga, sources, ratings, logs] = await Promise.all([
    store.list("books"), store.list("manga"), store.list("sources"), store.list("ratings"), store.list("source_sync_logs")
  ]);
  res.json({
    totalBooks: books.count, totalManga: manga.count, totalSources: sources.count, totalRatings: ratings.count,
    publishedBooks: books.rows.filter((row) => row.published).length,
    publishedManga: manga.rows.filter((row) => row.published).length,
    recentLogs: logs.rows.slice(0, 10)
  });
}));

const optionalText = (max) => z.string().trim().max(max).nullable().optional();
const optionalHttpUrl = z.string().trim().url().max(2048)
  .refine((value) => /^https?:\/\//i.test(value), "URL must use HTTP or HTTPS")
  .nullable().optional();
const optionalExternalReadingUrl = (type) => z.string().trim().url().max(2048)
  .refine((value) => Boolean(getExternalReadingLink(value, type)), "URL must be from an approved reading provider")
  .nullable().optional();
const bookMetadataPatchSchema = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  author: optionalText(500),
  description: optionalText(20000),
  cover_url: optionalHttpUrl,
  genre: optionalText(200),
  language: optionalText(100),
  publication_year: z.number().int().min(0).max(9999).nullable().optional(),
  publisher: optionalText(500),
  isbn: optionalText(100),
  source_url: optionalHttpUrl,
  external_reading_url: optionalExternalReadingUrl("book")
}).strict().refine((value) => Object.keys(value).length > 0, "At least one metadata field is required");
const bookPublicationSchema = z.object({ published: z.boolean() }).strict();
const readingSourceStatusSchema = z.object({
  verification_status: z.enum(["unverified", "invalid", "outdated", "unavailable", "restricted"])
}).strict();

async function saveManualReadingSource(bookId, url, accessType) {
  if (!url) return;
  const link = getExternalReadingLink(url, "book", accessType === "online" ? "full" : null);
  if (!link) return;
  const record = {
    book_id: bookId,
    provider: getReadingProviderId(link.provider),
    url: link.url,
    access_type: accessType || (link.provider === "Google Books" ? "preview" : "online"),
    verification_status: "unverified",
    source_origin: "manual",
    exact_match: false,
    match_type: "manual"
  };
  await store.saveBookReadingSource(record);
}

for (const table of ["books", "manga"]) {
  router.get(`/${table}`, requireAdmin, asyncHandler(async (req, res) => {
    const result = await store.list(table, { limit: 100, order: { column: "created_at", ascending: false } });
    res.json({ items: result.rows, total: result.count });
  }));
  if (table === "books") {
    router.get("/books/:id", requireAdmin, asyncHandler(async (req, res) => {
      if (!z.string().uuid().safeParse(req.params.id).success) {
        return res.status(404).json({ error: "Book not found" });
      }
      const item = await store.get("books", req.params.id);
      if (!item) return res.status(404).json({ error: "Book not found" });
      const source = item.source_id ? await store.get("sources", item.source_id) : null;
      const sourceName = source?.name || item.source_name ||
        (item.source_id || item.source_identifier ? "External catalogue" : "Manually added");
      const readingLink = getExternalReadingLink(
        item.external_reading_url,
        "book",
        item.external_reading_mode
      );
      const readingSources = await store.listBookReadingSources(item.id);
      if (item.external_reading_url &&
          !readingSources.some((source) => source.url === item.external_reading_url)) {
        const legacyLink = getExternalReadingLink(
          item.external_reading_url,
          "book",
          item.external_reading_mode
        );
        if (legacyLink) {
          readingSources.unshift({
            id: null,
            book_id: item.id,
            provider: getReadingProviderId(legacyLink.provider),
            provider_name: legacyLink.provider,
            url: legacyLink.url,
            access_type: legacyLink.provider === "Google Books"
              ? item.external_reading_mode === "full" ? "online" : "preview"
              : legacyLink.action === "Borrow" ? "borrow" : "online",
            verification_status: "unverified",
            source_origin: "manual",
            exact_match: false,
            match_type: "manual",
            legacy: true
          });
        }
      }
      const displayedReadingSources = readingSources.map((readingSource) => ({
        ...readingSource,
        provider_name: getExternalReadingLink(readingSource.url, "book")?.provider ||
          readingSource.provider
      }));
      res.json({
        item: {
          ...item,
          source_name: sourceName,
          external_reading_url: readingLink?.url || null,
          external_reading_mode: readingLink?.provider === "Google Books" &&
            item.external_reading_mode === "full" ? "full" : null,
          reading_provider: readingLink?.provider || null,
          reading_sources: displayedReadingSources
        }
      });
    }));
    router.post("/books/:id/reading-sources/discover", requireAdmin, asyncHandler(async (req, res) => {
      if (!z.string().uuid().safeParse(req.params.id).success) {
        return res.status(404).json({ error: "Book not found" });
      }
      const book = await store.get("books", req.params.id);
      if (!book) return res.status(404).json({ error: "Book not found" });
      const result = await discoverReadingSourcesForBook(
        book,
        store,
        sourceRegistry,
        undefined,
        { force: true }
      );
      res.json({
        added: result.added,
        failures: result.failures,
        sources: await store.listBookReadingSources(book.id)
      });
    }));
    router.patch("/books/:bookId/reading-sources/:sourceId", requireAdmin, asyncHandler(async (req, res) => {
      if (!z.string().uuid().safeParse(req.params.bookId).success ||
          !z.string().uuid().safeParse(req.params.sourceId).success) {
        return res.status(404).json({ error: "Reading source not found" });
      }
      const parsed = readingSourceStatusSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid reading source status" });
      const source = await store.get("book_reading_sources", req.params.sourceId);
      if (!source || source.book_id !== req.params.bookId) {
        return res.status(404).json({ error: "Reading source not found" });
      }
      const updated = await store.update(
        "book_reading_sources",
        source.id,
        { verification_status: parsed.data.verification_status }
      );
      res.json(updated);
    }));
    router.delete("/books/:bookId/reading-sources/:sourceId", requireAdmin, asyncHandler(async (req, res) => {
      if (!z.string().uuid().safeParse(req.params.bookId).success ||
          !z.string().uuid().safeParse(req.params.sourceId).success) {
        return res.status(404).json({ error: "Reading source not found" });
      }
      const source = await store.get("book_reading_sources", req.params.sourceId);
      if (!source || source.book_id !== req.params.bookId) {
        return res.status(404).json({ error: "Reading source not found" });
      }
      await store.remove("book_reading_sources", source.id);
      const book = await store.get("books", req.params.bookId);
      if (book?.external_reading_url === source.url) {
        await store.update("books", book.id, {
          external_reading_url: null,
          external_reading_mode: null
        });
      }
      res.json({ ok: true });
    }));
    router.patch("/books/:id/publication", requireAdmin, asyncHandler(async (req, res) => {
      if (!z.string().uuid().safeParse(req.params.id).success) {
        return res.status(404).json({ error: "Book not found" });
      }
      const parsed = bookPublicationSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid publication status" });
      const item = await store.update("books", req.params.id, { published: parsed.data.published });
      if (!item) return res.status(404).json({ error: "Book not found" });
      res.json({ id: item.id, published: item.published });
    }));
  }
  router.post(`/${table}`, requireAdmin, asyncHandler(async (req, res) => {
    let payload = { ...(req.body || {}) };
    delete payload.external_reading_mode;
    if (Object.hasOwn(payload, "external_reading_url")) {
      const parsed = optionalExternalReadingUrl(table === "manga" ? "manga" : "book").safeParse(payload.external_reading_url);
      if (!parsed.success) return res.status(400).json({ error: "External reading URL must use an approved provider." });
      payload.external_reading_url = parsed.data;
      if (table === "books") payload.external_reading_mode = null;
    }
    const item = await store.insert(table, payload);
    if (table === "books" && item?.id && payload.external_reading_url) {
      const link = getExternalReadingLink(payload.external_reading_url, "book");
      const accessType = link.provider === "Google Books" ? "preview" :
        link.action === "Borrow" ? "borrow" : "online";
      await saveManualReadingSource(item.id, link.url, accessType);
    }
    res.status(201).json(item);
  }));
  router.patch(`/${table}/:id`, requireAdmin, asyncHandler(async (req, res) => {
    let patch = req.body;
    if (table === "books") {
      const parsed = bookMetadataPatchSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Invalid book metadata" });
      patch = parsed.data;
      if (Object.hasOwn(patch, "external_reading_url")) {
        patch.external_reading_mode = null;
      }
    } else if (req.body && Object.hasOwn(req.body, "external_reading_url")) {
      const parsed = optionalExternalReadingUrl("manga").safeParse(req.body.external_reading_url);
      if (!parsed.success) return res.status(400).json({ error: "External reading URL must use an approved provider." });
      patch = { ...req.body, external_reading_url: parsed.data };
    }
    const item = await store.update(table, req.params.id, patch);
    if (!item) return res.status(404).json({ error: "Not found" });
    if (table === "books" && Object.hasOwn(patch, "external_reading_url") && patch.external_reading_url) {
      const link = getExternalReadingLink(
        patch.external_reading_url,
        "book",
        patch.external_reading_mode
      );
      await saveManualReadingSource(
        item.id,
        link.url,
        link.provider === "Google Books" && patch.external_reading_mode === "full" ? "online" :
          link.provider === "Google Books" ? "preview" :
            link.action === "Borrow" ? "borrow" : "online"
      );
    }
    res.json(item);
  }));
  router.delete(`/${table}/:id`, requireAdmin, asyncHandler(async (req, res) => {
    await store.remove(table, req.params.id);
    res.json({ ok: true });
  }));
}

router.get("/sources", requireAdmin, asyncHandler(async (req, res) => {
  const [savedSources, logs, syncCursorAvailable] = await Promise.all([
    store.list("sources", { limit: 100 }),
    store.list("source_sync_logs", { limit: 500, order: { column: "started_at", ascending: false } }),
    store.hasSourceSyncCursor()
  ]);
  const items = Object.entries(sourceRegistry).map(([slug, adapter]) => {
    const saved = savedSources.rows.find((source) => source.slug === slug);
    const sourceLogs = logs.rows.filter((log) =>
      (saved && log.source_id === saved.id) || log.source_name === adapter.definition.name
    );
    const latestLog = sourceLogs[0];
    const latestSuccessfulLog = sourceLogs.find((log) => ["completed", "test-completed"].includes(log.status));
    const configured = adapter.isConfigured();
    const linkOnly = adapter.definition.mode === "publisher-links-only";
    return {
      id: saved?.id || slug,
      slug,
      name: adapter.definition.name,
      provider_type: adapter.definition.type,
      enabled: Boolean(saved?.enabled),
      integration_mode: adapter.definition.mode,
      metadata_only: Boolean(adapter.definition.metadataOnly),
      configured,
      connection_status: linkOnly ? "link-only" : !configured ? "configuration-required" :
        !syncCursorAvailable ? "migration-required" : "not-tested",
      configuration_note: !configured && adapter.definition.requiredEnv
        ? `Set ${adapter.definition.requiredEnv} on the server.`
        : !linkOnly && !syncCursorAvailable
          ? "Apply database migration 002_source_sync_cursor.sql before enabling synchronization."
          : adapter.definition.note || null,
      last_sync_at: latestSuccessfulLog?.completed_at ||
        (!sourceLogs.length ? saved?.last_sync_at || null : null),
      last_sync_result: latestLog ? {
        status: latestLog.status,
        discovered: latestLog.discovered || 0,
        added: latestLog.added || 0,
        updated: latestLog.updated || 0,
        duplicates: latestLog.duplicates || 0,
        skipped: latestLog.skipped || 0,
        failed: latestLog.failed || 0
      } : null,
      imported_count: Number(saved?.imported_count || 0),
      error_details: saved?.last_error || (latestLog?.status === "failed" ? latestLog.error_details : null),
      can_sync: configured && syncCursorAvailable && !linkOnly
    };
  });
  res.json({ items });
}));

const sourceSettingsSchema = z.object({
  enabled: z.boolean().optional()
}).strict().refine((value) => Object.keys(value).length > 0, "At least one setting is required");

async function getSourceBySlug(slug) {
  const result = await store.list("sources", { limit: 100 });
  return result.rows.find((source) => source.slug === slug) || null;
}

async function updateSourceSettings(req, res) {
  const adapter = sourceRegistry[req.params.id];
  if (!adapter) return res.status(404).json({ error: "Provider is not implemented" });
  const parsed = sourceSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid source settings" });
  if (parsed.data.enabled && !adapter.isConfigured()) {
    return res.status(400).json({ error: `Configure ${adapter.definition.requiredEnv} on the server before enabling this provider.` });
  }
  if (parsed.data.enabled && adapter.definition.automaticSync === false) {
    return res.status(400).json({ error: "This provider supports manually managed links only and cannot be synchronized." });
  }
  let source = await getSourceBySlug(req.params.id);
  if (source) {
    source = await store.update("sources", source.id, parsed.data);
  } else {
    source = await store.insert("sources", {
      slug: req.params.id,
      name: adapter.definition.name,
      provider_type: adapter.definition.type,
      enabled: false,
      automatic_publishing: false,
      ...parsed.data
    });
  }
  res.json({
    slug: source.slug,
    enabled: Boolean(source.enabled)
  });
}
router.patch("/sources/:id", requireAdmin, asyncHandler(updateSourceSettings));
router.post("/sources/:id", requireAdmin, asyncHandler(updateSourceSettings));

router.post("/sources/:id/test", requireAdmin, asyncHandler(async (req, res) => {
  const adapter = sourceRegistry[req.params.id];
  if (!adapter) return res.status(404).json({ error: "Provider is not implemented" });
  if (!adapter.isConfigured()) {
    return res.status(400).json({ ok: false, status: "configuration-required", error: `Set ${adapter.definition.requiredEnv} on the server.` });
  }
  try {
    const result = await adapter.testConnection();
    const linkOnly = adapter.definition.mode === "publisher-links-only";
    res.json({
      ok: true,
      status: linkOnly ? "link-only" : "reachable",
      message: linkOnly ? adapter.definition.note : "Provider API/feed is reachable.",
      result: linkOnly ? undefined : result
    });
  } catch (error) {
    const safeError = toSafeError(error, `Test ${adapter.definition.name}`);
    res.json({ ok: false, status: "error", error: safeError.message });
  }
}));
router.post("/sources/:id/sync", requireAdmin, asyncHandler(async (req, res) => {
  const adapter = sourceRegistry[req.params.id];
  if (!adapter) return res.status(404).json({ error: "Provider is not implemented" });
  if (adapter.definition.automaticSync === false) {
    return res.status(409).json({ error: "This provider only supports manually managed official links." });
  }
  const source = await getSourceBySlug(req.params.id);
  if (!source) return res.status(404).json({ error: "Enable this provider before synchronizing it." });
  if (!source.enabled) return res.status(409).json({ error: "Enable this provider before synchronizing it." });
  const result = await runSource(source);
  res.json(result);
}));
router.post("/sources/open-library/test-sync", requireAdmin, asyncHandler(async (req, res) => {
  const source = await getSourceBySlug("open-library");
  if (!source) return res.status(404).json({ error: "Enable Open Library before running its test sync." });
  if (!source.enabled) return res.status(409).json({ error: "Enable Open Library before running its test sync." });
  const sources = await store.list("sources", { limit: 100 });
  if (sources.rows.some((item) => item.enabled && item.slug !== "open-library")) {
    return res.status(409).json({ error: "Disable all other providers before the controlled Open Library test sync." });
  }
  res.json(await runOpenLibraryTestSync(source));
}));
router.post("/sources/gutenberg/test-sync", requireAdmin, asyncHandler(async (req, res) => {
  const source = await getSourceBySlug("gutenberg");
  res.json(await runGutenbergTestSync(source));
}));
router.post("/sources/mangaplus/links", requireAdmin, asyncHandler(async (req, res) => {
  const parsed = z.object({
    title: z.string().trim().min(1).max(500),
    url: z.string().url().max(2048)
  }).strict().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Provide a title and official MANGA Plus URL." });

  let record;
  try {
    record = sourceRegistry.mangaplus.normalizeLink({
      title: parsed.data.title,
      source_url: parsed.data.url,
      external_reading_url: parsed.data.url
    });
  } catch (error) {
    return res.status(400).json({ error: toSafeError(error, "Validate MANGA Plus link").message });
  }
  if (!record) return res.status(400).json({ error: "The MANGA Plus link could not be normalized." });

  let source = await getSourceBySlug("mangaplus");
  if (!source) {
    source = await store.insert("sources", {
      slug: "mangaplus",
      name: sourceRegistry.mangaplus.definition.name,
      provider_type: "manga",
      enabled: false,
      automatic_publishing: false
    });
  }
  const duplicate = await store.findContentDuplicate("manga", {
    sourceId: source.id,
    sourceIdentifier: record.source_identifier
  });
  if (duplicate) return res.status(409).json({ error: "This MANGA Plus title is already saved." });
  const item = await store.insert("manga", {
    ...record,
    source_id: source.id,
    slug: `mangaplus-${record.source_identifier}`
  });
  res.status(201).json({ item });
}));
router.post("/sync", requireAdmin, asyncHandler(async (req, res) => res.json(await runAllSources())));
router.get("/sync-logs", requireAdmin, asyncHandler(async (req, res) => {
  const result = await store.list("source_sync_logs", { limit: 100, order: { column: "started_at", ascending: false } });
  res.json({ items: result.rows });
}));

router.get("/settings", requireAdmin, asyncHandler(async (req, res) => res.json(await store.getWebsiteSettings())));
router.patch("/settings", requireAdmin, asyncHandler(async (req, res) => {
  res.json(await store.updateWebsiteSettings(req.body));
}));

router.get("/ratings", requireAdmin, asyncHandler(async (req, res) => {
  const result = await store.list("ratings", { limit: 100, order: { column: "created_at", ascending: false } });
  res.json({ items: result.rows });
}));
router.delete("/ratings/:id", requireAdmin, asyncHandler(async (req, res) => {
  await store.remove("ratings", req.params.id);
  res.json({ ok: true });
}));

module.exports = router;
