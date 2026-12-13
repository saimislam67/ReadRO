const cron = require("node-cron");
const store = require("../database/store");
const registry = require("../integrations/source-registry");
const { logSafeError, toSafeError } = require("../utils/errors");
const { validateImportedRecord } = require("../integrations/normalizer");
const { findDuplicateRecord, mergeMissingMetadata, IDENTITY_COLUMNS } = require("../database/dedupe");
const { getExternalReadingLink } = require("../integrations/reading-links");
const { discoverBookReadingSources } = require("../integrations/reading-discovery");

const READING_DISCOVERY_RECHECK_MS = 30 * 24 * 60 * 60 * 1000;

async function discoverReadingSourcesForBook(
  book,
  database,
  sourceRegistry,
  discoverer = discoverBookReadingSources,
  { force = false, now = Date.now() } = {}
) {
  if (typeof database.insert !== "function") return { added: 0, verified: 0, failures: [] };
  const existingSources = typeof database.listBookReadingSources === "function"
    ? await database.listBookReadingSources(book.id)
    : [];
  const checks = typeof database.listBookReadingDiscoveryChecks === "function"
    ? await database.listBookReadingDiscoveryChecks(book.id)
    : [];
  const recentChecks = new Set(force ? [] : checks
    .filter((check) => check.status === "completed" &&
      now - Date.parse(check.checked_at) < READING_DISCOVERY_RECHECK_MS)
    .map((check) => check.provider));
  const result = await discoverer(book, {
    sourceRegistry,
    existingSources,
    skipProviders: [...recentChecks]
  });
  let added = 0;
  let verified = 0;
  const existingByUrl = new Map(existingSources.map((source) => [source.url, source]));
  for (const source of result.sources) {
    const existing = existingByUrl.get(source.url);
    if (existing) {
      if (existing.verification_status !== "verified" &&
          source.verification_status === "verified") {
        if (typeof database.verifyBookReadingSource === "function") {
          if (await database.verifyBookReadingSource(book.id, source.url)) verified++;
        } else if (existing.id && typeof database.update === "function") {
          await database.update("book_reading_sources", existing.id, {
            verification_status: "verified"
          });
          verified++;
        }
      }
      continue;
    }
    const record = { ...source, book_id: book.id };
    if (typeof database.saveBookReadingSource === "function") {
      const saved = await database.saveBookReadingSource(record, { preserveExisting: true });
      if (saved.inserted) added++;
    } else {
      await database.insert("book_reading_sources", record);
      added++;
    }
    existingByUrl.set(source.url, record);
  }
  if (typeof database.saveBookReadingDiscoveryCheck === "function") {
    for (const check of result.checks || []) {
      await database.saveBookReadingDiscoveryCheck({
        ...check,
        book_id: book.id,
        checked_at: new Date(now).toISOString()
      });
    }
  }
  return { added, verified, failures: result.failures || [] };
}

