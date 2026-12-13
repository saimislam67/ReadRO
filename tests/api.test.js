const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const store = require("../server/database/store");
const sourceRegistry = require("../server/integrations/source-registry");
process.env.NODE_ENV = "test";
process.env.ADMIN_USERNAME = "test-admin";
process.env.ADMIN_PASSWORD = "test-password";
process.env.SUPABASE_URL = "";
process.env.SUPABASE_SERVICE_ROLE_KEY = "";
const app = require("../server/app");

test("health endpoint reports local fallback", async () => {
  const response = await request(app).get("/api/health");
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
});

test("public catalogue endpoints return a valid list shape", async () => {
  const books = await request(app).get("/api/books");
  const manga = await request(app).get("/api/manga");
  const discover = await request(app).get("/api/discover");
  assert.equal(books.status, 200);
  assert.ok(Array.isArray(books.body.items));
  assert.equal(manga.status, 200);
  assert.ok(Array.isArray(manga.body.items));
  assert.equal(discover.status, 200);
});

test("public book lists and details expose only published books", async () => {
  const originalList = store.list;
  const originalGet = store.get;
  const books = [
    { id: "published-book", title: "Public title", published: true },
    { id: "unpublished-book", title: "Private title", published: false }
  ];
  store.list = async (table, options = {}) => {
    if (table !== "books") return { rows: [], count: 0 };
    assert.equal(options.publishedOnly, true);
    const rows = books.filter((book) => book.published);
    return { rows, count: rows.length };
  };
  store.get = async (_table, id) => books.find((book) => book.id === id) || null;
  try {
    const list = await request(app).get("/api/books");
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.items.map((book) => book.id), ["published-book"]);

    const visible = await request(app).get("/api/books/published-book");
    assert.equal(visible.status, 200);
    const hidden = await request(app).get("/api/books/unpublished-book");
    assert.equal(hidden.status, 404);
  } finally {
    store.list = originalList;
    store.get = originalGet;
  }
});

test("public detail APIs expose only approved reading URLs with provider attribution", async () => {
  const originalGet = store.get;
  const originalListReadingSources = store.listBookReadingSources;
  const book = {
    id: "book-1",
    title: "Preview book",
    published: true,
    external_reading_url: "https://books.google.com/books?id=preview-1",
    cover_url: "https://books.google.com/cover.jpg",
    average_rating: 4.5,
    vote_count: 2
  };
  const manga = {
    id: "manga-1",
    title: "Official manga",
    published: true,
    external_reading_url: "https://mangaplus.shueisha.co.jp/viewer/123"
  };
  store.get = async (table) => table === "books" ? book : manga;
  store.listBookReadingSources = async () => [{
    id: "reading-source-1",
    book_id: book.id,
    provider: "google-books",
    url: book.external_reading_url,
    access_type: book.external_reading_mode === "full" ? "online" : "preview",
    verification_status: "verified",
    source_origin: "manual",
    exact_match: false,
    match_type: "manual"
  }];
  try {
    const validBook = await request(app).get("/api/books/book-1");
    assert.equal(validBook.status, 200);
    assert.equal(validBook.body.external_reading_url, book.external_reading_url);
    assert.equal(validBook.body.reading_provider, "Google Books");
    assert.equal(validBook.body.reading_action, "Read Preview");
    assert.equal(validBook.body.cover_url, book.cover_url);
    assert.equal(validBook.body.average_rating, 4.5);

    book.external_reading_url = "https://books.google.com/books?id=full&output=reader";
    book.external_reading_mode = "full";
    const fullBook = await request(app).get("/api/books/book-1");
    assert.equal(fullBook.body.reading_action, "Read Online");

    book.external_reading_url = "https://evil.example/redirect";
    const unsafeBook = await request(app).get("/api/books/book-1");
    assert.equal(unsafeBook.body.external_reading_url, null);
    assert.equal(unsafeBook.body.reading_provider, null);

    const validManga = await request(app).get("/api/manga/manga-1");
    assert.equal(validManga.status, 200);
    assert.equal(validManga.body.reading_provider, "MANGA Plus by SHUEISHA");
    assert.equal(validManga.body.reading_action, "Read Online");

    manga.external_reading_url = null;
    const missingMangaLink = await request(app).get("/api/manga/manga-1");
    assert.equal(missingMangaLink.body.external_reading_url, null);
    assert.equal(missingMangaLink.body.reading_provider, null);
  } finally {
    store.get = originalGet;
    store.listBookReadingSources = originalListReadingSources;
  }
});

