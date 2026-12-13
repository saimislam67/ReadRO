const test = require("node:test");
const assert = require("node:assert/strict");
const { fetchProvider, isAllowedHttpsUrl, resetHttpState } = require("../server/integrations/http");
const { normalizeBook, normalizeManga, validateImportedRecord } = require("../server/integrations/normalizer");
const { OpenLibraryAdapter } = require("../server/integrations/book-sources/open-library");
const { GoogleBooksAdapter } = require("../server/integrations/book-sources/google-books");
const { GutenbergAdapter } = require("../server/integrations/book-sources/gutenberg");
const { StandardEbooksAdapter } = require("../server/integrations/book-sources/standard-ebooks");
const { WikisourceAdapter } = require("../server/integrations/book-sources/wikisource");
const { DoabAdapter } = require("../server/integrations/book-sources/doab");
const { AniListAdapter } = require("../server/integrations/manga-sources/anilist");
const { KitsuAdapter } = require("../server/integrations/manga-sources/kitsu");
const { MangaPlusAdapter } = require("../server/integrations/manga-sources/manga-plus");
const { runSource, runGutenbergTestSync } = require("../server/jobs/sync");
const { checkProviders } = require("../scripts/check-providers");
const { getExternalReadingLink } = require("../server/integrations/reading-links");

function fakeRequest(response, callback) {
  return async (provider, url, options) => {
    if (callback) callback(provider, url, options);
    return typeof response === "function" ? response(provider, url, options) : response;
  };
}

test("normalizers require HTTPS provider URLs and reject adult content", () => {
  const base = {
    title: "Test title",
    source_identifier: "id-1",
    source_url: "https://openlibrary.org/works/OL1W"
  };
  assert.ok(normalizeBook(base));
  assert.equal(normalizeBook({ ...base, source_url: "http://openlibrary.org/works/OL1W" }), null);
  assert.equal(normalizeBook({ ...base, source_url: "https://user:pass@openlibrary.org/works/OL1W" }), null);
  assert.equal(normalizeBook({ ...base, subjects: ["Erotica"] }), null);
  assert.equal(normalizeManga({
    title: "Explicit title",
    source_identifier: "1",
    source_url: "https://anilist.co/manga/1",
    isAdult: true
  }), null);
  assert.equal(isAllowedHttpsUrl("https://sub.openlibrary.org/item/1", ["openlibrary.org"]), true);
  assert.equal(isAllowedHttpsUrl("https://openlibrary.org.evil.test/item/1", ["openlibrary.org"]), false);
});

test("import validation strips unauthorized internal reading and publishing flags", () => {
  const result = validateImportedRecord({
    title: "Public catalogue item",
    source_identifier: "id-2",
    source_url: "https://www.gutenberg.org/ebooks/2",
    internal_reading_allowed: true,
    reading_asset_url: "https://www.gutenberg.org/files/2/2.txt",
    published: true
  }, "book");
  assert.equal(result.internal_reading_allowed, false);
  assert.equal(result.reading_asset_url, null);
  assert.equal(result.published, false);
});

test("Open Library supports offset pagination and normalizes ISBN metadata", async () => {
  let requested;
  const adapter = new OpenLibraryAdapter({
    request: fakeRequest((provider, url) => {
      requested = new URL(url);
      return {
        numFound: 12,
        docs: [
          {
            key: "/works/OL123W",
            title: "A permitted title",
            author_name: ["Writer"],
            first_publish_year: 1920,
            isbn: ["9781234567890"],
            cover_i: 12345,
            subject: ["Fiction"]
          },
          {
            key: "/works/OL456W",
            title: "Edition cover title",
            cover_edition_key: "OL456M"
          }
        ]
      };
    })
  });
  const result = await adapter.fetchRecords({ limit: 5, cursor: "5" });
  assert.equal(requested.searchParams.get("offset"), "5");
  assert.equal(requested.searchParams.get("limit"), "5");
  assert.match(requested.searchParams.get("fields"), /cover_i/);
  assert.match(requested.searchParams.get("fields"), /cover_edition_key/);
  assert.equal(result.nextCursor, "10");
  assert.equal(result.records[0].isbn, "9781234567890");
  assert.equal(result.records[0].cover_url, "https://covers.openlibrary.org/b/id/12345-L.jpg");
  assert.equal(result.records[1].cover_url, "https://covers.openlibrary.org/b/olid/OL456M-L.jpg");
  assert.equal(result.records[0].internal_reading_allowed, false);
});

test("Google Books paginates results and requires a server-side API key", async () => {
  const oldKey = process.env.GOOGLE_BOOKS_API_KEY;
  process.env.GOOGLE_BOOKS_API_KEY = "test-key-not-a-real-credential";
  try {
    let requested;
    const adapter = new GoogleBooksAdapter({
      request: fakeRequest((provider, url) => {
        requested = new URL(url);
        return {
          totalItems: 40,
          items: [{
            id: "volume-1",
            volumeInfo: {
              title: "Catalogue title",
              authors: ["Author"],
              imageLinks: {
                thumbnail: "http://books.google.com/books/content?id=volume-1&printsec=frontcover"
              },
              maturityRating: "NOT_MATURE",
              previewLink: "https://books.google.com/books?id=volume-1&printsec=frontcover",
              infoLink: "https://books.google.com/books?id=volume-1",
              industryIdentifiers: [{ type: "ISBN_13", identifier: "9781234567890" }]
            },
            accessInfo: { viewability: "PARTIAL", accessViewStatus: "SAMPLE" }
          }]
        };
      })
    });
    const result = await adapter.fetchRecords({ limit: 10, cursor: "20" });
    assert.equal(requested.searchParams.get("startIndex"), "20");
    assert.equal(requested.searchParams.get("maxResults"), "10");
    assert.equal(requested.searchParams.get("key"), process.env.GOOGLE_BOOKS_API_KEY);
    assert.equal(result.nextCursor, "30");
    assert.equal(result.records.length, 1);
    assert.equal(result.records[0].cover_url, "https://books.google.com/books/content?id=volume-1&printsec=frontcover");
    assert.equal(result.records[0].external_reading_url, "https://books.google.com/books?id=volume-1&printsec=frontcover");
    assert.equal(result.records[0].internal_reading_allowed, false);
  } finally {
    if (oldKey === undefined) delete process.env.GOOGLE_BOOKS_API_KEY;
    else process.env.GOOGLE_BOOKS_API_KEY = oldKey;
  }
});

