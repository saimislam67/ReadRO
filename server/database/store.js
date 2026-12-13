const crypto = require("crypto");
const { enabled, requireSupabase } = require("./supabase");
const { toSafeError } = require("../utils/errors");
const { findDuplicateRecord, isbnLookupValues, IDENTITY_COLUMNS } = require("./dedupe");

const memory = {
  books: [],
  book_reading_sources: [],
  book_reading_discovery_checks: [],
  manga: [],
  ratings: [],
  sources: [],
  syncLogs: [],
  genres: [],
  settings: {}
};

async function executeSupabaseQuery(operation, queryFactory) {
  let result;
  try {
    result = await queryFactory();
  } catch (error) {
    throw toSafeError(error, operation);
  }
  if (result && result.error) throw toSafeError(result.error, operation);
  return result;
}

async function list(table, options = {}) {
  if (enabled) {
    const db = requireSupabase();
    const { data, count } = await executeSupabaseQuery(`List ${table}`, () => {
      const columns = Array.isArray(options.columns) && options.columns.length
        ? options.columns.join(",")
        : "*";
      let query = db.from(table).select(columns, { count: "exact" });
      if (options.publishedOnly) query = query.eq("published", true);
      for (const [column, value] of Object.entries(options.filters || {})) {
        query = query.eq(column, value);
      }
      if (options.limit) query = query.range(options.offset || 0, (options.offset || 0) + options.limit - 1);
      if (options.order) query = query.order(options.order.column, { ascending: options.order.ascending });
      return query;
    });
    return { rows: data || [], count: count || 0 };
  }
  let rows = [...(memory[table] || [])];
  if (options.publishedOnly) rows = rows.filter((row) => row.published);
  for (const [column, value] of Object.entries(options.filters || {})) {
    rows = rows.filter((row) => row[column] === value);
  }
  const count = rows.length;
  if (options.order) {
    const { column, ascending } = options.order;
    rows.sort((a, b) => (a[column] == null ? -1 : b[column] == null ? 1 : a[column] > b[column] ? 1 : -1) * (ascending ? 1 : -1));
  }
  rows = rows.slice(options.offset || 0, (options.offset || 0) + (options.limit || rows.length));
  return { rows, count };
}

async function listAll(table, { columns, pageSize = 1000 } = {}) {
  const rows = [];
  let offset = 0;
  while (true) {
    const page = await list(table, { limit: pageSize, offset, columns });
    const pageRows = page.rows || [];
    rows.push(...pageRows);
    offset += pageRows.length;
    if (pageRows.length < pageSize ||
        (typeof page.count === "number" && offset >= page.count)) break;
  }
  return rows;
}

async function get(table, id) {
  if (enabled) {
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery(`Get ${table} record`, () =>
      db.from(table).select("*").or(`id.eq.${id},slug.eq.${id}`).maybeSingle()
    );
    return data;
  }
  return (memory[table] || []).find((row) => row.id === id || row.slug === id) || null;
}