async function runSource(source, {
  database = store,
  sourceRegistry = registry,
  logger = console,
  readingSourceDiscoverer = discoverBookReadingSources,
  checkMaintenance = true,
  checkSchema = true
} = {}) {
  if (checkSchema && typeof database.hasSourceSyncCursor === "function" &&
      !(await database.hasSourceSyncCursor())) {
    return {
      source_id: source.id || null,
      status: "migration-required",
      failed: 1,
      error_details: "Apply database migration 002_source_sync_cursor.sql before synchronization."
    };
  }
  if (checkMaintenance && typeof database.getWebsiteSettings === "function" &&
      (await database.getWebsiteSettings()).maintenance_mode) {
    return { source_id: source.id || null, status: "paused", paused: true, error_details: "Synchronization is paused during maintenance." };
  }
  const slug = source.slug || source.id;
  const sourceReference = source.id || slug;
  const adapter = sourceRegistry[slug];
  const started = new Date().toISOString();
  const log = { source_id: source.id || null, source_name: adapter?.definition.name || slug, started_at: started, status: "running" };
  if (!adapter) return { ...log, status: "failed", failed: 1, error_details: "Provider adapter is not implemented" };
  if (adapter.definition.automaticSync === false || adapter.definition.mode === "publisher-links-only") {
    return {
      ...log,
      status: "link-only",
      failed: 0,
      error_details: adapter.definition.note || "This source only supports manually managed publisher links."
    };
  }
  try {
    const fetched = await adapter.fetchRecords({ limit: 50, cursor: source.sync_cursor || undefined });
    const records = Array.isArray(fetched) ? fetched : fetched.records || [];
    const nextCursor = Array.isArray(fetched) ? null : fetched.nextCursor || null;
    let added = 0, updated = 0, duplicates = 0, skipped = 0, failed = 0;
    let readingLinksAdded = 0;
    let readingLinksVerified = 0;
    const readingDiscoveryFailures = [];
    const table = adapter.definition.type === "manga" ? "manga" : "books";
    const identityRecords = records.length ? await loadIdentityRecords(table, database) : null;
    for (const untrustedRecord of records) {
      const record = validateImportedRecord(untrustedRecord, adapter.definition.type);
      if (!record) { skipped++; continue; }
      let existing = identityRecords
        ? findDuplicateRecord(table, record, sourceReference, identityRecords)
        : await findDuplicate(table, {
          ...record,
          sourceId: sourceReference,
          sourceIdentifier: record.source_identifier,
          isbn: record.isbn
        }, database);
      if (existing) {
        duplicates++;
        if (typeof database.get === "function" && existing.id) {
          existing = await database.get(table, existing.id) || existing;
        }
        const patch = mergeMissingMetadata(table, existing, record);
        if (Object.keys(patch).length) {
          await database.update(table, existing.id, patch);
          Object.assign(existing, patch);
          updated++;
        } else {
          skipped++;
        }
        if (table === "books" && existing.id) {
          const discovery = await discoverReadingSourcesForBook(
            { ...record, ...existing },
            database,
            sourceRegistry,
            readingSourceDiscoverer
          );
          readingLinksAdded += discovery.added;
          readingLinksVerified += discovery.verified;
          readingDiscoveryFailures.push(...discovery.failures);
        }
        continue;
      }
      const inserted = await database.insert(table, {
        ...record,
        source_id: sourceReference,
        published: false,
        slug: `${slugify(record.title)}-${slugify(record.source_identifier)}`
      });
      if (identityRecords) {
        identityRecords.push(inserted || {
          ...record,
          source_id: sourceReference,
          published: false
        });
      }
      added++;
      if (table === "books" && inserted?.id) {
        const discovery = await discoverReadingSourcesForBook(
          { ...record, ...inserted },
          database,
          sourceRegistry,
          readingSourceDiscoverer
        );
        readingLinksAdded += discovery.added;
        readingLinksVerified += discovery.verified;
        readingDiscoveryFailures.push(...discovery.failures);
      }
    }
    const completed = new Date().toISOString();
    const summary = {
      ...log, completed_at: completed, status: "completed", discovered: records.length,
      added, updated, duplicates, skipped, failed,
      reading_links_added: readingLinksAdded,
      reading_links_verified: readingLinksVerified,
      reading_discovery_failures: readingDiscoveryFailures
    };
    await database.insert("source_sync_logs", summary);
    if (source.id) {
      await database.update("sources", source.id, {
        last_sync_at: completed,
        imported_count: Number(source.imported_count || 0) + added,
        last_error: null,
        sync_cursor: nextCursor
      });
    }
    return { ...summary, next_cursor: nextCursor };
  } catch (error) {
    const completed = new Date().toISOString();
    const safeError = toSafeError(error, `Synchronize ${slug}`);
    logSafeError(logger, "source_sync_failed", safeError);
    try {
      await database.insert("source_sync_logs", {
        ...log,
        completed_at: completed,
        status: "failed",
        failed: 1,
        error_details: safeError.message
      });
    } catch (logError) {
      logSafeError(logger, "source_sync_log_write_failed", logError, `Save ${slug} synchronization failure`);
    }
    if (source.id) {
      try {
        await database.update("sources", source.id, { last_error: safeError.message });
      } catch (statusError) {
        logSafeError(logger, "source_status_update_failed", statusError, `Update ${slug} source status`);
      }
    }
    return { ...log, completed_at: completed, status: "failed", failed: 1, error_details: safeError.message };
  }
}