test("Google Books rejects missing credentials without making a request", async () => {
  const oldKey = process.env.GOOGLE_BOOKS_API_KEY;
  delete process.env.GOOGLE_BOOKS_API_KEY;
  try {
    const adapter = new GoogleBooksAdapter({ request: fakeRequest({}) });
    await assert.rejects(adapter.testConnection(), /GOOGLE_BOOKS_API_KEY is required/);
  } finally {
    if (oldKey !== undefined) process.env.GOOGLE_BOOKS_API_KEY = oldKey;
  }
});

test("Google Books uses full-view links only with full access metadata and excludes unavailable views", async () => {
  const oldKey = process.env.GOOGLE_BOOKS_API_KEY;
  process.env.GOOGLE_BOOKS_API_KEY = "test-key-not-a-real-credential";
  try {
    const adapter = new GoogleBooksAdapter({
      request: fakeRequest({
        items: [
          {
            id: "full",
            volumeInfo: {
              title: "Full view",
              previewLink: "https://books.google.com/books?id=full-preview"
            },
            accessInfo: {
              viewability: "ALL_PAGES",
              accessViewStatus: "FULL_PUBLIC_DOMAIN",
              webReaderLink: "https://books.google.com/books?id=full&output=reader"
            }
          },
          {
            id: "sample",
            volumeInfo: {
              title: "Preview",
              previewLink: "https://books.google.com/books?id=sample"
            },
            accessInfo: { viewability: "PARTIAL", accessViewStatus: "SAMPLE" }
          },
          {
            id: "unavailable",
            volumeInfo: {
              title: "Unavailable",
              previewLink: "https://books.google.com/books?id=unavailable"
            },
            accessInfo: { viewability: "NO_PAGES", accessViewStatus: "NONE" }
          },
          {
            id: "invalid-full-link",
            volumeInfo: {
              title: "Preview fallback",
              previewLink: "https://books.google.com/books?id=preview-fallback"
            },
            accessInfo: {
              viewability: "ALL_PAGES",
              accessViewStatus: "FULL_PUBLIC_DOMAIN",
              webReaderLink: "https://books.google.com/books?id=invalid-full&output=download"
            }
          }
        ]
      })
    });
    const { records } = await adapter.fetchRecords({ limit: 4 });
    assert.equal(records[0].external_reading_url, "https://books.google.com/books?id=full&output=reader");
    assert.equal(records[0].external_reading_mode, "full");
    assert.equal(records[1].external_reading_url, "https://books.google.com/books?id=sample");
    assert.equal(records[1].external_reading_mode, null);
    assert.equal(records[2].external_reading_url, null);
    assert.equal(records[3].external_reading_url, "https://books.google.com/books?id=preview-fallback");
    assert.equal(records[3].external_reading_mode, null);
  } finally {
    if (oldKey === undefined) delete process.env.GOOGLE_BOOKS_API_KEY;
    else process.env.GOOGLE_BOOKS_API_KEY = oldKey;
  }
});

test("Project Gutenberg only imports public-domain US catalogue records and paginates", async () => {
  let requested;
  const adapter = new GutenbergAdapter({
    request: fakeRequest((provider, url) => {
      requested = new URL(url);
      return {
        next: "https://gutendex.com/books/?copyright=false&page=2",
        results: [
          {
            id: 8,
            title: "Public domain title",
            copyright: false,
            authors: [{ name: "Author" }],
            formats: {
              "image/jpeg": "https://www.gutenberg.org/cache/epub/8/pg8.cover.medium.jpg",
              "text/html; charset=utf-8": "https://www.gutenberg.org/cache/epub/8/pg8-images.html",
              "text/html": "https://www.gutenberg.org/ebooks/8.html.images"
            }
          },
          { id: 9, title: "Copyrighted title", copyright: true }
        ]
      };
    })
  });
  const result = await adapter.fetchRecords({ limit: 10, cursor: "2" });
  assert.equal(requested.searchParams.get("copyright"), "false");
  assert.equal(requested.searchParams.get("page"), "2");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].source_identifier, "8");
  assert.equal(result.records[0].cover_url, "https://www.gutenberg.org/cache/epub/8/pg8.cover.medium.jpg");
  assert.equal(result.records[0].external_reading_url, "https://www.gutenberg.org/ebooks/8.html.images");
  assert.equal(result.nextCursor, "3");
  assert.equal(result.records[0].internal_reading_allowed, false);
});

