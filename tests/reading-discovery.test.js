const test = require("node:test");
const assert = require("node:assert/strict");
const {
  matchBook,
  verifyArchiveItem,
  discoverBookReadingSources
} = require("../server/integrations/reading-discovery");
const { runSource } = require("../server/jobs/sync");

const book = {
  id: "book-1",
  title: "Mocked Example",
  author: "Ada Writer",
  isbn: "9780306406157",
  published: true,
  cover_url: "https://covers.openlibrary.org/b/id/4-L.jpg",
  external_reading_url: "https://books.google.com/books?id=manual-preview",
  external_reading_mode: null
};

test("reading discovery requires an exact ISBN or exact title and author", () => {
  assert.deepEqual(matchBook(book, {
    title: "A differently named edition",
    author: "Other Author",
    isbn: "9780306406157"
  }), { matches: true, exactMatch: true });
  assert.deepEqual(matchBook(book, {
    title: "Mocked Example",
    author: "Ada Writer",
    isbn: "9781861972712"
  }), { matches: false, exactMatch: false });
  assert.deepEqual(matchBook(book, {
    title: "Mocked Example",
    author: "Ada Writer"
  }), { matches: true, exactMatch: false });
  assert.deepEqual(matchBook(book, {
    title: "Mocked Example",
    author: "A Different Writer"
  }), { matches: false, exactMatch: false });
});