async function findDuplicate(table, identifiers = {}, database = store) {
  const sourceIdentifier = identifiers.source_identifier ?? identifiers.sourceIdentifier;
  const candidate = { ...identifiers, source_identifier: sourceIdentifier };
  if (!sourceIdentifier && !candidate.isbn &&
      !candidate.title && !candidate.alternative_title) return null;
  if (typeof database.findContentDuplicate === "function") {
    return database.findContentDuplicate(table, candidate);
  }
  const rows = await loadIdentityRecords(table, database);
  return rows ? findDuplicateRecord(table, candidate, candidate.sourceId, rows) : null;
}

async function loadIdentityRecords(table, database) {
  if (typeof database.listAll === "function") {
    return database.listAll(table, { columns: IDENTITY_COLUMNS[table] });
  }
  if (typeof database.list !== "function") return null;
  const rows = [];
  const pageSize = 1000;
  let offset = 0;
  while (true) {
    const page = await database.list(table, {
      limit: pageSize,
      offset,
      columns: IDENTITY_COLUMNS[table]
    });
    const pageRows = page.rows || [];
    rows.push(...pageRows);
    offset += pageRows.length;
    if (pageRows.length < pageSize ||
        (typeof page.count === "number" && offset >= page.count)) break;
  }
  return rows;
}

async function runOpenLibraryTestSync(source, {
  database = store,
  sourceRegistry = registry,
  logger = console
} = {}) {
  const adapter = sourceRegistry["open-library"];
  const started = new Date().toISOString();
  const log = {
    source_id: source?.id || null,
    source_name: adapter?.definition.name || "Open Library",
    started_at: started
  };
  if (!adapter) return { ...log, status: "failed", failed: 1, error_details: "Open Library adapter is not available." };
  if (!source?.id || !source.enabled) {
    return { ...log, status: "disabled", failed: 0, error_details: "Enable Open Library before running its test sync." };
  }

  let fetched = 0;
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  let duplicates = 0;
  let failed = 0;
  let fetchFailed = false;
  const errors = [];
  try {
    if (typeof database.getWebsiteSettings === "function" &&
        (await database.getWebsiteSettings()).maintenance_mode) {
      return { ...log, status: "paused", failed: 0, error_details: "Synchronization is paused during maintenance." };
    }

    const response = await adapter.fetchRecords({ limit: 5, cursor: "0" });
    const records = Array.isArray(response) ? response : response.records || [];
    fetched = records.length;
    if (records.length > 5) throw new Error("Open Library returned more than the five-record test limit.");
    const identityRecords = records.length ? await loadIdentityRecords("books", database) : null;
    for (const untrustedRecord of records) {
      const record = validateImportedRecord(untrustedRecord, "book");
      if (!record) {
        skipped++;
        continue;
      }

      let existing = identityRecords
        ? findDuplicateRecord("books", record, source.id, identityRecords)
        : await findDuplicate("books", {
          ...record,
          sourceId: source.id,
          sourceIdentifier: record.source_identifier,
          isbn: record.isbn
        }, database);
      if (existing) {
        duplicates++;
          try {
            if (typeof database.get === "function" && existing.id) {
              existing = await database.get("books", existing.id) || existing;
            }
            const patch = mergeMissingMetadata("books", existing, record);
            if (Object.keys(patch).length) {
              await database.update("books", existing.id, patch);
              Object.assign(existing, patch);
              updated++;
            } else {
              skipped++;
            }
          } catch (error) {
            failed++;
            const safeError = toSafeError(error, "Update duplicate Open Library test record");
            errors.push(safeError.message);
            logSafeError(logger, "open_library_test_record_failed", safeError);
        }
        continue;
      }

      try {
        const inserted = await database.insert("books", {
          ...record,
          source_id: source.id,
          published: false,
          slug: `${slugify(record.title)}-${slugify(record.source_identifier)}`
        });
        if (identityRecords) {
          identityRecords.push(inserted || {
            ...record,
            source_id: source.id,
            published: false
          });
        }
        imported++;
      } catch (error) {
        failed++;
        const safeError = toSafeError(error, "Import Open Library test record");
        errors.push(safeError.message);
        logSafeError(logger, "open_library_test_record_failed", safeError);
      }
    }
  } catch (error) {
    failed++;
    fetchFailed = true;
    const safeError = toSafeError(error, "Open Library test sync");
    errors.push(safeError.message);
    logSafeError(logger, "open_library_test_sync_failed", safeError);
  }

  const completed = new Date().toISOString();
  const errorDetails = errors.length
    ? `${errors.slice(0, 3).join(" | ")}${errors.length > 3 ? ` | and ${errors.length - 3} more error(s)` : ""}`
    : null;
  const status = fetchFailed ? "test-failed" : failed ? "test-completed-with-errors" : "test-completed";
  const summary = {
    ...log,
    completed_at: completed,
    status,
    discovered: fetched,
    added: imported,
    updated,
    duplicates,
    skipped,
    failed,
    error_details: errorDetails
  };

  try {
    await database.update("sources", source.id, {
      ...(failed === 0 ? { last_sync_at: completed } : {}),
      imported_count: Number(source.imported_count || 0) + imported,
      last_error: errorDetails
    });
  } catch (error) {
    failed++;
    const safeError = toSafeError(error, "Update Open Library source status");
    errors.push(safeError.message);
    logSafeError(logger, "open_library_test_status_failed", safeError);
    summary.failed = failed;
    summary.status = "test-completed-with-errors";
    summary.error_details = errors.slice(0, 3).join(" | ");
  }

  try {
    await database.insert("source_sync_logs", summary);
  } catch (error) {
    const safeError = toSafeError(error, "Save Open Library test sync log");
    logSafeError(logger, "open_library_test_log_failed", safeError);
    return {
      ...summary,
      status: "test-log-failed",
      failed: summary.failed + 1,
      error_details: [summary.error_details, safeError.message].filter(Boolean).join(" | ")
    };
  }

  return {
    ...summary,
    test_sync: true,
    fetched,
    imported,
    updated,
    skipped,
    duplicates
  };
}