test("mocked Gutenberg reading-link sync is limited to five and preserves existing catalogue state", async () => {
  const source = {
    id: "gutenberg-source",
    slug: "gutenberg",
    imported_count: 0
  };
  const manualUrl = "https://books.google.com/books?id=manual-preview";
  const books = [
    {
      id: "manual-book",
      source_id: source.id,
      source_identifier: "8001",
      title: "Gutenberg title 1",
      author: "Author 1",
      external_reading_url: manualUrl,
      external_reading_mode: null,
      published: true
    },
    {
      id: "unlinked-book",
      source_id: source.id,
      source_identifier: "8002",
      title: "Gutenberg title 2",
      author: "Author 2",
      external_reading_url: null,
      external_reading_mode: null,
      published: false
    }
  ];
  const logs = [];
  const sourceUpdates = [];
  const bookUpdates = [];
  const fetchCalls = [];
  const otherProviderCalls = [];
  let mockRequestCount = 0;
  const gutenberg = new GutenbergAdapter({
    request: fakeRequest((provider, url) => {
      mockRequestCount++;
      assert.equal(provider, "Project Gutenberg catalogue");
      assert.equal(new URL(url).hostname, "gutendex.com");
      return {
        results: Array.from({ length: 6 }, (_, index) => {
          const id = 8001 + index;
          return {
            id,
            title: `Gutenberg title ${index + 1}`,
            copyright: false,
            authors: [{ name: `Author ${index + 1}` }],
            formats: {
              "text/html": `https://www.gutenberg.org/ebooks/${id}.html.images`
            }
          };
        })
      };
    })
  });
  const database = {
    enabled: false,
    getWebsiteSettings: async () => ({}),
    list: async (table) => ({ rows: table === "books" ? books : [], count: books.length }),
    get: async (table, id) => table === "books" ? books.find((book) => book.id === id) : null,
    update: async (table, id, patch) => {
      if (table === "books") {
        bookUpdates.push(patch);
        Object.assign(books.find((book) => book.id === id), patch);
      }
      if (table === "sources") {
        sourceUpdates.push(patch);
        Object.assign(source, patch);
      }
    },
    insert: async (table, record) => {
      if (table === "books") {
        const inserted = { id: `inserted-${record.source_identifier}`, ...record };
        books.push(inserted);
        return inserted;
      }
      if (table === "source_sync_logs") logs.push(record);
      return record;
    }
  };
  const result = await runGutenbergTestSync(source, {
    database,
    sourceRegistry: {
      gutenberg: {
        definition: gutenberg.definition,
        fetchRecords: (options) => {
          fetchCalls.push(options);
          return gutenberg.fetchRecords(options);
        }
      },
      "open-library": { fetchRecords: async () => otherProviderCalls.push("open-library") },
      "google-books": { fetchRecords: async () => otherProviderCalls.push("google-books") },
      wikisource: { fetchRecords: async () => otherProviderCalls.push("wikisource") },
      doab: { fetchRecords: async () => otherProviderCalls.push("doab") },
      "standard-ebooks": { fetchRecords: async () => otherProviderCalls.push("standard-ebooks") },
      anilist: { fetchRecords: async () => otherProviderCalls.push("anilist") },
      kitsu: { fetchRecords: async () => otherProviderCalls.push("kitsu") },
      mangaplus: { fetchRecords: async () => otherProviderCalls.push("mangaplus") }
    },
    logger: { error() {} }
  });

  assert.equal(mockRequestCount, 1);
  assert.deepEqual(fetchCalls, [{ limit: 5, cursor: "1" }]);
  assert.deepEqual(otherProviderCalls, []);
  assert.equal(result.discovered, 5);
  assert.equal(result.imported, 3);
  assert.equal(result.updated, 1);
  assert.equal(result.duplicates, 2);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.reading_links_detected, 5);
  assert.equal(books.length, 5);
  assert.equal(books[0].external_reading_url, manualUrl);
  assert.equal(books[0].published, true);
  assert.equal(books[1].external_reading_url, "https://www.gutenberg.org/ebooks/8002.html.images");
  assert.equal(books[1].published, false);
  assert.equal(bookUpdates.some((patch) => Object.hasOwn(patch, "published")), false);
  assert.deepEqual(bookUpdates[0], {
    external_reading_url: "https://www.gutenberg.org/ebooks/8002.html.images",
    external_reading_mode: null
  });
  for (const book of books) {
    if (book.source_id !== source.id) continue;
    assert.equal(
      getExternalReadingLink(book.external_reading_url, "book")?.provider,
      book.external_reading_url === manualUrl ? "Google Books" : "Project Gutenberg"
    );
    if (book.external_reading_url !== manualUrl) assert.equal(book.external_reading_mode, null);
    if (book.source_identifier !== "8001") assert.equal(book.published, false);
  }
  assert.equal(books.filter((book) =>
    getExternalReadingLink(book.external_reading_url, "book")
  ).length, 5);
  assert.equal(books.filter((book) =>
    getExternalReadingLink(book.external_reading_url, "book")?.provider === "Project Gutenberg"
  ).length, 4);
  assert.deepEqual(sourceUpdates, []);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].added, 3);
  assert.equal(logs[0].reading_links_detected, 5);
  assert.equal(logs[0].updated, 1);
  assert.equal(logs[0].duplicates, 2);
  assert.equal(logs[0].skipped, 1);
});

test("Gutenberg test sync rejects an adapter response above five before importing", async () => {
  const books = [];
  const logs = [];
  let fetchOptions;
  const otherProviderCalls = [];
  const records = Array.from({ length: 6 }, (_, index) => ({
    title: `Over-limit book ${index + 1}`,
    author: "Test author",
    source_identifier: String(index + 1),
    source_url: `https://www.gutenberg.org/ebooks/${index + 1}`,
    external_reading_url: `https://www.gutenberg.org/ebooks/${index + 1}.html.images`
  }));
  const result = await runGutenbergTestSync(null, {
    database: {
      getWebsiteSettings: async () => ({}),
      list: async () => ({ rows: [], count: 0 }),
      insert: async (table, record) => {
        if (table === "books") books.push(record);
        if (table === "source_sync_logs") logs.push(record);
      }
    },
    sourceRegistry: {
      gutenberg: {
        definition: { name: "Project Gutenberg" },
        fetchRecords: async (options) => {
          fetchOptions = options;
          return { records };
        }
      },
      "open-library": { fetchRecords: async () => otherProviderCalls.push("open-library") },
      "google-books": { fetchRecords: async () => otherProviderCalls.push("google-books") },
      wikisource: { fetchRecords: async () => otherProviderCalls.push("wikisource") }
    },
    logger: { error() {} }
  });

  assert.deepEqual(fetchOptions, { limit: 5, cursor: "1" });
  assert.deepEqual(otherProviderCalls, []);
  assert.equal(result.status, "test-failed");
  assert.equal(result.discovered, 6);
  assert.equal(result.imported, 0);
  assert.equal(result.failed, 1);
  assert.deepEqual(books, []);
  assert.equal(logs.length, 1);
});

