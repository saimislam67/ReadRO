const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const adminScript = fs.readFileSync(path.join(root, "js", "admin.js"), "utf8");
const detailsPage = fs.readFileSync(path.join(root, "admin", "book-details.html"), "utf8");

test("admin book titles link to details and the list has loading, empty, and error states", () => {
  assert.match(adminScript, /\/admin\/book-details\.html\?id=\$\{encodeURIComponent\(book\.id\)\}/);
  assert.match(adminScript, /Loading books\.\.\./);
  assert.match(adminScript, /No books have been added\./);
  assert.match(adminScript, /Could not load books:/);
});

test("book list shows publication state and confirmed per-book publish controls", () => {
  assert.match(adminScript, /Publication status/);
  assert.match(adminScript, /book-publication-status/);
  assert.match(adminScript, /book\.published\?"Unpublish":"Publish"/);
  assert.match(adminScript, /window\.confirm\(`\$\{action\}/);
  assert.match(adminScript, /\/api\/admin\/books\/\$\{encodeURIComponent\(bookId\)\}\/publication/);
  assert.match(adminScript, /await loadBookList\(\)/);
});

test("book details UI includes metadata, stored covers, edit controls, and safe missing-value handling", () => {
  for (const label of [
    "Title", "Author", "Description", "ISBN", "Publisher",
    "Publication year", "Language", "Genre", "Original source",
    "Original source URL", "Publication status"
  ]) {
    assert.ok(detailsPage.includes(`<dt>${label}</dt>`), `missing details field: ${label}`);
  }
  assert.match(detailsPage, /id="bookDetailCover"/);
  assert.match(detailsPage, /id="bookReadingUrlValue"/);
  assert.match(detailsPage, /name="external_reading_url"/);
  assert.match(detailsPage, /id="editBookButton"/);
  assert.match(detailsPage, /id="editBookForm"/);
  assert.match(adminScript, /return "Not available"/);
  assert.match(adminScript, /image\.src=coverUrl/);
  assert.match(adminScript, /link\.textContent=`\$\{readingLink\.action\} at \$\{readingLink\.provider\}`/);
  assert.match(adminScript, /link\.referrerPolicy="no-referrer"/);
  assert.match(adminScript, /return url\.protocol==="https:"\?url\.href:null/);
  assert.match(adminScript, /method:"PATCH"/);
  assert.match(adminScript, /Could not load book details:/);
  assert.match(detailsPage, /id="discoverBookReadingSources"/);
  assert.match(detailsPage, /id="bookReadingSources"/);
  assert.match(adminScript, /Searching supported reading providers/);
  assert.match(adminScript, /Mark outdated/);
  assert.match(adminScript, /Remove source/);
  assert.match(adminScript, /reading-sources\/\$\{encodeURIComponent\(source\.id\)\}/);
});

test("admin forms expose external reading links for books and existing manga records", () => {
  const addBookPage = fs.readFileSync(path.join(root, "admin", "add-book.html"), "utf8");
  const addMangaPage = fs.readFileSync(path.join(root, "admin", "add-manga.html"), "utf8");
  assert.match(addBookPage, /name="external_reading_url"/);
  assert.match(addMangaPage, /name="external_reading_url"/);
  assert.match(adminScript, /manga-reading-form/);
  assert.match(adminScript, /official MANGA Plus title or viewer URL/i);
});