async function runGutenbergTestSync(source = null, {
  database = store,
  sourceRegistry = registry,
  logger = console
} = {}) {
  const adapter = sourceRegistry.gutenberg;
  const started = new Date().toISOString();
  const log = {
    source_id: source?.id || null,
    source_name: adapter?.definition.name || "Project Gutenberg",
    started_at: started
  };
  if (!adapter) {
    return { ...log, status: "failed", failed: 1, error_details: "Project Gutenberg adapter is not available." };
  }

  let fetched = 0;
  let imported = 0;
  let updated = 0;
  let duplicates = 0;
  let skipped = 0;
  let failed = 0;
  let readingLinksDetected = 0;
  let fetchFailed = false;
  const errors = [];

  try {
    if (typeof database.getWebsiteSettings === "function" &&
        (await database.getWebsiteSettings()).maintenance_mode) {
      return {
        ...log,
        status: "paused",
        discovered: 0,
        added: 0,
        imported: 0,
        updated: 0,
        duplicates: 0,
        skipped: 0,
        failed: 0,
        reading_links_detected: 0,
        error_details: "Synchronization is paused during maintenance."
      };
    }

    const response = await adapter.fetchRecords({ limit: 5, cursor: "1" });
    const records = Array.isArray(response) ? response : response.records || [];
    fetched = records.length;
    if (records.length > 5) {
      throw new Error("Project Gutenberg returned more than the five-record test limit.");
    }
    readingLinksDetected = records.filter((record) =>
      getExternalReadingLink(record?.external_reading_url, "book")?.provider === "Project Gutenberg"
    ).length;

    const sourceId = source?.id || null;
    const identityRecords = records.length ? await loadIdentityRecords("books", database) : null;
    for (const untrustedRecord of records) {
      const record = validateImportedRecord(untrustedRecord, "book");
      if (!record) {
        skipped++;
        continue;
      }

      const existing = identityRecords
        ? findDuplicateRecord("books", record, sourceId, identityRecords)
        : await findDuplicate("books", {
          ...record,
          sourceId,
          sourceIdentifier: record.source_identifier,
          isbn: record.isbn
        }, database);
      if (existing) {
        duplicates++;
        try {
          const current = typeof database.get === "function" && existing.id
            ? await database.get("books", existing.id) || existing
            : existing;
          const patch = mergeMissingMetadata("books", current, record);
          if (Object.keys(patch).length) {
            await database.update("books", current.id, patch);
            Object.assign(current, patch);
            updated++;
          } else {
            skipped++;
          }
        } catch (error) {
          failed++;
          const safeError = toSafeError(error, "Update duplicate Project Gutenberg test record");
          errors.push(safeError.message);
          logSafeError(logger, "gutenberg_test_record_failed", safeError);
        }
        continue;
      }

      try {
        const inserted = await database.insert("books", {
          ...record,
          source_id: sourceId,
          published: false,
          slug: `${slugify(record.title)}-${slugify(record.source_identifier)}`
        });
        if (identityRecords) {
          identityRecords.push(inserted || { ...record, source_id: sourceId, published: false });
        }
        imported++;
      } catch (error) {
        failed++;
        const safeError = toSafeError(error, "Import Project Gutenberg test record");
        errors.push(safeError.message);
        logSafeError(logger, "gutenberg_test_record_failed", safeError);
      }
    }
  } catch (error) {
    failed++;
    fetchFailed = true;
    const safeError = toSafeError(error, "Project Gutenberg test sync");
    errors.push(safeError.message);
    logSafeError(logger, "gutenberg_test_sync_failed", safeError);
  }

  const completed = new Date().toISOString();
  const errorDetails = errors.length
    ? `${errors.slice(0, 3).join(" | ")}${errors.length > 3 ? ` | and ${errors.length - 3} more error(s)` : ""}`
    : null;
  const status = fetchFailed ? "test-failed" : failed ? "test-completed-with-errors" : "test-completed";
  const summary = {
    ...log,
    completed_at: completed,
    status,
    discovered: fetched,
    added: imported,
    imported,
    updated,
    duplicates,
    skipped,
    failed,
    reading_links_detected: readingLinksDetected,
    error_details: errorDetails
  };

  try {
    await database.insert("source_sync_logs", summary);
  } catch (error) {
    const safeError = toSafeError(error, "Save Project Gutenberg test sync log");
    logSafeError(logger, "gutenberg_test_log_failed", safeError);
    return {
      ...summary,
      status: "test-log-failed",
      failed: summary.failed + 1,
      error_details: [summary.error_details, safeError.message].filter(Boolean).join(" | ")
    };
  }

  return {
    ...summary,
    test_sync: true,
    fetched,
    imported,
    updated,
    duplicates,
    skipped,
    reading_links_detected: readingLinksDetected
  };
}