test("admin endpoints reject unauthenticated access", async () => {
  const response = await request(app).get("/api/admin/dashboard");
  assert.equal(response.status, 401);
});

test("admin book details returns stored metadata for unpublished provider books and protects publication status", async () => {
  const originalGet = store.get;
  const originalUpdate = store.update;
  const bookId = "929fa1f7-6033-4f06-8c31-7316ca7e04e0";
  const sourceId = "bec8084a-6dc0-4dfb-97cf-35819f697183";
  const book = {
    id: bookId,
    title: "Imported title",
    author: "A. Writer",
    description: "Stored description",
    cover_url: "https://covers.example.test/book.jpg",
    genre: "History",
    language: "en",
    publication_year: 1924,
    publisher: "Example Press",
    isbn: "9781234567890",
    source_id: sourceId,
    source_identifier: "/works/OL123W",
    source_url: "https://openlibrary.org/works/OL123W",
    external_reading_url: "https://books.google.com/books?id=preview-123",
    published: false
  };
  const manualBookId = "1dcaf9c1-bc18-4f4e-9bd6-c4eb501fb613";
  const manualBook = { id: manualBookId, title: "Manual title", published: false };
  let receivedPatch;
  store.get = async (table, id) => {
    if (table === "books" && id === bookId) return book;
    if (table === "books" && id === manualBookId) return manualBook;
    if (table === "sources" && id === sourceId) return { id: sourceId, name: "Open Library" };
    return null;
  };
  store.update = async (_table, _id, patch) => {
    receivedPatch = patch;
    return { ...book, ...patch };
  };

  try {
    const agent = request.agent(app);
    const login = await agent.post("/api/admin/login").send({
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);
    const headers = { "x-csrf-token": login.body.csrfToken };

    const response = await agent.get(`/api/admin/books/${bookId}`);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.item, {
      ...book,
      source_name: "Open Library",
      external_reading_mode: null,
      reading_provider: "Google Books",
      reading_sources: [{
        id: null,
        book_id: bookId,
        provider: "google-books",
        provider_name: "Google Books",
        url: "https://books.google.com/books?id=preview-123",
        access_type: "preview",
        verification_status: "unverified",
        source_origin: "manual",
        exact_match: false,
        match_type: "manual",
        legacy: true
      }]
    });

    const manual = await agent.get(`/api/admin/books/${manualBookId}`);
    assert.equal(manual.status, 200);
    assert.equal(manual.body.item.source_name, "Manually added");
    assert.equal(manual.body.item.published, false);

    const missing = await agent.get("/api/admin/books/929fa1f7-6033-4f06-8c31-7316ca7e04e1");
    assert.equal(missing.status, 404);

    const updated = await agent.patch(`/api/admin/books/${bookId}`)
      .set(headers).send({
        title: "Edited title",
        author: "New author",
        external_reading_url: "https://books.google.com/books?id=preview-123"
      });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.title, "Edited title");
    assert.equal(updated.body.published, false);
    assert.deepEqual(receivedPatch, {
      title: "Edited title",
      author: "New author",
      external_reading_url: "https://books.google.com/books?id=preview-123",
      external_reading_mode: null
    });

    const unsafeReadingLink = await agent.patch(`/api/admin/books/${bookId}`)
      .set(headers).send({ external_reading_url: "https://example.test/reader" });
    assert.equal(unsafeReadingLink.status, 400);
    assert.deepEqual(receivedPatch, {
      title: "Edited title",
      author: "New author",
      external_reading_url: "https://books.google.com/books?id=preview-123",
      external_reading_mode: null
    });

    const mangaLink = await agent.patch("/api/admin/manga/1dcaf9c1-bc18-4f4e-9bd6-c4eb501fb613")
      .set(headers).send({ external_reading_url: "https://mangaplus.shueisha.co.jp/viewer/123" });
    assert.equal(mangaLink.status, 200);
    assert.deepEqual(receivedPatch, {
      external_reading_url: "https://mangaplus.shueisha.co.jp/viewer/123"
    });

    const unsafeMangaLink = await agent.patch("/api/admin/manga/1dcaf9c1-bc18-4f4e-9bd6-c4eb501fb613")
      .set(headers).send({ external_reading_url: "https://kitsu.io/manga/123" });
    assert.equal(unsafeMangaLink.status, 400);
    assert.deepEqual(receivedPatch, {
      external_reading_url: "https://mangaplus.shueisha.co.jp/viewer/123"
    });

    const publishAttempt = await agent.patch(`/api/admin/books/${bookId}`)
      .set(headers).send({ title: "Edited title", published: true });
    assert.equal(publishAttempt.status, 400);
    assert.deepEqual(receivedPatch, {
      external_reading_url: "https://mangaplus.shueisha.co.jp/viewer/123"
    });
  } finally {
    store.get = originalGet;
    store.update = originalUpdate;
  }
});