test("Standard Ebooks OPDS feed imports only validated source links and follows next links", async () => {
  let requested;
  const adapter = new StandardEbooksAdapter({
    request: fakeRequest((provider, url) => {
      requested = url;
      return `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>https://standardebooks.org/ebooks/author/title</id><title>Title</title><author><name>Author</name></author><link rel="alternate" type="text/html" href="https://standardebooks.org/ebooks/author/title"/><link rel="http://opds-spec.org/image" href="https://standardebooks.org/ebooks/author/title/images/cover.jpg"/></entry><link rel="next" href="https://standardebooks.org/opds/all?page=2"/></feed>`;
    })
  });
  const result = await adapter.fetchRecords({ limit: 5 });
  assert.equal(requested, "https://standardebooks.org/opds/all");
  assert.equal(result.nextCursor, "https://standardebooks.org/opds/all?page=2");
  assert.equal(result.records[0].author, "Author");
  assert.equal(result.records[0].internal_reading_allowed, false);
});

test("Wikisource API consumes continuation cursors and builds canonical source links", async () => {
  let requested;
  const adapter = new WikisourceAdapter({
    request: fakeRequest((provider, url) => {
      requested = new URL(url);
      return {
        continue: { gcmcontinue: "next-page" },
        query: { pages: [{
          pageid: 42,
          title: "Safe book",
          extract: "Summary",
          canonicalurl: "https://en.wikisource.org/wiki/Canonical_text"
        }] }
      };
    })
  });
  const result = await adapter.fetchRecords({ limit: 8, cursor: "prior-page" });
  assert.equal(requested.searchParams.get("gcmcontinue"), "prior-page");
  assert.equal(requested.searchParams.get("gcmlimit"), "8");
  assert.equal(result.nextCursor, "next-page");
  assert.equal(result.records[0].source_url, "https://en.wikisource.org/wiki/Canonical_text");
  assert.equal(result.records[0].external_reading_url, result.records[0].source_url);
});

test("Wikisource does not invent an external reading link without a provider URL", async () => {
  const adapter = new WikisourceAdapter({
    request: fakeRequest({
      query: {
        pages: [{
          pageid: 43,
          title: "Text without URL",
          extract: "Summary"
        }]
      }
    })
  });
  const result = await adapter.fetchRecords({ limit: 1 });
  assert.equal(result.records[0].source_url, "https://en.wikisource.org/wiki/Text_without_URL");
  assert.equal(result.records[0].external_reading_url, null);
});

test("Wikisource official reading links are persisted through the source sync path", async () => {
  const inserted = [];
  const adapter = new WikisourceAdapter({
    request: fakeRequest({
      query: {
        pages: [{
          pageid: 44,
          title: "Provider-linked text",
          canonicalurl: "https://en.wikisource.org/wiki/Provider_linked_text"
        }]
      }
    })
  });
  const result = await runSource({ id: "wikisource-source", slug: "wikisource" }, {
    database: {
      getWebsiteSettings: async () => ({}),
      list: async () => ({ rows: [], count: 0 }),
      insert: async (table, record) => {
        if (table === "books") inserted.push(record);
        return record;
      },
      update: async () => ({})
    },
    sourceRegistry: { wikisource: adapter },
    logger: { error() {} }
  });

  assert.equal(result.status, "completed");
  assert.equal(result.added, 1);
  assert.equal(inserted[0].external_reading_url, "https://en.wikisource.org/wiki/Provider_linked_text");
  assert.equal(inserted[0].external_reading_mode, null);
  assert.equal(inserted[0].published, false);
});

test("DOAB OAI-PMH records normalize title, creator, rights and resumption token", async () => {
  let requested;
  const adapter = new DoabAdapter({
    request: fakeRequest((provider, url) => {
      requested = new URL(url);
      return `<?xml version="1.0"?><OAI-PMH xmlns="http://www.openarchives.org/OAI/2.0/"><ListRecords><record><header><identifier>oai:doabooks.org:123</identifier></header><metadata><oai_dc:dc xmlns:oai_dc="http://www.openarchives.org/OAI/2.0/oai_dc/" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Open book</dc:title><dc:creator>Author</dc:creator><dc:identifier>https://directory.doabooks.org/handle/20.500.12854/123</dc:identifier><dc:rights>CC BY</dc:rights></oai_dc:dc></metadata></record><resumptionToken>cursor-2</resumptionToken></ListRecords></OAI-PMH>`;
    })
  });
  const result = await adapter.fetchRecords({ limit: 10 });
  assert.equal(requested.searchParams.get("metadataPrefix"), "oai_dc");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].title, "Open book");
  assert.equal(result.records[0].license, "CC BY");
  assert.equal(result.nextCursor, "cursor-2");
});

test("AniList uses GraphQL adult filtering and page-based pagination", async () => {
  let body;
  const adapter = new AniListAdapter({
    request: fakeRequest((provider, url, options) => {
      body = options.body;
      return {
        data: {
          Page: {
            pageInfo: { hasNextPage: true },
            media: [{
              id: 15,
              isAdult: false,
              title: { romaji: "Manga title" },
              coverImage: { extraLarge: "https://s4.anilist.co/file/cover-large.jpg", large: "https://s4.anilist.co/file/cover.jpg" },
              externalLinks: [
                { site: "MANGA Plus", url: "https://mangaplus.shueisha.co.jp/viewer/15" },
                { site: "Unofficial", url: "https://mangaplus.shueisha.co.jp.evil.test/viewer/15" }
              ],
              genres: ["Drama"],
              siteUrl: "https://anilist.co/manga/15",
              status: "FINISHED"
            }]
          }
        }
      };
    })
  });
  const result = await adapter.fetchRecords({ limit: 12, cursor: "3" });
  assert.match(body.query, /isAdult: false/);
  assert.match(body.query, /externalLinks\s*\{\s*url site type\s*\}/);
  assert.equal(body.variables.page, 3);
  assert.equal(body.variables.perPage, 12);
  assert.equal(result.nextCursor, "4");
  assert.equal(result.records[0].cover_url, "https://s4.anilist.co/file/cover-large.jpg");
  assert.equal(result.records[0].external_reading_url, "https://mangaplus.shueisha.co.jp/viewer/15");
  assert.equal(result.records[0].internal_reading_allowed, false);
});