async function runAllSources({ database = store, sourceRegistry = registry, logger = console } = {}) {
  if (typeof database.hasSourceSyncCursor === "function" &&
      !(await database.hasSourceSyncCursor())) {
    return {
      ok: false,
      blocked: true,
      reason: "migration-required",
      error: "Apply database migration 002_source_sync_cursor.sql before synchronization.",
      results: []
    };
  }
  if (typeof database.getWebsiteSettings === "function") {
    const settings = await database.getWebsiteSettings();
    if (settings.maintenance_mode) {
      return { ok: true, paused: true, reason: "maintenance-mode", results: [] };
    }
  }
  const enabledSources = database.enabled
    ? (await database.list("sources", { limit: 100 })).rows.filter((source) => source.enabled)
    : Object.values(sourceRegistry).map((adapter) => ({
        slug: adapter.definition.slug,
        enabled: true,
        automatic_publishing: false
      }));
  const results = [];
  for (const source of enabledSources) {
    results.push(await runSource(source, {
      database,
      sourceRegistry,
      logger,
      checkMaintenance: false,
      checkSchema: false
    }));
  }
  return { ok: true, results };
}

function slugify(value) {
  return String(value).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "item";
}

let task;
async function runScheduledSync({ sync = runAllSources, logger = console } = {}) {
  try {
    return await sync();
  } catch (error) {
    const safeError = toSafeError(error, "Scheduled synchronization");
    logSafeError(logger, "scheduled_sync_failed", safeError);
    return { ok: false, error: safeError.message };
  }
}

function startScheduler({ sync = runAllSources, logger = console } = {}) {
  if (task) return task;
  task = cron.schedule("0 3 * * *", () => {
    console.log("ReadRo scheduled synchronization started");
    return runScheduledSync({ sync, logger });
  });
  return task;
}

module.exports = {
  startScheduler,
  runAllSources,
  runSource,
  runOpenLibraryTestSync,
  runGutenbergTestSync,
  discoverReadingSourcesForBook,
  runScheduledSync,
  findDuplicate
};