test("mocked discovery verifies legal reading access and finds multiple provider choices", async () => {
  const calls = [];
  const request = async (provider, value) => {
    const url = new URL(value);
    calls.push({ provider, url });
    if (url.pathname === "/api/books") {
      assert.equal(url.searchParams.get("bibkeys"), "ISBN:9780306406157");
      return {
        "ISBN:9780306406157": {
          title: book.title,
          authors: [{ name: book.author }],
          identifiers: { isbn_13: [book.isbn] },
          ebooks: [{ id: "archive-mock-book", availability: "borrow" }]
        }
      };
    }
    if (url.pathname === "/search.json") return { docs: [] };
    if (url.pathname === "/advancedsearch.php") {
      return { response: { docs: [{
        identifier: "archive-mock-book",
        title: book.title,
        creator: book.author,
        isbn: [book.isbn],
        mediatype: "texts"
      }] } };
    }
    if (url.pathname === "/metadata/archive-mock-book") {
      return { metadata: { mediatype: "texts", files: [{ format: "DjVuTXT" }] } };
    }
    if (url.pathname === "/services/loans/availability.php") {
      return { is_borrowable: true, available_to_borrow: true };
    }
    if (url.hostname === "www.googleapis.com") {
      return {
        items: [{
          volumeInfo: {
            title: book.title,
            authors: [book.author],
            industryIdentifiers: [{ type: "ISBN_13", identifier: book.isbn }]
          },
          accessInfo: {
            viewability: "ALL_PAGES",
            accessViewStatus: "FULL_PUBLIC_DOMAIN",
            webReaderLink: "https://books.google.com/books?id=mock-full&output=reader"
          }
        }, {
          volumeInfo: {
            title: book.title,
            authors: [book.author],
            industryIdentifiers: [{ type: "ISBN_13", identifier: book.isbn }],
            previewLink: "https://books.google.com/books?id=mock-preview"
          },
          accessInfo: { viewability: "PARTIAL", accessViewStatus: "SAMPLE" }
        }]
      };
    }
    if (url.hostname === "gutendex.com") {
      return { results: [{
        title: book.title,
        authors: [{ name: book.author }],
        copyright: false,
        formats: { "text/html": "https://www.gutenberg.org/ebooks/8.html.images" }
      }] };
    }
    if (url.hostname === "en.wikisource.org" && url.searchParams.get("list") === "search") {
      return { query: { search: [{ pageid: 42 }] } };
    }
    if (url.hostname === "en.wikisource.org") {
      return { query: { pages: [{
        title: book.title,
        extract: `Text by ${book.author}.`,
        canonicalurl: "https://en.wikisource.org/wiki/Mocked_Example"
      }] } };
    }
    throw new Error(`Unexpected mocked provider request: ${provider}`);
  };
  const sourceRegistry = {
    "open-library": { request },
    "google-books": { request, isConfigured: () => true },
    gutenberg: { request },
    wikisource: { request }
  };

  const result = await discoverBookReadingSources(book, { sourceRegistry });
  const providers = new Set(result.sources.map((source) => source.provider));
  assert.deepEqual(result.failures, []);
  assert.ok(providers.has("open-library"));
  assert.ok(providers.has("internet-archive"));
  assert.ok(providers.has("google-books"));
  assert.ok(providers.has("gutenberg"));
  assert.ok(providers.has("wikisource"));
  assert.ok(result.sources.every((source) =>
    source.verification_status === "verified" && source.source_origin === "automatic"
  ));
  assert.ok(result.sources.some((source) =>
    source.provider === "open-library" && source.access_type === "borrow" &&
    source.url === "https://openlibrary.org/borrow/ia/archive-mock-book"
  ));
  assert.ok(result.sources.some((source) =>
    source.provider === "internet-archive" && source.access_type === "borrow"
  ));
  assert.ok(result.sources.some((source) =>
    source.provider === "google-books" && source.access_type === "online"
  ));
  assert.ok(result.sources.some((source) =>
    source.provider === "google-books" && source.access_type === "preview"
  ));
  assert.ok(result.sources.some((source) => source.exact_match));
  assert.ok(!result.sources.some((source) => /openlibrary\.org\/(?:books|works)\//.test(source.url)));
  assert.ok(calls.some(({ url }) => url.pathname === "/services/loans/availability.php"));
});

test("Internet Archive discovery rejects unavailable and restricted scans", async () => {
  const request = async (_provider, value) => {
    const url = new URL(value);
    if (url.pathname === "/api/books") return {};
    if (url.pathname === "/search.json") return { docs: [] };
    if (url.pathname === "/advancedsearch.php") {
      return { response: { docs: [{
        identifier: "restricted-scan",
        title: book.title,
        creator: book.author,
        isbn: [book.isbn],
        mediatype: "texts"
      }] } };
    }
    if (url.pathname === "/metadata/restricted-scan") {
      return { metadata: { mediatype: "texts", "access-restricted-item": "true", files: [] } };
    }
    if (url.pathname === "/services/loans/availability.php") {
      return { is_borrowable: true, available_to_borrow: false, status: "unavailable" };
    }
    return {};
  };
  const result = await discoverBookReadingSources(book, {
    sourceRegistry: {
      "open-library": { request },
      "google-books": { request, isConfigured: () => false },
      gutenberg: { request: async () => ({ results: [] }) },
      wikisource: { request: async () => ({ query: { search: [] } }) }
    }
  });
  assert.equal(result.sources.some((source) => source.provider === "internet-archive"), false);
  assert.equal(result.sources.some((source) => source.provider === "open-library"), false);
});

test("Internet Archive online access requires an actual full-text file", async () => {
  const request = async (_provider, value) => {
    const url = new URL(value);
    if (url.pathname === "/metadata/open-text-book") {
      return {
        metadata: { mediatype: "texts" },
        files: [{ format: "DjVuTXT" }]
      };
    }
    return { is_borrowable: false, available_to_borrow: false };
  };
  assert.deepEqual(await verifyArchiveItem("open-text-book", request), {
    url: "https://archive.org/details/open-text-book",
    access_type: "online"
  });
});

test("title-and-author fallback rejects mismatched editions and provider failures stay isolated", async () => {
  const titleOnlyBook = { title: book.title, author: book.author };
  const request = async (provider, value) => {
    const url = new URL(value);
    if (url.hostname === "openlibrary.org" && url.pathname === "/search.json") {
      assert.equal(url.searchParams.get("title"), book.title);
      assert.equal(url.searchParams.get("author"), book.author);
      return { docs: [{
        title: "Other Book",
        author_name: [book.author],
        ia: ["not-a-match"]
      }] };
    }
    if (url.hostname === "archive.org" && url.pathname === "/advancedsearch.php") {
      return { response: { docs: [] } };
    }
    if (url.hostname === "www.googleapis.com") return { items: [] };
    if (url.hostname === "gutendex.com") throw new Error("mocked Gutenberg outage");
    if (url.hostname === "en.wikisource.org" && url.searchParams.get("list") === "search") {
      return { query: { search: [] } };
    }
    throw new Error(`Unexpected request: ${provider}`);
  };
  const result = await discoverBookReadingSources(titleOnlyBook, {
    sourceRegistry: {
      "open-library": { request },
      "google-books": { request, isConfigured: () => true },
      gutenberg: { request },
      wikisource: { request }
    }
  });
  assert.equal(result.sources.length, 0);
  assert.deepEqual(result.failures, [{ provider: "Project Gutenberg", message: "mocked Gutenberg outage" }]);
});

test("automatic sync adds sources without changing valid manual links or book state", async () => {
  const savedBook = { ...book };
  const savedSources = [{
    url: book.external_reading_url,
    provider: "google-books",
    source_origin: "manual",
    verification_status: "verified"
  }];
  const inserted = [];
  const result = await runSource({ id: "source-1", slug: "mock-source" }, {
    database: {
      enabled: false,
      hasSourceSyncCursor: async () => true,
      getWebsiteSettings: async () => ({}),
      listAll: async (table) => table === "books" ? [savedBook] : [],
      listBookReadingSources: async () => savedSources,
      get: async () => savedBook,
      update: async (_table, _id, patch) => Object.assign(savedBook, patch),
      insert: async (table, record) => {
        if (table === "book_reading_sources") {
          inserted.push(record);
          savedSources.push(record);
          return record;
        }
        if (table === "source_sync_logs") return record;
        return undefined;
      }
    },
    sourceRegistry: {
      "mock-source": {
        definition: { name: "Mock source", type: "book" },
        fetchRecords: async () => ({ records: [{
          title: book.title,
          author: book.author,
          isbn: book.isbn,
          source_identifier: "same-book",
          source_url: "https://openlibrary.org/works/OL1W"
        }] })
      }
    },
    readingSourceDiscoverer: async () => ({
      failures: [],
      sources: [
        { provider: "google-books", url: book.external_reading_url, access_type: "preview" },
        {
          provider: "gutenberg",
          url: "https://www.gutenberg.org/ebooks/8.html.images",
          access_type: "online",
          verification_status: "verified",
          source_origin: "automatic"
        }
      ]
    }),
    logger: { error() {} }
  });

  assert.equal(result.reading_links_added, 1);
  assert.equal(inserted.length, 1);
  assert.equal(savedBook.external_reading_url, book.external_reading_url);
  assert.equal(savedBook.external_reading_mode, null);
  assert.equal(savedBook.published, true);
  assert.equal(savedBook.cover_url, book.cover_url);
});

test("provider verification can confirm an unverified manual source without replacing it", async () => {
  const manual = {
    id: "manual-source",
    book_id: "book-verified",
    provider: "google-books",
    url: "https://books.google.com/books?id=manual-preview",
    access_type: "preview",
    verification_status: "unverified",
    source_origin: "manual",
    exact_match: false,
    match_type: "manual"
  };
  const updates = [];
  const result = await require("../server/jobs/sync").discoverReadingSourcesForBook(
    { id: manual.book_id },
    {
      insert: async () => {},
      listBookReadingSources: async () => [{ ...manual }],
      listBookReadingDiscoveryChecks: async () => [],
      verifyBookReadingSource: async (bookId, url) => {
        updates.push({ bookId, url, patch: { verification_status: "verified" } });
        return { ...manual, verification_status: "verified" };
      }
    },
    {},
    async () => ({
      failures: [],
      sources: [{
        provider: "google-books",
        url: manual.url,
        access_type: "preview",
        verification_status: "verified",
        source_origin: "automatic",
        exact_match: true,
        match_type: "isbn"
      }]
    })
  );
  assert.equal(result.verified, 1);
  assert.deepEqual(updates, [{
    bookId: "book-verified",
    url: manual.url,
    patch: { verification_status: "verified" }
  }]);
  assert.equal(manual.provider, "google-books");
  assert.equal(manual.source_origin, "manual");
  assert.equal(manual.match_type, "manual");
});

test("successful provider checks are cached for 30 days and failed checks remain retryable", async () => {
  const now = Date.parse("2026-12-13T00:00:00.000Z");
  const calls = [];
  const database = {
    insert: async () => {},
    listBookReadingSources: async () => [],
    listBookReadingDiscoveryChecks: async () => [
      {
        provider: "google-books",
        status: "completed",
        checked_at: new Date(now - 1000).toISOString()
      },
      {
        provider: "gutenberg",
        status: "failed",
        checked_at: new Date(now - 1000).toISOString()
      }
    ],
    saveBookReadingDiscoveryCheck: async () => {}
  };
  const discoverer = async (_book, options) => {
    calls.push(options.skipProviders);
    return { sources: [], failures: [], checks: [] };
  };
  await require("../server/jobs/sync").discoverReadingSourcesForBook(
    { ...book, id: "book-cache" },
    database,
    {},
    discoverer,
    { now }
  );
  assert.deepEqual(calls[0], ["google-books"]);

  await require("../server/jobs/sync").discoverReadingSourcesForBook(
    { ...book, id: "book-cache" },
    database,
    {},
    discoverer,
    { now, force: true }
  );
  assert.deepEqual(calls[1], []);
});