test("Kitsu filters mature ratings, requests categories and uses offset pagination", async () => {
  let requested, requestOptions;
  const adapter = new KitsuAdapter({
    request: fakeRequest((provider, url, options) => {
      requested = new URL(url);
      requestOptions = options;
      return {
        links: { next: "https://kitsu.io/api/edge/manga?page[offset]=4" },
        data: [
          {
            id: "safe",
            attributes: {
              canonicalTitle: "Safe",
              slug: "safe",
              ageRating: "PG",
              posterImage: { large: "https://media.kitsu.app/edge/manga/1/cover_image/large.jpg" }
            }
          },
          { id: "mature", attributes: { canonicalTitle: "Mature", slug: "mature", ageRating: "R18" } }
        ],
        included: []
      };
    })
  });
  const result = await adapter.fetchRecords({ limit: 4, cursor: "0" });
  assert.equal(requested.searchParams.get("page[offset]"), "0");
  assert.equal(requested.searchParams.get("include"), "categories");
  assert.equal(requestOptions.headers.Accept, "application/vnd.api+json");
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].title, "Safe");
  assert.equal(result.records[0].cover_url, "https://media.kitsu.app/edge/manga/1/cover_image/large.jpg");
  assert.equal(result.nextCursor, "4");
});

test("MANGA Plus only accepts official publisher title/viewer URLs", () => {
  const adapter = new MangaPlusAdapter();
  const record = adapter.normalizeLink({
    title: "Licensed title",
    external_reading_url: "https://mangaplus.shueisha.co.jp/titles/100000"
  });
  assert.equal(record.source_identifier, "100000");
  assert.equal(record.external_reading_url, "https://mangaplus.shueisha.co.jp/titles/100000");
  assert.equal(record.internal_reading_allowed, false);
  assert.throws(() => adapter.normalizeLink({
    title: "Unsafe",
    external_reading_url: "https://mangaplus.shueisha.co.jp.evil.test/titles/1"
  }), /official HTTPS title or viewer URLs/);
  assert.equal(adapter.definition.automaticSync, false);
});

test("provider requests cache successful responses and respect Retry-After", async () => {
  const cache = new Map(), rateState = new Map(), waits = [];
  let current = 1000, calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 429, headers: { get: () => "2" } };
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
  };
  const options = {
    allowedHosts: ["openlibrary.org"],
    fetchImpl,
    cache,
    rateState,
    now: () => current,
    sleep: async (ms) => { waits.push(ms); current += ms; },
    minIntervalMs: 0
  };
  const first = await fetchProvider("test-provider", "https://openlibrary.org/search.json", options);
  const second = await fetchProvider("test-provider", "https://openlibrary.org/search.json", options);
  assert.deepEqual(first, { ok: true });
  assert.deepEqual(second, first);
  assert.equal(calls, 2);
  assert.ok(waits.includes(2000));
});

test("provider failures are bounded and do not leak requested URLs", async () => {
  let calls = 0;
  await assert.rejects(
    fetchProvider("Open Library", "https://openlibrary.org/search.json", {
      allowedHosts: ["openlibrary.org"],
      cache: new Map(),
      rateState: new Map(),
      minIntervalMs: 0,
      maxRetries: 1,
      sleep: async () => {},
      fetchImpl: async () => { calls++; return { ok: false, status: 503 }; }
    }),
    (error) => {
      assert.match(error.message, /Open Library returned HTTP 503/);
      assert.doesNotMatch(error.message, /https:\/\/openlibrary.org/);
      return true;
    }
  );
  assert.equal(calls, 2);
});

test("sync deduplicates provider IDs and ISBNs while keeping other sources isolated", async () => {
  const events = [];
  const updates = [];
  const database = {
    enabled: false,
    findContentDuplicate: async (table, keys) => keys.sourceIdentifier === "existing"
      ? { id: "book-1", source_id: "source-id", source_identifier: "existing" }
      : keys.isbn === "9781234567890"
        ? { id: "book-2", source_id: "another-source", source_identifier: "other" }
        : null,
    update: async (table, id, patch) => {
      if (table === "books") {
        events.push(`updated:${id}`);
        updates.push({ id, patch });
      }
    },
    insert: async (table, record) => { if (table === "books") events.push(`inserted:${table}:${record.source_identifier}`); }
  };
  const adapter = {
    definition: { slug: "test-source", name: "Test source", type: "book" },
    testConnection: async () => true,
    fetchRecords: async () => ({
      records: [
        { title: "Same ID", source_identifier: "existing", source_url: "https://openlibrary.org/works/OL1W" },
        { title: "Same ISBN", source_identifier: "new-id", isbn: "9781234567890", source_url: "https://openlibrary.org/works/OL2W" },
        { title: "New", source_identifier: "new", source_url: "https://openlibrary.org/works/OL3W" }
      ],
      nextCursor: "next"
    })
  };
  const result = await runSource(
    { id: "source-id", slug: "test-source", imported_count: 7 },
    { database, sourceRegistry: { "test-source": adapter }, logger: { error() {} } }
  );
  assert.equal(result.status, "completed");
  assert.equal(result.next_cursor, "next");
  assert.equal(result.duplicates, 2);
  assert.equal(result.added, 1);
  assert.equal(result.updated, 2);
  assert.deepEqual(events, ["updated:book-1", "updated:book-2", "inserted:books:new"]);
  assert.ok(updates.every(({ patch }) => !("source_id" in patch) && !("published" in patch)));
});

