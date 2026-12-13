const { SourceAdapter } = require("../adapter-interface");
const { normalizeBook } = require("../normalizer");
const { getExternalReadingLink } = require("../reading-links");
const { isPlaceholder } = require("../../config/env");

const HOSTS = ["googleapis.com"];
const MAX_LIMIT = 40;

function getGoogleReadingMetadata(info = {}, accessInfo = {}) {
  const viewability = String(accessInfo.viewability || "").toUpperCase();
  const accessStatus = String(accessInfo.accessViewStatus || "").toUpperCase();
  const fullViewAvailable = viewability === "ALL_PAGES" ||
    ["FULL_PUBLIC_DOMAIN", "FULL_PURCHASED"].includes(accessStatus);
  const unavailable = viewability === "NO_PAGES" ||
    ["NONE", "FULL_UNAVAILABLE"].includes(accessStatus);

  if (unavailable) return { url: null, mode: null };
  if (fullViewAvailable && accessInfo.webReaderLink &&
      getExternalReadingLink(accessInfo.webReaderLink, "book", "full")?.provider === "Google Books") {
    return { url: accessInfo.webReaderLink, mode: "full" };
  }
  const previewLink = getExternalReadingLink(info.previewLink, "book");
  return {
    url: previewLink?.provider === "Google Books" ? previewLink.url : null,
    mode: null
  };
}

class GoogleBooksAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "google-books",
      name: "Google Books",
      type: "book",
      mode: "catalogue-api",
      metadataOnly: true,
      requiredEnv: "GOOGLE_BOOKS_API_KEY",
      attribution: "Google Books"
    }, options);
  }

  isConfigured() {
    return !isPlaceholder(process.env.GOOGLE_BOOKS_API_KEY);
  }

  async testConnection() {
    if (!this.isConfigured()) throw new Error("GOOGLE_BOOKS_API_KEY is required for public Google Books API requests.");
    await this.fetchRecords({ limit: 1 });
    return true;
  }

  async fetchRecords({ limit = 20, cursor = "0" } = {}) {
    if (!this.isConfigured()) throw new Error("GOOGLE_BOOKS_API_KEY is required for public Google Books API requests.");
    const pageSize = Math.min(MAX_LIMIT, Math.max(1, Number(limit) || 20));
    const startIndex = Math.max(0, Number.parseInt(cursor, 10) || 0);
    const url = new URL("https://www.googleapis.com/books/v1/volumes");
    url.searchParams.set("q", "subject:fiction");
    url.searchParams.set("printType", "books");
    url.searchParams.set("maxResults", String(pageSize));
    url.searchParams.set("startIndex", String(startIndex));
    url.searchParams.set("key", process.env.GOOGLE_BOOKS_API_KEY);
    const data = await this.request("Google Books", url.toString(), {
      allowedHosts: HOSTS,
      minIntervalMs: 1000
    });

    const records = (data.items || []).map((item) => {
      const info = item.volumeInfo || {};
      const reading = getGoogleReadingMetadata(info, item.accessInfo || {});
      return normalizeBook({
        title: info.title,
        author: (info.authors || []).join(", "),
        description: info.description,
        cover_url: info.imageLinks?.extraLarge ||
          info.imageLinks?.large ||
          info.imageLinks?.medium ||
          info.imageLinks?.thumbnail ||
          info.imageLinks?.smallThumbnail ||
          null,
        genre: (info.categories || []).slice(0, 3).join(", "),
        language: info.language,
        publication_year: info.publishedDate ? Number(String(info.publishedDate).slice(0, 4)) : null,
        publisher: info.publisher,
        isbn: (info.industryIdentifiers || []).find((identifier) => ["ISBN_10", "ISBN_13"].includes(identifier.type))?.identifier,
        source_identifier: item.id,
        source_url: info.infoLink || `https://books.google.com/books?id=${encodeURIComponent(item.id || "")}`,
        external_reading_url: reading.url,
        external_reading_mode: reading.mode,
        license: "Google Books catalogue metadata; full-text and cover use remain subject to Google Books terms",
        maturityRating: info.maturityRating
      }, { allowedHosts: ["google.com", "googleapis.com", "googleusercontent.com"] });
    }).filter(Boolean);
    const total = Number(data.totalItems || 0);
    const nextOffset = startIndex + pageSize;
    return { records, nextCursor: total > nextOffset ? String(nextOffset) : null };
  }
}

module.exports = { GoogleBooksAdapter, getGoogleReadingMetadata };
