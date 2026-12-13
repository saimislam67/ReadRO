const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalizeIsbn,
  findDuplicateRecord,
  mergeMissingMetadata
} = require("../server/database/dedupe");

test("ISBN-10 and ISBN-13 normalize to one canonical identity and invalid checksums are ignored", () => {
  assert.equal(normalizeIsbn("0-306-40615-2"), "9780306406157");
  assert.equal(normalizeIsbn("978-0-306-40615-7"), "9780306406157");
  assert.equal(normalizeIsbn("9780306406158"), null);
  assert.equal(normalizeIsbn("0306406153"), null);
});

test("book duplicate detection matches normalized title and creator but rejects title-only matches", () => {
  const existing = [{
    id: "book-1",
    title: "Café: The Book!",
    author: "Jane Doe"
  }];
  assert.equal(findDuplicateRecord("books", {
    title: "Cafe - the book",
    author: "Doe, Jane"
  }, "other-source", existing), existing[0]);
  assert.equal(findDuplicateRecord("books", {
    title: "Cafe - the book",
    author: "Different Author"
  }, "other-source", existing), null);
});

test("manga duplicate detection matches an incoming artist against an existing author", () => {
  const existing = [{
    id: "manga-1",
    title: "Fullmetal Alchemist",
    author: "Hiromu Arakawa"
  }];
  assert.equal(findDuplicateRecord("manga", {
    title: "Fullmetal Alchemist",
    artist: "Arakawa, Hiromu"
  }, "other-source", existing), existing[0]);
});

test("provider identifier matching accepts both database and normalized property names", () => {
  const existing = [{
    id: "book-1",
    source_id: "source-1",
    source_identifier: "provider-book-1"
  }];
  assert.equal(findDuplicateRecord("books", {
    sourceIdentifier: "provider-book-1"
  }, "source-1", existing), existing[0]);
});

test("metadata merge fills only empty catalogue fields", () => {
  const existing = {
    title: "Stored title",
    author: "Stored author",
    description: "",
    cover_url: "https://covers.openlibrary.org/b/id/1-L.jpg",
    publication_year: null,
    published: true,
    source_id: "original-source",
    source_identifier: "original-id",
    source_url: "https://openlibrary.org/works/OL1W"
  };
  const incoming = {
    title: "New title",
    author: "New author",
    description: "New description",
    cover_url: "https://books.google.com/cover.jpg",
    publication_year: 1998,
    published: false,
    source_id: "new-source",
    source_identifier: "new-id",
    source_url: "https://books.google.com/books?id=new-id"
  };

  assert.deepEqual(mergeMissingMetadata("books", existing, incoming), {
    description: "New description",
    publication_year: 1998
  });
});

test("duplicate metadata merges preserve a valid manual reading link and replace an unsafe stored link", () => {
  const manualUrl = "https://books.google.com/books?id=manual-preview";
  const detectedUrl = "https://books.google.com/books?id=provider-preview";
  const incoming = {
    title: "Same book",
    author: "Writer",
    external_reading_url: detectedUrl,
    external_reading_mode: "full"
  };
  const validManual = {
    title: "Same book",
    author: "Writer",
    external_reading_url: manualUrl,
    external_reading_mode: null
  };
  const unsafeStored = {
    title: "Same book",
    author: "Writer",
    external_reading_url: "https://example.test/reader",
    external_reading_mode: null
  };

  assert.deepEqual(mergeMissingMetadata("books", validManual, incoming), {});
  assert.deepEqual(mergeMissingMetadata("books", unsafeStored, incoming), {
    external_reading_url: detectedUrl,
    external_reading_mode: "full"
  });
});