test("sync updates preserve publication state and an existing cover when provider metadata omits it", async () => {
  const existing = {
    id: "book-1",
    source_id: "source-1",
    source_identifier: "same-book",
    cover_url: "https://covers.openlibrary.org/b/id/88-L.jpg",
    published: true
  };
  let bookUpdate;
  const result = await runSource({ id: "source-1", slug: "open-library" }, {
    database: {
      enabled: false,
      hasSourceSyncCursor: async () => true,
      getWebsiteSettings: async () => ({}),
      findContentDuplicate: async () => existing,
      update: async (table, id, patch) => {
        if (table === "books") {
          bookUpdate = patch;
          Object.assign(existing, patch);
        }
      },
      insert: async () => {}
    },
    sourceRegistry: {
      "open-library": {
        definition: { slug: "open-library", name: "Open Library", type: "book" },
        fetchRecords: async () => ({
          records: [{
            title: "Updated catalogue title",
            source_identifier: "same-book",
            source_url: "https://openlibrary.org/works/OL1W"
          }]
        })
      }
    },
    logger: { error() {} }
  });

  assert.equal(result.updated, 1);
  assert.equal(existing.cover_url, "https://covers.openlibrary.org/b/id/88-L.jpg");
  assert.equal(existing.published, true);
  assert.equal(Object.hasOwn(bookUpdate, "published"), false);
  assert.equal(Object.hasOwn(bookUpdate, "cover_url"), false);
});

test("cross-provider book import matches ISBN-10 to ISBN-13, merges only missing metadata, and logs the duplicate", async () => {
  const existing = {
    id: "existing-book",
    source_id: "open-library-source",
    source_identifier: "/works/OL1W",
    title: "Existing title",
    author: "Jane Doe",
    isbn: "0-306-40615-2",
    description: "",
    cover_url: "https://covers.openlibrary.org/b/id/123-L.jpg",
    external_reading_url: "https://books.google.com/books?id=manual-preview",
    external_reading_mode: null,
    published: true
  };
  const logs = [];
  const sourceUpdates = [];
  const updates = [];
  const database = {
    enabled: false,
    hasSourceSyncCursor: async () => true,
    getWebsiteSettings: async () => ({}),
    list: async () => ({ rows: [existing], count: 1 }),
    update: async (table, id, patch) => {
      if (table === "books") {
        updates.push({ id, patch });
        Object.assign(existing, patch);
      }
      if (table === "sources") sourceUpdates.push(patch);
    },
    insert: async (table, record) => {
      if (table === "source_sync_logs") logs.push(record);
      if (table === "books") throw new Error("A duplicate book must not be inserted.");
    }
  };
  const result = await runSource({ id: "google-source", slug: "google-books", imported_count: 7 }, {
    database,
    sourceRegistry: {
      "google-books": {
        definition: { slug: "google-books", name: "Google Books", type: "book" },
        fetchRecords: async () => ({
          records: [{
            title: "A differently formatted title",
            author: "Other Author",
            isbn: "978-0-306-40615-7",
            description: "New description",
            genre: "History",
            cover_url: "https://books.google.com/cover.jpg",
            source_identifier: "google-volume-1",
            source_url: "https://books.google.com/books?id=google-volume-1",
            external_reading_url: "https://books.google.com/books?id=provider-preview",
            external_reading_mode: "full"
          }]
        })
      }
    },
    logger: { error() {} }
  });

  assert.equal(result.status, "completed");
  assert.equal(result.added, 0);
  assert.equal(result.duplicates, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.skipped, 0);
  assert.equal(existing.title, "Existing title");
  assert.equal(existing.author, "Jane Doe");
  assert.equal(existing.description, "New description");
  assert.equal(existing.genre, "History");
  assert.equal(existing.cover_url, "https://covers.openlibrary.org/b/id/123-L.jpg");
  assert.equal(existing.external_reading_url, "https://books.google.com/books?id=manual-preview");
  assert.equal(existing.external_reading_mode, null);
  assert.equal(existing.published, true);
  assert.equal(existing.source_id, "open-library-source");
  assert.equal(existing.source_identifier, "/works/OL1W");
  assert.deepEqual(updates[0], {
    id: "existing-book",
    patch: { description: "New description", genre: "History" }
  });
  assert.equal(logs[0].source_id, "google-source");
  assert.equal(logs[0].duplicates, 1);
  assert.equal(logs[0].updated, 1);
  assert.equal(sourceUpdates[0].imported_count, 7);
});

test("cross-provider manga import matches normalized title and creator aliases", async () => {
  const existing = {
    id: "existing-manga",
    source_id: "anilist-source",
    source_identifier: "15",
    title: "Cafe - The Alchemist",
    author: "Jane Doe",
    artist: null,
    alternative_title: null,
    description: null,
    cover_url: "https://s4.anilist.co/file/cover.jpg",
    published: false
  };
  const updates = [];
  const database = {
    enabled: false,
    hasSourceSyncCursor: async () => true,
    getWebsiteSettings: async () => ({}),
    list: async () => ({ rows: [existing], count: 1 }),
    update: async (table, id, patch) => {
      if (table === "manga") {
        updates.push(patch);
        Object.assign(existing, patch);
      }
    },
    insert: async (table) => {
      if (table === "manga") throw new Error("A duplicate manga must not be inserted.");
    }
  };
  const result = await runSource({ id: "kitsu-source", slug: "kitsu" }, {
    database,
    sourceRegistry: {
      kitsu: {
        definition: { slug: "kitsu", name: "Kitsu", type: "manga" },
        fetchRecords: async () => ({
          records: [{
            title: "Café: The Alchemist",
            alternative_title: "Another title",
            artist: "Doe, Jane",
            description: "Missing synopsis filled.",
            cover_url: "https://media.kitsu.app/new-cover.jpg",
            source_identifier: "kitsu-1",
            source_url: "https://kitsu.io/manga/kitsu-1"
          }]
        })
      }
    },
    logger: { error() {} }
  });

  assert.equal(result.added, 0);
  assert.equal(result.duplicates, 1);
  assert.equal(result.updated, 1);
  assert.equal(existing.alternative_title, "Another title");
  assert.equal(existing.description, "Missing synopsis filled.");
  assert.equal(existing.cover_url, "https://s4.anilist.co/file/cover.jpg");
  assert.equal(existing.published, false);
  assert.equal(existing.source_id, "anilist-source");
  assert.equal(existing.author, "Jane Doe");
  assert.equal(existing.artist, "Doe, Jane");
  assert.deepEqual(updates, [{
    alternative_title: "Another title",
    artist: "Doe, Jane",
    description: "Missing synopsis filled."
  }]);
});