test("book publication endpoint requires admin CSRF and only changes publication status", async () => {
  const originalUpdate = store.update;
  const bookId = "929fa1f7-6033-4f06-8c31-7316ca7e04e0";
  const book = {
    id: bookId,
    title: "Preserved title",
    author: "Preserved author",
    cover_url: "https://covers.example.test/book.jpg",
    source_id: "bec8084a-6dc0-4dfb-97cf-35819f697183",
    source_identifier: "provider-book-1",
    external_reading_url: "https://www.gutenberg.org/ebooks/8.html.images",
    external_reading_mode: null,
    published: false
  };
  const metadataFields = [
    "title", "author", "cover_url", "source_id", "source_identifier",
    "external_reading_url", "external_reading_mode"
  ];
  const originalMetadata = Object.fromEntries(metadataFields.map((field) => [field, book[field]]));
  const updates = [];
  store.update = async (table, id, patch) => {
    updates.push({ table, id, patch });
    Object.assign(book, patch);
    return { ...book };
  };

  try {
    const endpoint = `/api/admin/books/${bookId}/publication`;
    const testIp = { "x-forwarded-for": "198.51.100.229" };
    const unauthenticated = await request(app).patch(endpoint)
      .set(testIp).send({ published: true });
    assert.equal(unauthenticated.status, 403);
    const unauthenticatedAdminList = await request(app).get("/api/admin/books").set(testIp);
    assert.equal(unauthenticatedAdminList.status, 401);
    assert.deepEqual(updates, []);

    const agent = request.agent(app);
    const login = await agent.post("/api/admin/login").set(testIp).send({
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);
    const headers = { ...testIp, "x-csrf-token": login.body.csrfToken };

    const missingCsrf = await agent.patch(endpoint).set(testIp).send({ published: true });
    assert.equal(missingCsrf.status, 403);
    const invalidStatus = await agent.patch(endpoint).set(headers).send({ published: "true" });
    assert.equal(invalidStatus.status, 400);
    assert.deepEqual(updates, []);

    const publish = await agent.patch(endpoint).set(headers).send({ published: true });
    assert.equal(publish.status, 200);
    assert.deepEqual(publish.body, { id: bookId, published: true });
    assert.equal(book.published, true);
    assert.deepEqual(Object.fromEntries(metadataFields.map((field) => [field, book[field]])), originalMetadata);

    const unpublish = await agent.patch(endpoint).set(headers).send({ published: false });
    assert.equal(unpublish.status, 200);
    assert.deepEqual(unpublish.body, { id: bookId, published: false });
    assert.equal(book.published, false);
    assert.deepEqual(Object.fromEntries(metadataFields.map((field) => [field, book[field]])), originalMetadata);
    assert.deepEqual(updates, [
      { table: "books", id: bookId, patch: { published: true } },
      { table: "books", id: bookId, patch: { published: false } }
    ]);
  } finally {
    store.update = originalUpdate;
  }
});

test("admin Sources actions refresh and enforce a session-bound CSRF token", async () => {
  const originalList = store.list;
  const originalUpdate = store.update;
  const adapter = sourceRegistry["open-library"];
  const originalIsConfigured = adapter.isConfigured;
  const originalTestConnection = adapter.testConnection;
  const savedSource = { id: "open-library-source", slug: "open-library", enabled: true };
  store.list = async () => ({ rows: [savedSource] });
  store.update = async (_table, _id, changes) => ({ ...savedSource, ...changes });
  adapter.isConfigured = () => true;
  adapter.testConnection = async () => ({ reachable: true });

  try {
    const agent = request.agent(app);
    const login = await agent.post("/api/admin/login").send({
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);

    const session = await agent.get("/api/admin/session");
    assert.equal(session.status, 200);
    assert.equal(session.body.csrfToken, login.body.csrfToken);

    const settingsWithoutToken = await agent.post("/api/admin/sources/open-library")
      .send({ enabled: false });
    const testWithoutToken = await agent.post("/api/admin/sources/open-library/test").send({});
    for (const response of [settingsWithoutToken, testWithoutToken]) {
      assert.equal(response.status, 403);
      assert.deepEqual(response.body, { error: "Invalid CSRF token" });
    }

    const headers = { "x-csrf-token": session.body.csrfToken };
    const settings = await agent.post("/api/admin/sources/open-library")
      .set(headers).send({ enabled: false });
    assert.equal(settings.status, 200);
    assert.equal(settings.body.enabled, false);

    const connectionTest = await agent.post("/api/admin/sources/open-library/test")
      .set(headers).send({});
    assert.equal(connectionTest.status, 200);
    assert.equal(connectionTest.body.ok, true);
  } finally {
    store.list = originalList;
    store.update = originalUpdate;
    adapter.isConfigured = originalIsConfigured;
    adapter.testConnection = originalTestConnection;
  }
});

test("MANGA Plus links require an official URL and are saved as external-only records", async () => {
  const agent = request.agent(app);
  const login = await agent.post("/api/admin/login").send({
    username: process.env.ADMIN_USERNAME,
    password: process.env.ADMIN_PASSWORD
  });
  assert.equal(login.status, 200);
  const headers = { "x-csrf-token": login.body.csrfToken };
  const invalid = await agent.post("/api/admin/sources/mangaplus/links")
    .set(headers).send({ title: "Test", url: "https://example.com/viewer/123" });
  assert.equal(invalid.status, 400);

  const saved = await agent.post("/api/admin/sources/mangaplus/links")
    .set(headers).send({ title: "Licensed series", url: "https://mangaplus.shueisha.co.jp/viewer/123" });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.item.source_identifier, "123");
  assert.equal(saved.body.item.external_reading_url, "https://mangaplus.shueisha.co.jp/viewer/123");
  assert.equal(saved.body.item.internal_reading_allowed, false);
  assert.equal(saved.body.item.published, false);
});

test("Sources admin distinguishes successful syncs from latest failures and untested providers", async () => {
  const originalList = store.list;
  const originalCursorCheck = store.hasSourceSyncCursor;
  const agent = request.agent(app);
  const login = await agent.post("/api/admin/login").send({
    username: process.env.ADMIN_USERNAME,
    password: process.env.ADMIN_PASSWORD
  });
  assert.equal(login.status, 200);
  store.list = async (table) => table === "sources"
    ? { rows: [{ id: "source-1", slug: "open-library", enabled: true, imported_count: 12, last_sync_at: "2026-03-02T00:00:00.000Z" }] }
    : { rows: [
        { source_id: "source-1", source_name: "Open Library", status: "failed", started_at: "2026-03-03T00:00:00.000Z", completed_at: "2026-03-03T00:01:00.000Z", error_details: "safe provider error" },
        { source_id: "source-1", source_name: "Open Library", status: "completed", started_at: "2026-03-01T00:00:00.000Z", completed_at: "2026-03-01T00:01:00.000Z", added: 12 }
      ] };
  store.hasSourceSyncCursor = async () => true;
  try {
    const response = await agent.get("/api/admin/sources");
    const source = response.body.items.find((item) => item.slug === "open-library");
    assert.equal(response.status, 200);
    assert.equal(source.enabled, true);
    assert.equal(source.connection_status, "not-tested");
    assert.equal(source.last_sync_at, "2026-03-01T00:01:00.000Z");
    assert.equal(source.error_details, "safe provider error");
    assert.equal(source.imported_count, 12);
    assert.equal(source.can_sync, true);

    store.hasSourceSyncCursor = async () => false;
    const blocked = await agent.get("/api/admin/sources");
    const blockedSource = blocked.body.items.find((item) => item.slug === "open-library");
    assert.equal(blockedSource.connection_status, "migration-required");
    assert.equal(blockedSource.can_sync, false);
  } finally {
    store.list = originalList;
    store.hasSourceSyncCursor = originalCursorCheck;
  }
});

test("Open Library test sync refuses to run while another provider is enabled", async () => {
  const originalList = store.list;
  const agent = request.agent(app);
  const login = await agent.post("/api/admin/login").send({
    username: process.env.ADMIN_USERNAME,
    password: process.env.ADMIN_PASSWORD
  });
  assert.equal(login.status, 200);
  store.list = async (table) => table === "sources"
    ? { rows: [
        { id: "open-library-source", slug: "open-library", enabled: true },
        { id: "kitsu-source", slug: "kitsu", enabled: true }
      ] }
    : { rows: [] };
  try {
    const response = await agent.post("/api/admin/sources/open-library/test-sync")
      .set({ "x-csrf-token": login.body.csrfToken }).send({});
    assert.equal(response.status, 409);
    assert.match(response.body.error, /Disable all other providers/);
  } finally {
    store.list = originalList;
  }
});

test("Project Gutenberg test sync endpoint requires admin CSRF and only fetches Gutenberg", async () => {
  const originalList = store.list;
  const originalListAll = store.listAll;
  const originalInsert = store.insert;
  const originalUpdate = store.update;
  const originalSettings = store.getWebsiteSettings;
  const gutenberg = sourceRegistry.gutenberg;
  const originalGutenbergFetch = gutenberg.fetchRecords;
  const otherAdapters = Object.entries(sourceRegistry)
    .filter(([slug]) => slug !== "gutenberg")
    .map(([slug, adapter]) => [slug, adapter, adapter.fetchRecords]);
  const source = {
    id: "gutenberg-source",
    slug: "gutenberg",
    enabled: false,
    automatic_publishing: true,
    imported_count: 7
  };
  const books = [];
  const logs = [];
  const fetchCalls = [];
  const otherProviderCalls = [];
  let updateCalls = 0;
  store.list = async (table) => table === "sources"
    ? { rows: [source], count: 1 }
    : table === "books"
      ? { rows: books, count: books.length }
      : { rows: [], count: 0 };
  store.listAll = async (table) => table === "books" ? books.map((book) => ({ ...book })) : [];
  store.getWebsiteSettings = async () => ({});
  store.insert = async (table, record) => {
    if (table === "books") {
      const saved = { id: `test-book-${books.length + 1}`, ...record };
      books.push(saved);
      return saved;
    }
    if (table === "source_sync_logs") logs.push(record);
    return record;
  };
  store.update = async () => { updateCalls++; throw new Error("The test sync must not update settings."); };
  gutenberg.fetchRecords = async (options) => {
    fetchCalls.push(options);
    return {
      records: [{
        title: "Mock Gutenberg title",
        author: "Mock author",
        source_identifier: "99001",
        source_url: "https://www.gutenberg.org/ebooks/99001",
        external_reading_url: "https://www.gutenberg.org/ebooks/99001.html.images"
      }]
    };
  };
  for (const [slug, adapter] of Object.entries(sourceRegistry)) {
    if (slug !== "gutenberg") {
      adapter.fetchRecords = async () => {
        otherProviderCalls.push(slug);
        throw new Error(`Unexpected ${slug} fetch`);
      };
    }
  }

  try {
    const endpoint = "/api/admin/sources/gutenberg/test-sync";
    const testIp = { "x-forwarded-for": "198.51.100.227" };
    const unauthenticated = await request(app).post(endpoint).set(testIp).send({});
    assert.equal(unauthenticated.status, 403);

    const agent = request.agent(app);
    const login = await agent.post("/api/admin/login").set(testIp).send({
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);

    const withoutCsrf = await agent.post(endpoint).set(testIp).send({});
    assert.equal(withoutCsrf.status, 403);
    assert.deepEqual(fetchCalls, []);

    const response = await agent.post(endpoint)
      .set({ ...testIp, "x-csrf-token": login.body.csrfToken }).send({});
    assert.equal(response.status, 200);
    assert.equal(response.body.imported, 1);
    assert.equal(response.body.updated, 0);
    assert.equal(response.body.duplicates, 0);
    assert.equal(response.body.skipped, 0);
    assert.equal(response.body.reading_links_detected, 1);
    assert.deepEqual(fetchCalls, [{ limit: 5, cursor: "1" }]);
    assert.deepEqual(otherProviderCalls, []);
    assert.equal(books.length, 1);
    assert.equal(books[0].external_reading_url, "https://www.gutenberg.org/ebooks/99001.html.images");
    assert.equal(books[0].external_reading_mode, null);
    assert.equal(books[0].published, false);
    assert.equal(updateCalls, 0);
    assert.equal(source.enabled, false);
    assert.equal(source.automatic_publishing, true);
    assert.equal(source.imported_count, 7);
    assert.equal(logs.length, 1);
  } finally {
    store.list = originalList;
    store.listAll = originalListAll;
    store.insert = originalInsert;
    store.update = originalUpdate;
    store.getWebsiteSettings = originalSettings;
    gutenberg.fetchRecords = originalGutenbergFetch;
    for (const [, adapter, fetchRecords] of otherAdapters) adapter.fetchRecords = fetchRecords;
  }
});

test("invalid public rating is rejected", async () => {
  const response = await request(app).post("/api/ratings").send({ content_type: "book", content_id: "missing", rating: 8 });
  assert.equal(response.status, 400);
});

test("rejected API database query is handled without leaking provider details", async () => {
  const originalGet = store.get;
  const originalConsoleError = console.error;
  const logEntries = [];
  store.get = async () => { throw { code: "PGRST000", message: "password=do-not-log" }; };
  console.error = (...args) => logEntries.push(args);
  try {
    const response = await request(app).get("/api/books/example");
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, { error: "Internal server error" });
    assert.equal(logEntries.length, 1);
    assert.doesNotMatch(JSON.stringify(logEntries), /do-not-log/);
  } finally {
    store.get = originalGet;
    console.error = originalConsoleError;
  }
});
