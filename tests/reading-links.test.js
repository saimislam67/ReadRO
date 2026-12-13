const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { getExternalReadingLink } = require("../server/integrations/reading-links");
const { normalizeBook, normalizeManga } = require("../server/integrations/normalizer");

test("trusted book links resolve to the correct provider and preview action", () => {
  assert.deepEqual(
    getExternalReadingLink("https://books.google.com/books?id=sample", "book"),
    {
      url: "https://books.google.com/books?id=sample",
      provider: "Google Books",
      action: "Read Preview"
    }
  );
  assert.equal(
    getExternalReadingLink("https://www.gutenberg.org/ebooks/8.html.images", "book").provider,
    "Project Gutenberg"
  );
  assert.equal(
    getExternalReadingLink("https://www.gutenberg.org/files/8/8-h/8-h.htm", "book").action,
    "Read Online"
  );
  assert.equal(
    getExternalReadingLink("https://en.wikisource.org/wiki/Canonical_text", "book").action,
    "Read Online"
  );
  assert.equal(
    getExternalReadingLink("https://standardebooks.org/ebooks/author/title/text/single-page", "book").provider,
    "Standard Ebooks"
  );
  assert.equal(
    getExternalReadingLink("https://archive.org/details/verified-item", "book").provider,
    "Internet Archive"
  );
  assert.equal(
    getExternalReadingLink("https://openlibrary.org/borrow/ia/verified-item", "book").action,
    "Borrow"
  );
  assert.equal(getExternalReadingLink("https://standardebooks.org/ebooks/author/title", "book"), null);
  assert.equal(
    getExternalReadingLink("https://books.google.com/books?id=full", "book", "full").action,
    "Read Online"
  );
});

test("official MANGA Plus links are supported and missing links resolve to unavailable", () => {
  assert.equal(
    getExternalReadingLink("https://mangaplus.shueisha.co.jp/viewer/123", "manga").provider,
    "MANGA Plus by SHUEISHA"
  );
  assert.equal(getExternalReadingLink(null, "book"), null);
  assert.equal(getExternalReadingLink("", "manga"), null);
});

test("unsafe URLs and trusted-host paths that are not reading endpoints are rejected", () => {
  for (const url of [
    "javascript:alert(1)",
    "http://books.google.com/books?id=sample",
    "https://books.google.com.evil.test/books?id=sample",
    "https://books.google.com/url?q=https://evil.test/",
    "https://books.google.com/books?id=sample&output=download",
    "https://www.gutenberg.org/files/8/8-0.txt",
    "https://www.gutenberg.org/ebooks/8.html.zip",
    "https://www.gutenberg.org/cache/epub/8/pg8.txt",
    "https://www.gutenberg.org/ebooks/8.html.images?download=1",
    "https://en.wikisource.org/wiki/Special%3ARedirect%2Ffile%2Fexample.pdf",
    "https://en.wikisource.org/wiki/File%3Aexample.pdf",
    "https://mangaplus.shueisha.co.jp/redirect/123",
    "https://openlibrary.org/books/OL123M/ordinary-catalogue",
    "https://archive.org/download/verified-item/file.pdf",
    "https://user:pass@books.google.com/books?id=sample"
  ]) {
    assert.equal(getExternalReadingLink(url, url.includes("mangaplus") ? "manga" : "book"), null, url);
  }
});

test("book and manga normalizers discard unsafe or unsupported reading links", () => {
  const book = normalizeBook({
    title: "Test book",
    source_identifier: "book-1",
    source_url: "https://openlibrary.org/works/OL1W",
    external_reading_url: "https://books.google.com/books?id=full",
    external_reading_mode: "full"
  });
  const manga = normalizeManga({
    title: "Test manga",
    source_identifier: "manga-1",
    source_url: "https://anilist.co/manga/1",
    external_reading_url: "https://kitsu.io/manga/1"
  });
  assert.equal(book.external_reading_url, "https://books.google.com/books?id=full");
  assert.equal(book.external_reading_mode, "full");
  assert.equal(manga.external_reading_url, null);
});

test("browser helper applies the same trusted-provider policy before rendering links", () => {
  const root = path.join(__dirname, "..");
  const script = fs.readFileSync(path.join(root, "js", "main.js"), "utf8");
  const window = {};
  vm.runInNewContext(script, {
    window,
    document: { addEventListener() {} },
    URL
  });

  assert.deepEqual(
    JSON.parse(JSON.stringify(window.ReadRo.readingLink("https://books.google.com/books?id=sample", "book"))),
    {
      url: "https://books.google.com/books?id=sample",
      provider: "Google Books",
      action: "Read Preview"
    }
  );
  assert.equal(window.ReadRo.readingLink("https://evil.test/reader", "book"), null);
  assert.equal(window.ReadRo.readingLink("https://archive.org/details/verified-item", "book").provider, "Internet Archive");
  assert.equal(window.ReadRo.readingLink("https://openlibrary.org/books/OL123M/ordinary-catalogue", "book"), null);
  assert.equal(window.ReadRo.readingLink("https://www.gutenberg.org/files/8/8-0.txt", "book"), null);
  assert.equal(window.ReadRo.readingLink("https://www.gutenberg.org/ebooks/8.html.images?download=1", "book"), null);
  assert.equal(window.ReadRo.readingLink("https://books.google.com/books?id=sample&output=download", "book"), null);
  assert.equal(
    window.ReadRo.readingLink("https://en.wikisource.org/wiki/Special%3ARedirect%2Ffile%2Fexample.pdf", "book"),
    null
  );
  assert.equal(window.ReadRo.readingLink(null, "manga"), null);
  assert.equal(
    window.ReadRo.readingLink("https://books.google.com/books?id=full", "book", "full").action,
    "Read Online"
  );
});

test("public detail pages include safe external-link handling and a missing-link message", () => {
  const root = path.join(__dirname, "..");
  const bookDetails = fs.readFileSync(path.join(root, "js", "book-details.js"), "utf8");
  const mangaDetails = fs.readFileSync(path.join(root, "js", "manga-details.js"), "utf8");
  const bookReader = fs.readFileSync(path.join(root, "js", "book-reader.js"), "utf8");

  for (const source of [bookDetails, mangaDetails]) {
    assert.match(source, /ReadRo\.readingLink/);
    assert.match(source, /Reading link unavailable\./);
    assert.match(source, /target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"/);
    assert.match(source, /reading-attribution/);
  }
  assert.match(bookDetails, /item\.reading_sources/);
  assert.match(bookDetails, /source\.verification_status\s*===\s*"verified"/);
  assert.match(bookDetails, /Choose a verified reading source below/);
  assert.match(bookReader, /ReadRo\.externalUrl\(item\.source_url\)/);
  assert.match(bookReader, /target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer"/);
});