test("sync stores detected reading links and preserves valid manual links", async () => {
  const manualUrl = "https://books.google.com/books?id=manual-preview";
  const books = [
    {
      id: "manual-book",
      source_id: "manual-source",
      source_identifier: "manual-id",
      title: "Manual link title",
      author: "Writer",
      external_reading_url: manualUrl,
      external_reading_mode: null,
      cover_url: "https://covers.openlibrary.org/b/id/1-L.jpg",
      published: true
    },
    {
      id: "unsafe-book",
      source_id: "old-source",
      source_identifier: "unsafe-id",
      title: "Unsafe stored link",
      author: "Writer Two",
      external_reading_url: "https://evil.example/read",
      external_reading_mode: null,
      published: false
    }
  ];
  const updates = [];
  const inserted = [];
  const database = {
    hasSourceSyncCursor: async () => true,
    getWebsiteSettings: async () => ({}),
    list: async () => ({ rows: books, count: books.length }),
    update: async (table, id, patch) => {
      if (table === "books") {
        updates.push({ id, patch });
        const row = books.find((book) => book.id === id);
        Object.assign(row, patch);
        return row;
      }
      return { id, ...patch };
    },
    insert: async (table, record) => {
      if (table === "books") {
        const row = { id: `inserted-${inserted.length}`, ...record };
        inserted.push(row);
        books.push(row);
        return row;
      }
      return record;
    }
  };
  const result = await runSource({ id: "google-source", slug: "google-books" }, {
    database,
    sourceRegistry: {
      "google-books": {
        definition: { name: "Google Books", type: "book" },
        fetchRecords: async () => ({
          records: [
            {
              title: "Manual link title",
              author: "Writer",
              source_identifier: "google-manual-duplicate",
              source_url: "https://books.google.com/books?id=manual-duplicate",
              external_reading_url: "https://books.google.com/books?id=provider-preview"
            },
            {
              title: "Unsafe stored link",
              author: "Writer Two",
              source_identifier: "google-unsafe-duplicate",
              source_url: "https://books.google.com/books?id=unsafe-duplicate",
              external_reading_url: "https://books.google.com/books?id=full-view&output=reader",
              external_reading_mode: "full"
            },
            {
              title: "New full-view title",
              author: "Another Writer",
              source_identifier: "google-new",
              source_url: "https://books.google.com/books?id=new",
              external_reading_url: "https://books.google.com/books?id=new&output=reader",
              external_reading_mode: "full"
            }
          ]
        })
      }
    },
    logger: { error() {} }
  });

  assert.equal(result.status, "completed");
  assert.equal(result.duplicates, 2);
  assert.equal(result.updated, 1);
  assert.equal(result.added, 1);
  assert.equal(books[0].external_reading_url, manualUrl);
  assert.equal(books[0].external_reading_mode, null);
  assert.equal(books[0].cover_url, "https://covers.openlibrary.org/b/id/1-L.jpg");
  assert.equal(books[0].published, true);
  assert.equal(books[1].external_reading_url, "https://books.google.com/books?id=full-view&output=reader");
  assert.equal(books[1].external_reading_mode, "full");
  assert.deepEqual(updates[0].patch, {
    external_reading_url: "https://books.google.com/books?id=full-view&output=reader",
    external_reading_mode: "full"
  });
  assert.equal(inserted[0].external_reading_url, "https://books.google.com/books?id=new&output=reader");
  assert.equal(inserted[0].external_reading_mode, "full");
  assert.equal(inserted[0].published, false);
});