async function insert(table, row) {
  const record = { id: row.id || crypto.randomUUID(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...row };
  if (["books", "manga"].includes(table) &&
      (record.cover_url == null || (typeof record.cover_url === "string" && !record.cover_url.trim()))) {
    record.cover_url = null;
  }
  if (enabled) {
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery(`Insert ${table} record`, () =>
      db.from(table).insert(record).select().single()
    );
    return data;
  }
  memory[table] = memory[table] || [];
  memory[table].push(record);
  return record;
}

async function update(table, id, patch) {
  const changes = { ...patch };
  if (["books", "manga"].includes(table) &&
      (changes.cover_url == null || (typeof changes.cover_url === "string" && !changes.cover_url.trim()))) {
    delete changes.cover_url;
  }
  changes.updated_at = new Date().toISOString();
  if (enabled) {
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery(`Update ${table} record`, () =>
      db.from(table).update(changes).or(`id.eq.${id},slug.eq.${id}`).select().maybeSingle()
    );
    return data;
  }
  const index = (memory[table] || []).findIndex((row) => row.id === id || row.slug === id);
  if (index < 0) return null;
  memory[table][index] = { ...memory[table][index], ...changes };
  return memory[table][index];
}

async function remove(table, id) {
  if (enabled) {
    const db = requireSupabase();
    await executeSupabaseQuery(`Delete ${table} record`, () =>
      db.from(table).delete().or(`id.eq.${id},slug.eq.${id}`)
    );
    return;
  }
  memory[table] = (memory[table] || []).filter((row) => row.id !== id && row.slug !== id);
}

async function saveBookReadingSource(row, { preserveExisting = false } = {}) {
  if (enabled) {
    const record = { ...row, updated_at: new Date().toISOString() };
    if (!row.id) delete record.id;
    if (!row.created_at) delete record.created_at;
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery("Save book reading source", () =>
      db.from("book_reading_sources")
        .upsert(record, {
          onConflict: "book_id,url",
          ignoreDuplicates: preserveExisting
        })
        .select()
        .maybeSingle()
    );
    return { record: data || null, inserted: preserveExisting && Boolean(data) };
  }
  const record = {
    id: row.id || crypto.randomUUID(),
    created_at: row.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...row
  };
  const sources = memory.book_reading_sources;
  const index = sources.findIndex((source) =>
    source.book_id === row.book_id && source.url === row.url
  );
  if (index >= 0) {
    if (preserveExisting) return { record: sources[index], inserted: false };
    sources[index] = { ...sources[index], ...record, id: sources[index].id, created_at: sources[index].created_at };
    return { record: sources[index], inserted: false };
  }
  sources.push(record);
  return { record, inserted: true };
}

async function verifyBookReadingSource(bookId, url) {
  if (enabled) {
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery("Confirm provider-verified book reading source", () =>
      db.from("book_reading_sources")
        .update({
          verification_status: "verified",
          updated_at: new Date().toISOString()
        })
        .eq("book_id", bookId)
        .eq("url", url)
        .neq("verification_status", "verified")
        .select()
        .maybeSingle()
    );
    return data;
  }
  const source = memory.book_reading_sources.find((item) =>
    item.book_id === bookId && item.url === url
  );
  if (!source || source.verification_status === "verified") return null;
  source.verification_status = "verified";
  source.updated_at = new Date().toISOString();
  return source;
}

async function listBookReadingDiscoveryChecks(bookId) {
  const result = await list("book_reading_discovery_checks", {
    filters: { book_id: bookId }
  });
  return result.rows;
}

async function saveBookReadingDiscoveryCheck(row) {
  const record = { checked_at: new Date().toISOString(), ...row };
  if (enabled) {
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery("Save book reading discovery check", () =>
      db.from("book_reading_discovery_checks")
        .upsert(record, { onConflict: "book_id,provider" })
        .select()
        .single()
    );
    return data;
  }
  const checks = memory.book_reading_discovery_checks;
  const index = checks.findIndex((check) =>
    check.book_id === row.book_id && check.provider === row.provider
  );
  if (index >= 0) checks[index] = record;
  else checks.push(record);
  return record;
}

async function findContentDuplicate(table, identifiers = {}) {
  if (!["books", "manga"].includes(table)) throw new Error("Duplicate lookup only supports books and manga.");
  const { sourceId, isbn } = identifiers;
  const sourceIdentifier = identifiers.sourceIdentifier ?? identifiers.source_identifier;
  const candidate = {
    ...identifiers,
    source_identifier: identifiers.source_identifier ?? sourceIdentifier
  };
  if (enabled) {
    const db = requireSupabase();
    if (sourceId && sourceIdentifier) {
      const { data } = await executeSupabaseQuery(`Find ${table} provider duplicate`, () =>
        db.from(table).select("*").eq("source_id", sourceId).eq("source_identifier", String(sourceIdentifier)).limit(1).maybeSingle()
      );
      if (data) return data;
    }
    if (table === "books" && isbn) {
      const values = isbnLookupValues(isbn);
      if (values.length) {
        const { data } = await executeSupabaseQuery("Find book ISBN duplicate", () =>
          db.from("books").select("*").in("isbn", values).limit(1).maybeSingle()
        );
        if (data) return data;
      }
    }
    if (!candidate.title && !candidate.alternative_title) return null;
    return findDuplicateRecord(
      table,
      candidate,
      sourceId,
      await listAll(table, { columns: IDENTITY_COLUMNS[table] })
    );
  }
  return findDuplicateRecord(table, candidate, sourceId, memory[table] || []);
}

async function listBookReadingSources(bookId) {
  const result = await list("book_reading_sources", {
    filters: { book_id: bookId },
    order: { column: "created_at", ascending: true }
  });
  return result.rows;
}

async function getWebsiteSettings() {
  if (enabled) {
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery("Read website settings", () =>
      db.from("website_settings").select("*").eq("id", 1).maybeSingle()
    );
    return data || {};
  }
  return memory.settings;
}

async function updateWebsiteSettings(patch) {
  if (enabled) {
    const db = requireSupabase();
    const { data } = await executeSupabaseQuery("Update website settings", () =>
      db.from("website_settings").upsert({ id: 1, ...patch }, { onConflict: "id" }).select().single()
    );
    return data;
  }
  memory.settings = { ...memory.settings, ...patch };
  return memory.settings;
}

async function hasSourceSyncCursor() {
  if (!enabled) return true;
  const db = requireSupabase();
  try {
    await executeSupabaseQuery("Check source synchronization schema", () =>
      db.from("sources").select("sync_cursor").limit(0)
    );
    return true;
  } catch (error) {
    if (["42703", "PGRST204"].includes(error.code)) return false;
    throw error;
  }
}

module.exports = {
  enabled,
  memory,
  list,
  listAll,
  get,
  insert,
  update,
  remove,
  saveBookReadingSource,
  verifyBookReadingSource,
  listBookReadingDiscoveryChecks,
  saveBookReadingDiscoveryCheck,
  listBookReadingSources,
  executeSupabaseQuery,
  findContentDuplicate,
  getWebsiteSettings,
  updateWebsiteSettings,
  hasSourceSyncCursor
};
