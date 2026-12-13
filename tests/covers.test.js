const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

process.env.SUPABASE_URL = "";
process.env.SUPABASE_SERVICE_ROLE_KEY = "";

const store = require("../server/database/store");
const { runSource } = require("../server/jobs/sync");
const { normalizeBook, normalizeManga } = require("../server/integrations/normalizer");

const root = path.join(__dirname, "..");

test("normalized cover URLs upgrade allowed provider HTTP images and reject invalid hosts", () => {
  const book = normalizeBook({
    title: "Google cover",
    source_identifier: "google-1",
    source_url: "https://books.google.com/books?id=google-1",
    cover_url: "http://books.google.com/books/content?id=google-1"
  });
  assert.equal(book.cover_url, "https://books.google.com/books/content?id=google-1");

  const manga = normalizeManga({
    title: "Manga cover",
    source_identifier: "anilist-1",
    source_url: "https://anilist.co/manga/1",
    cover_url: "https://images.example.test/cover.jpg"
  });
  assert.equal(manga.cover_url, null);
});

test("provider cover metadata is included in database insert payloads", async () => {
  const inserted = [];
  const database = {
    hasSourceSyncCursor: async () => true,
    getWebsiteSettings: async () => ({}),
    list: async () => ({ rows: [] }),
    insert: async (table, record) => {
      if (table === "books") inserted.push(record);
    },
    update: async () => null
  };
  const adapter = {
    definition: { slug: "test-books", name: "Test books", type: "book" },
    fetchRecords: async () => ({
      records: [{
        title: "Cover persisted",
        source_identifier: "cover-1",
        source_url: "https://www.gutenberg.org/ebooks/1",
        cover_url: "https://www.gutenberg.org/cache/epub/1/pg1.cover.medium.jpg"
      }]
    })
  };

  const result = await runSource({ id: "test-source", slug: "test-books" }, {
    database,
    sourceRegistry: { "test-books": adapter },
    logger: { error() {} }
  });
  assert.equal(result.status, "completed");
  assert.equal(inserted.length, 1);
  assert.equal(inserted[0].cover_url, "https://www.gutenberg.org/cache/epub/1/pg1.cover.medium.jpg");
  assert.equal(inserted[0].published, false);
});

test("database updates preserve saved book and manga covers when the new value is empty", {
  skip: store.enabled
}, async () => {
  const previousBooks = store.memory.books;
  const previousManga = store.memory.manga;
  store.memory.books = [];
  store.memory.manga = [];
  try {
    const book = await store.insert("books", {
      id: "cover-book-test",
      title: "Book",
      cover_url: "https://covers.openlibrary.org/b/id/123-L.jpg"
    });
    const manga = await store.insert("manga", {
      id: "cover-manga-test",
      title: "Manga",
      cover_url: "https://media.kitsu.app/cover.jpg"
    });
    const updatedBook = await store.update("books", book.id, { title: "Updated book", cover_url: null });
    const updatedManga = await store.update("manga", manga.id, { title: "Updated manga", cover_url: "" });
    assert.equal(updatedBook.cover_url, book.cover_url);
    assert.equal(updatedManga.cover_url, manga.cover_url);
    const emptyCover = await store.insert("books", { id: "empty-cover-test", title: "No cover", cover_url: "" });
    assert.equal(emptyCover.cover_url, null);
  } finally {
    store.memory.books = previousBooks;
    store.memory.manga = previousManga;
  }
});

test("shared frontend cover helper chooses safe URLs and replaces failed images", () => {
  let onImageError;
  const context = {
    document: {
      addEventListener(type, handler, capture) {
        assert.equal(type, "error");
        assert.equal(capture, true);
        onImageError = handler;
      }
    },
    location: { origin: "https://readro.example" },
    URL,
    window: {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, "js", "main.js"), "utf8"), context);
  const covers = context.window.ReadRo;
  assert.equal(covers.cover({ cover_url: "http://books.google.com/cover.jpg" }), "https://books.google.com/cover.jpg");
  assert.equal(covers.cover({ cover_url: "javascript:alert(1)" }), "/assets/default-covers/cover.svg");

  const image = {
    tagName: "IMG",
    classList: { contains: (name) => name === "cover-image" },
    dataset: {},
    src: "https://unavailable.example/cover.jpg"
  };
  onImageError({ target: image });
  assert.equal(image.src, "/assets/default-covers/cover.svg");
  assert.equal(image.dataset.coverFallback, "true");
});

test("catalogue, detail, search, and admin image renderers use shared cover fallbacks", () => {
  const main = fs.readFileSync(path.join(root, "js", "main.js"), "utf8");
  assert.match(main, /DEFAULT_COVER_URL/);
  assert.match(main, /image\.dataset\.coverFallback = "true"/);
  for (const file of ["books.js", "manga.js", "book-details.js", "manga-details.js", "homepage.js", "search.js", "admin.js"]) {
    const source = fs.readFileSync(path.join(root, "js", file), "utf8");
    assert.match(source, /cover-image|admin-cover-image/, `${file} should mark catalogue cover images`);
  }
  const css = fs.readFileSync(path.join(root, "css", "style.css"), "utf8") +
    fs.readFileSync(path.join(root, "css", "admin.css"), "utf8");
  assert.match(css, /\.cover-image/);
  assert.match(css, /object-fit:cover/);
});