test("a failed provider does not prevent other providers from syncing", async () => {
  const inserted = [];
  const database = {
    enabled: false,
    list: async () => ({ rows: [] }),
    insert: async (table, record) => inserted.push({ table, record })
  };
  const sourceRegistry = {
    failing: {
      definition: { slug: "failing", name: "Failing", type: "book" },
      testConnection: async () => true,
      fetchRecords: async () => { throw new Error("temporary provider outage"); }
    },
    healthy: {
      definition: { slug: "healthy", name: "Healthy", type: "book" },
      testConnection: async () => true,
      fetchRecords: async () => ({
        records: [{ title: "Imported", source_identifier: "h-1", source_url: "https://openlibrary.org/works/OL9W" }]
      })
    }
  };
  const result = await require("../server/jobs/sync").runAllSources({
    database,
    sourceRegistry,
    logger: { error() {} }
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.results.map((item) => item.status), ["failed", "completed"]);
  assert.ok(inserted.some(({ table }) => table === "books"));
});

test("global maintenance mode pauses all source synchronization", async () => {
  let fetchCount = 0;
  const result = await require("../server/jobs/sync").runAllSources({
    database: {
      getWebsiteSettings: async () => ({ maintenance_mode: true }),
      enabled: false
    },
    sourceRegistry: {
      healthy: {
        definition: { slug: "healthy", name: "Healthy", type: "book" },
        fetchRecords: async () => { fetchCount++; return { records: [] }; }
      }
    }
  });
  assert.deepEqual(result, { ok: true, paused: true, reason: "maintenance-mode", results: [] });
  assert.equal(fetchCount, 0);

  const manual = await require("../server/jobs/sync").runSource(
    { slug: "healthy" },
    {
      database: { getWebsiteSettings: async () => ({ maintenance_mode: true }) },
      sourceRegistry: {
        healthy: {
          definition: { slug: "healthy", name: "Healthy", type: "book" },
          fetchRecords: async () => { fetchCount++; return { records: [] }; }
        }
      }
    }
  );
  assert.equal(manual.status, "paused");
  assert.equal(fetchCount, 0);
});

test("sync is blocked until the source cursor migration is available", async () => {
  let fetchCount = 0;
  const result = await require("../server/jobs/sync").runAllSources({
    database: {
      hasSourceSyncCursor: async () => false,
      enabled: false
    },
    sourceRegistry: {
      healthy: {
        definition: { slug: "healthy", name: "Healthy", type: "book" },
        fetchRecords: async () => { fetchCount++; return { records: [] }; }
      }
    }
  });
  assert.equal(result.blocked, true);
  assert.equal(result.reason, "migration-required");
  assert.equal(fetchCount, 0);
});

test("Open Library test sync imports at most five records without overwriting duplicates or writing cursors", async () => {
  const { runOpenLibraryTestSync } = require("../server/jobs/sync");
  const source = { id: "open-library-source", slug: "open-library", enabled: true, imported_count: 0 };
  const books = [{
    id: "existing",
    source_id: source.id,
    source_identifier: "/works/OL1W"
  }];
  const logs = [];
  const fetchCalls = [];
  const sourceUpdates = [];
  const records = [
    { title: "Existing", source_identifier: "/works/OL1W", source_url: "https://openlibrary.org/works/OL1W" },
    { title: "New Two", source_identifier: "/works/OL2W", source_url: "https://openlibrary.org/works/OL2W" },
    { title: "New Three", source_identifier: "/works/OL3W", source_url: "https://openlibrary.org/works/OL3W" },
    { title: "New Four", source_identifier: "/works/OL4W", source_url: "https://openlibrary.org/works/OL4W" },
    { title: "Invalid URL", source_identifier: "/works/OL5W", source_url: "https://example.com/OL5W" }
  ];
  const database = {
    hasSourceSyncCursor: async () => false,
    findContentDuplicate: async (table, keys) => books.find((book) =>
      (book.source_id === keys.sourceId && book.source_identifier === keys.sourceIdentifier) ||
      (keys.isbn && book.isbn === keys.isbn)
    ) || null,
    insert: async (table, record) => {
      if (table === "books") books.push(record);
      if (table === "source_sync_logs") logs.push(record);
    },
    update: async (table, id, patch) => {
      if (table === "sources") {
        sourceUpdates.push(patch);
        Object.assign(source, patch);
      } else if (table === "books") {
        Object.assign(books.find((book) => book.id === id), patch);
      }
    }
  };
  const result = await runOpenLibraryTestSync(source, {
    database,
    sourceRegistry: {
      "open-library": {
        definition: { name: "Open Library", type: "book" },
        fetchRecords: async (options) => {
          fetchCalls.push(options);
          return { records };
        }
      }
    },
    logger: { error() {} }
  });

  assert.deepEqual(fetchCalls, [{ limit: 5, cursor: "0" }]);
  assert.equal(result.fetched, 5);
  assert.equal(result.imported, 3);
  assert.equal(result.duplicates, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.failed, 0);
  assert.equal(books.length, 4);
  assert.ok(books.slice(1).every((book) => book.published === false && book.internal_reading_allowed === false));
  assert.equal(source.imported_count, 3);
  assert.equal(sourceUpdates.some((patch) => "sync_cursor" in patch), false);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].source_name, "Open Library");
  assert.equal(logs[0].discovered, 5);
  assert.equal(logs[0].added, 3);
  assert.equal(logs[0].updated, 1);
  assert.equal(logs[0].skipped, 1);

  const secondRun = await runOpenLibraryTestSync(source, {
    database,
    sourceRegistry: {
      "open-library": {
        definition: { name: "Open Library", type: "book" },
        fetchRecords: async () => ({ records })
      }
    },
    logger: { error() {} }
  });
  assert.equal(secondRun.imported, 0);
  assert.equal(secondRun.duplicates, 4);
  assert.equal(books.length, 4);
});

test("provider connectivity checks skip unavailable credentials and never synchronize", async () => {
  let syncCount = 0;
  const results = await checkProviders({
    configured: {
      definition: { name: "Configured", mode: "catalogue-api" },
      isConfigured: () => true,
      testConnection: async () => true
    },
    missing: {
      definition: { name: "Missing key", mode: "catalogue-api", requiredEnv: "PROVIDER_KEY" },
      isConfigured: () => false,
      testConnection: async () => { syncCount++; }
    },
    links: {
      definition: { name: "Link-only", mode: "publisher-links-only" },
      isConfigured: () => true,
      testConnection: async () => { syncCount++; }
    }
  });
  assert.deepEqual(results.map(({ status }) => status), ["reachable", "configuration-required", "link-only"]);
  assert.match(results[0].message, /No catalogue sync or database write/);
  assert.equal(syncCount, 0);
});

test("HTTP helper rejects non-HTTPS and non-provider endpoints before fetch", async () => {
  resetHttpState();
  await assert.rejects(fetchProvider("test", "http://openlibrary.org/x", { allowedHosts: ["openlibrary.org"] }), /HTTPS/);
  await assert.rejects(fetchProvider("test", "https://evil.test/x", { allowedHosts: ["openlibrary.org"] }), /approved provider host/);
});

test("provider redirects remain inside the host allowlist", async () => {
  let requests = 0;
  await assert.rejects(fetchProvider("Google Books", "https://books.google.com/volumes?key=private", {
    allowedHosts: ["books.google.com"],
    minIntervalMs: 0,
    maxRetries: 0,
    useCache: false,
    fetchImpl: async () => {
      requests++;
      return {
        status: 302,
        ok: false,
        headers: { get: () => "https://attacker.example/collect" }
      };
    }
  }), /redirected outside its approved provider hosts/);
  assert.equal(requests, 1);
});
