const { isAllowedHttpsUrl } = require("./http");
const { getExternalReadingLink, normalizeExternalReadingUrl } = require("./reading-links");

const BOOK_URL_HOSTS = [
  "openlibrary.org",
  "covers.openlibrary.org",
  "books.google.com",
  "google.com",
  "googleusercontent.com",
  "gutenberg.org",
  "standardebooks.org",
  "wikisource.org",
  "doabooks.org",
  "directory.doabooks.org"
];
const MANGA_URL_HOSTS = [
  "anilist.co",
  "kitsu.io",
  "media.kitsu.app",
  "mangaplus.shueisha.co.jp"
];
const ADULT_TERMS = /\b(?:erotica|erotic fiction|pornograph(?:y|ic)|hentai|sexually explicit|explicit sexual content|nsfw|adult[- ]only)\b/i;
const ADULT_RATINGS = /^(?:R18\+?|NC-17|X|ADULT|MATURE|MA)$/i;

function cleanText(value, maxLength = 5000) {
  if (Array.isArray(value)) value = value.join(", ");
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, maxLength) : "";
}

function isAdultOrInappropriate(record = {}) {
  if (record.isAdult === true || record.is_adult === true || record.explicit === true) return true;
  const rating = cleanText(record.ageRating || record.age_rating || record.maturityRating || record.contentRating, 100);
  if (ADULT_RATINGS.test(rating)) return true;
  const text = [
    record.title,
    record.alternative_title,
    record.description,
    record.genre,
    record.genres,
    record.subjects,
    record.categories,
    record.ageRatingGuide
  ].map((item) => cleanText(item, 1000)).join(" ");
  return ADULT_TERMS.test(text);
}

function normalizeCoverUrl(value, allowedHosts = [...BOOK_URL_HOSTS, ...MANGA_URL_HOSTS]) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol === "http:") url.protocol = "https:";
    return isAllowedHttpsUrl(url.toString(), allowedHosts) ? url.toString() : null;
  } catch {
    return null;
  }
}

function normalizeBook(item, { allowedHosts = BOOK_URL_HOSTS } = {}) {
  if (!item || isAdultOrInappropriate(item)) return null;
  const title = cleanText(item.title, 500);
  const sourceIdentifier = cleanText(item.source_identifier ?? item.id, 200);
  const sourceUrl = item.source_url;
  if (!title || !sourceIdentifier || !isAllowedHttpsUrl(sourceUrl, allowedHosts)) return null;
  const readingLink = getExternalReadingLink(item.external_reading_url, "book", item.external_reading_mode);
  return {
    title,
    author: cleanText(item.author, 500) || null,
    description: cleanText(item.description, 5000) || null,
    cover_url: normalizeCoverUrl(item.cover_url, allowedHosts),
    genre: cleanText(item.genre, 250) || null,
    language: cleanText(item.language, 100) || null,
    publication_year: item.publication_year != null && item.publication_year !== "" &&
      Number.isInteger(Number(item.publication_year)) &&
      Number(item.publication_year) >= 1000 &&
      Number(item.publication_year) <= new Date().getFullYear() + 2
      ? Number(item.publication_year)
      : null,
    publisher: cleanText(item.publisher, 250) || null,
    isbn: cleanText(item.isbn, 32).replace(/[^0-9Xx]/g, "") || null,
    source_identifier: sourceIdentifier,
    source_url: sourceUrl,
    external_reading_url: readingLink?.url || null,
    external_reading_mode: readingLink?.provider === "Google Books" &&
      item.external_reading_mode === "full" ? "full" : null,
    license: cleanText(item.license, 1000) || "Catalogue metadata; verify provider terms",
    internal_reading_allowed: false,
    reading_asset_url: null,
    published: false
  };
}

function normalizeManga(item, { allowedHosts = MANGA_URL_HOSTS } = {}) {
  if (!item || isAdultOrInappropriate(item)) return null;
  const title = cleanText(item.title, 500);
  const sourceIdentifier = cleanText(item.source_identifier ?? item.id, 200);
  if (!title || !sourceIdentifier || !isAllowedHttpsUrl(item.source_url, allowedHosts)) return null;
  const externalReadingUrl = item.external_reading_url;
  return {
    title,
    alternative_title: cleanText(item.alternative_title, 500) || null,
    author: cleanText(item.author, 500) || null,
    artist: cleanText(item.artist, 500) || null,
    description: cleanText(item.description, 5000) || null,
    cover_url: normalizeCoverUrl(item.cover_url, allowedHosts),
    genre: cleanText(item.genre, 500) || null,
    type: cleanText(item.type, 100) || null,
    status: cleanText(item.status, 100) || null,
    latest_chapter: cleanText(item.latest_chapter, 100) || null,
    source_identifier: sourceIdentifier,
    source_url: item.source_url,
    external_reading_url: normalizeExternalReadingUrl(externalReadingUrl, "manga"),
    license: cleanText(item.license, 1000) || "Catalogue metadata; verify provider terms",
    internal_reading_allowed: false,
    published: false
  };
}

function validateImportedRecord(record, type) {
  if (!record || typeof record !== "object") return null;
  const normalized = type === "manga" ? normalizeManga(record) : normalizeBook(record);
  if (!normalized) return null;
  return {
    ...record,
    ...normalized,
    internal_reading_allowed: false,
    reading_asset_url: null,
    published: false
  };
}

module.exports = {
  BOOK_URL_HOSTS,
  MANGA_URL_HOSTS,
  cleanText,
  isAdultOrInappropriate,
  normalizeCoverUrl,
  normalizeBook,
  normalizeManga,
  validateImportedRecord
};
