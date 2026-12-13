const { getExternalReadingLink } = require("../integrations/reading-links");

function cleanIsbn(value) {
  return String(value || "").replace(/[^0-9X]/gi, "").toUpperCase();
}

function isbn13CheckDigit(firstTwelve) {
  const sum = [...firstTwelve].reduce((total, digit, index) =>
    total + Number(digit) * (index % 2 === 0 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
}

function validIsbn10(value) {
  if (!/^\d{9}[\dX]$/.test(value)) return false;
  const sum = [...value].reduce((total, digit, index) =>
    total + (digit === "X" ? 10 : Number(digit)) * (10 - index), 0);
  return sum % 11 === 0;
}

function validIsbn13(value) {
  return /^\d{13}$/.test(value) && isbn13CheckDigit(value.slice(0, 12)) === value[12];
}

function normalizeIsbn(value) {
  const isbn = cleanIsbn(value);
  if (validIsbn13(isbn)) return isbn;
  if (!validIsbn10(isbn)) return null;
  const firstTwelve = `978${isbn.slice(0, 9)}`;
  return `${firstTwelve}${isbn13CheckDigit(firstTwelve)}`;
}

function isbnLookupValues(value) {
  const compact = cleanIsbn(value);
  const canonical = normalizeIsbn(compact);
  if (!canonical) return [];
  const values = new Set([compact, canonical]);
  if (canonical.startsWith("978")) {
    const firstNine = canonical.slice(3, 12);
    const sum = [...firstNine].reduce((total, digit, index) =>
      total + Number(digit) * (10 - index), 0);
    const check = (11 - (sum % 11)) % 11;
    values.add(`${firstNine}${check === 10 ? "X" : check}`);
  }
  return [...values];
}

function normalizeIdentityText(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function titleKeys(record) {
  return new Set([record.title, record.alternative_title]
    .map(normalizeIdentityText)
    .filter(Boolean));
}

function creatorKeys(record, table) {
  const fields = table === "manga" ? [record.author, record.artist] : [record.author];
  return new Set(fields.map((value) => normalizeIdentityText(value)
    .split(" ")
    .filter(Boolean)
    .sort()
    .join(" "))
  .filter(Boolean));
}

function hasIntersection(left, right) {
  for (const value of left) if (right.has(value)) return true;
  return false;
}

function findDuplicateRecord(table, incoming, sourceId, records = []) {
  const sourceIdentifier = incoming.source_identifier ?? incoming.sourceIdentifier;
  if (sourceId && sourceIdentifier) {
    const providerMatch = records.find((item) =>
      item.source_id === sourceId &&
      String(item.source_identifier) === String(sourceIdentifier)
    );
    if (providerMatch) return providerMatch;
  }

  if (table === "books") {
    const isbn = normalizeIsbn(incoming.isbn);
    if (isbn) {
      const isbnMatch = records.find((item) => normalizeIsbn(item.isbn) === isbn);
      if (isbnMatch) return isbnMatch;
    }
  }

  const titles = titleKeys(incoming);
  const creators = creatorKeys(incoming, table);
  if (!titles.size || !creators.size) return null;
  return records.find((item) =>
    hasIntersection(titles, titleKeys(item)) &&
    hasIntersection(creators, creatorKeys(item, table))
  ) || null;
}

const BOOK_METADATA_FIELDS = [
  "title", "author", "description", "cover_url", "genre", "language",
  "publication_year", "publisher", "isbn"
];
const MANGA_METADATA_FIELDS = [
  "title", "alternative_title", "author", "artist", "description", "cover_url",
  "genre", "type", "status", "latest_chapter"
];
const IDENTITY_COLUMNS = {
  books: [
    "id", "source_id", "source_identifier", "isbn", "title", "author",
    "description", "cover_url", "genre", "language", "publication_year", "publisher",
    "external_reading_url", "external_reading_mode"
  ],
  manga: [
    "id", "source_id", "source_identifier", "title", "alternative_title", "author",
    "artist", "description", "cover_url", "genre", "type", "status", "latest_chapter",
    "external_reading_url"
  ]
};

function isMissing(value) {
  return value == null || (typeof value === "string" && !value.trim());
}

function mergeMissingMetadata(table, existing, incoming) {
  const fields = table === "manga" ? MANGA_METADATA_FIELDS : BOOK_METADATA_FIELDS;
  const patch = {};
  for (const field of fields) {
    if (isMissing(existing[field]) && !isMissing(incoming[field])) {
      patch[field] = incoming[field];
    }
  }
  const contentType = table === "books" ? "book" : "manga";
  const incomingLink = getExternalReadingLink(incoming.external_reading_url, contentType);
  const existingLink = getExternalReadingLink(existing.external_reading_url, contentType);
  if (incomingLink && !existingLink) {
    patch.external_reading_url = incomingLink.url;
    if (table === "books") {
      patch.external_reading_mode = incomingLink.provider === "Google Books" &&
        incoming.external_reading_mode === "full" ? "full" : null;
    }
  }
  return patch;
}

module.exports = {
  normalizeIsbn,
  isbnLookupValues,
  normalizeIdentityText,
  findDuplicateRecord,
  mergeMissingMetadata,
  IDENTITY_COLUMNS
};
