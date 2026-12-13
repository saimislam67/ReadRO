const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const store = require("../server/database/store");
const sourceRegistry = require("../server/integrations/source-registry");

process.env.NODE_ENV = "test";
process.env.ADMIN_USERNAME = "reading-source-admin";
process.env.ADMIN_PASSWORD = "mock-admin-password";
process.env.SUPABASE_URL = "";
process.env.SUPABASE_SERVICE_ROLE_KEY = "";
const app = require("../server/app");

const bookId = "929fa1f7-6033-4f06-8c31-7316ca7e04e0";
const sourceId = "1dcaf9c1-bc18-4f4e-9bd6-c4eb501fb613";

test("public book details expose only verified legal choices and retain access labels", async () => {
  const originalGet = store.get;
  const originalListSources = store.listBookReadingSources;
  store.get = async () => ({
    id: bookId,
    title: "Public book",
    published: true,
    external_reading_url: "https://www.gutenberg.org/ebooks/8.html.images"
  });
  store.listBookReadingSources = async () => [
    {
      id: sourceId,
      url: "https://archive.org/details/public-book-id",
      provider: "internet-archive",
      access_type: "online",
      verification_status: "verified",
      source_origin: "automatic",
      exact_match: true
    },
    {
      id: "2dcaf9f7-6033-4f06-8c31-7316ca7e04e0",
      url: "https://openlibrary.org/borrow/ia/borrow-book-id",
      provider: "open-library",
      access_type: "borrow",
      verification_status: "verified",
      source_origin: "automatic",
      exact_match: true
    },
    {
      id: "3dcaf9f7-6033-4f06-8c31-7316ca7e04e0",
      url: "https://www.gutenberg.org/ebooks/8.html.images",
      provider: "gutenberg",
      access_type: "online",
      verification_status: "outdated",
      source_origin: "automatic"
    },
    {
      id: "4dcaf9f7-6033-4f06-8c31-7316ca7e04e0",
      url: "https://example.test/reader",
      provider: "Fake provider",
      access_type: "online",
      verification_status: "verified",
      source_origin: "manual",
      exact_match: false,
      match_type: "manual"
    }
  ];
  try {
    const response = await request(app).get(`/api/books/${bookId}`);
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.reading_sources.map((source) => ({
      provider: source.provider,
      provider_name: source.provider_name,
      access_type: source.access_type,
      action: source.action,
      verification_status: source.verification_status
    })), [
      {
        provider: "internet-archive",
        provider_name: "Internet Archive",
        access_type: "online",
        action: "Read Online",
        verification_status: "verified"
      },
      {
        provider: "open-library",
        provider_name: "Open Library",
        access_type: "borrow",
        action: "Borrow",
        verification_status: "verified"
      }
    ]);
    assert.equal(response.body.external_reading_url, "https://archive.org/details/public-book-id");
  } finally {
    store.get = originalGet;
    store.listBookReadingSources = originalListSources;
  }
});

test("admin review, discovery, and removal require authentication and CSRF", async () => {
  const originals = {
    get: store.get,
    update: store.update,
    remove: store.remove,
    listBookReadingSources: store.listBookReadingSources,
    registry: { ...sourceRegistry }
  };
  const book = { id: bookId, title: "Admin book", published: false, external_reading_url: null };
  const row = {
    id: sourceId,
    book_id: bookId,
    provider: "gutenberg",
    url: "https://www.gutenberg.org/ebooks/8.html.images",
    access_type: "online",
    verification_status: "unverified",
    source_origin: "automatic"
  };
  const updates = [];
  const removed = [];
  const emptyRequest = async (_provider, value) => {
    const url = new URL(value);
    if (url.pathname === "/api/books") return {};
    if (url.pathname === "/search.json") return { docs: [] };
    if (url.pathname === "/advancedsearch.php") return { response: { docs: [] } };
    if (url.hostname === "gutendex.com") return { results: [] };
    if (url.hostname === "en.wikisource.org") return { query: { search: [] } };
    throw new Error("Unexpected mocked request");
  };
  Object.assign(sourceRegistry, {
    "open-library": { request: emptyRequest },
    "google-books": { request: emptyRequest, isConfigured: () => false },
    gutenberg: { request: emptyRequest },
    wikisource: { request: emptyRequest }
  });
  store.get = async (table, id) => {
    if (table === "books" && id === bookId) return book;
    if (table === "book_reading_sources" && id === sourceId) return row;
    return null;
  };
  store.listBookReadingSources = async () => [row];
  store.update = async (table, id, patch) => {
    updates.push({ table, id, patch });
    Object.assign(row, patch);
    return { ...row };
  };
  store.remove = async (_table, id) => removed.push(id);

  try {
    const endpoint = `/api/admin/books/${bookId}/reading-sources`;
    const unauthenticated = await request(app).get(`/api/admin/books/${bookId}`);
    assert.equal(unauthenticated.status, 401);
    const csrfMissing = await request(app).post(`${endpoint}/discover`);
    assert.equal(csrfMissing.status, 403);

    const agent = request.agent(app);
    const login = await agent.post("/api/admin/login").send({
      username: process.env.ADMIN_USERNAME,
      password: process.env.ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);
    const headers = { "x-csrf-token": login.body.csrfToken };

    const detail = await agent.get(`/api/admin/books/${bookId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.item.reading_sources[0].url, row.url);
    const discovery = await agent.post(`${endpoint}/discover`).set(headers);
    assert.equal(discovery.status, 200);
    assert.equal(discovery.body.added, 0);
    assert.deepEqual(discovery.body.failures, []);

    const invalidStatus = await agent.patch(`${endpoint}/${sourceId}`)
      .set(headers).send({ verification_status: "verified-ish" });
    assert.equal(invalidStatus.status, 400);
    const markOutdated = await agent.patch(`${endpoint}/${sourceId}`)
      .set(headers).send({ verification_status: "outdated" });
    assert.equal(markOutdated.status, 200);
    assert.deepEqual(updates.at(-1), {
      table: "book_reading_sources",
      id: sourceId,
      patch: { verification_status: "outdated" }
    });

    const removal = await agent.delete(`${endpoint}/${sourceId}`).set(headers);
    assert.equal(removal.status, 200);
    assert.deepEqual(removed, [sourceId]);
    assert.equal(book.published, false);
  } finally {
    store.get = originals.get;
    store.update = originals.update;
    store.remove = originals.remove;
    store.listBookReadingSources = originals.listBookReadingSources;
    for (const key of Object.keys(sourceRegistry)) delete sourceRegistry[key];
    Object.assign(sourceRegistry, originals.registry);
  }
});

test("automatic upserts never overwrite a saved manual reading source", async () => {
  const url = "https://archive.org/details/manual-precedence-check";
  const manual = {
    book_id: bookId,
    provider: "internet-archive",
    url,
    access_type: "online",
    verification_status: "unverified",
    source_origin: "manual",
    exact_match: false,
    match_type: "manual"
  };
  await store.saveBookReadingSource(manual);
  const automatic = await store.saveBookReadingSource({
    ...manual,
    provider: "untrusted-replacement",
    source_origin: "automatic",
    verification_status: "outdated"
  }, { preserveExisting: true });
  const persisted = (await store.listBookReadingSources(bookId)).find((source) => source.url === url);
  assert.equal(automatic.inserted, false);
  assert.equal(persisted.provider, "internet-archive");
  assert.equal(persisted.verification_status, "unverified");
  assert.equal(persisted.source_origin, "manual");
  await store.remove("book_reading_sources", persisted.id);
});
