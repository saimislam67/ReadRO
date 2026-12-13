const { normalizeIsbn, normalizeIdentityText } = require("../database/dedupe");
const { getExternalReadingLink, getReadingProviderId } = require("./reading-links");
const { findHtmlReadingEdition } = require("./book-sources/gutenberg");
const { getGoogleReadingMetadata } = require("./book-sources/google-books");

const OPEN_LIBRARY_HOSTS = ["openlibrary.org"];
const INTERNET_ARCHIVE_HOSTS = ["archive.org"];
const GUTENBERG_HOSTS = ["gutendex.com"];
const WIKISOURCE_HOSTS = ["en.wikisource.org"];
const GOOGLE_BOOKS_HOSTS = ["googleapis.com"];

function normalizedCreator(value) {
  const creators = (Array.isArray(value) ? value : [value])
    .map((creator) => normalizeIdentityText(creator)
      .split(" ").filter(Boolean).sort().join(" "))
    .filter(Boolean);
  return new Set(creators);
}

function candidateIsbns(candidate) {
  const values = [candidate.isbn, candidate.isbns, candidate.industryIdentifiers]
    .flat()
    .map((value) => typeof value === "object" && value ? value.identifier : value)
    .filter(Boolean);
  return values.map(normalizeIsbn).filter(Boolean);
}

function matchBook(book, candidate) {
  const bookIsbn = normalizeIsbn(book.isbn);
  const candidateIsbnValues = candidateIsbns(candidate);
  if (bookIsbn && candidateIsbnValues.length) {
    return candidateIsbnValues.includes(bookIsbn)
      ? { matches: true, exactMatch: true }
      : { matches: false, exactMatch: false };
  }
  const bookTitles = new Set([book.title, book.alternative_title]
    .map(normalizeIdentityText).filter(Boolean));
  const title = normalizeIdentityText(candidate.title);
  const bookCreators = normalizedCreator(book.author);
  const candidateCreators = normalizedCreator(candidate.author ?? candidate.creator);
  return {
    matches: Boolean(title && bookTitles.has(title) &&
      [...bookCreators].some((creator) => candidateCreators.has(creator))),
    exactMatch: false
  };
}

function requestFor(sourceRegistry, slug) {
  const adapter = sourceRegistry[slug] || sourceRegistry["open-library"];
  return adapter && typeof adapter.request === "function" ? adapter.request : null;
}

function providerUrl(value, type = "book", mode) {
  return getExternalReadingLink(value, type, mode);
}

function readingSource(url, accessType, exactMatch) {
  const link = providerUrl(url, "book", accessType === "online" ? "full" : null);
  if (!link || !["online", "borrow", "preview"].includes(accessType)) return null;
  return {
    provider: getReadingProviderId(link.provider),
    url: link.url,
    access_type: accessType,
    verification_status: "verified",
    source_origin: "automatic",
    exact_match: exactMatch,
    match_type: exactMatch ? "isbn" : "title_author"
  };
}

function apiRequest(request, provider, url, allowedHosts, minIntervalMs = 1000) {
  return request(provider, url.toString(), { allowedHosts, minIntervalMs });
}

async function openLibraryReadApi(book, request, sources) {
  const isbn = normalizeIsbn(book.isbn);
  if (!isbn) return;
  const url = new URL("https://openlibrary.org/api/books");
  url.searchParams.set("bibkeys", `ISBN:${isbn}`);
  url.searchParams.set("format", "json");
  url.searchParams.set("jscmd", "data");
  const data = await apiRequest(request, "Open Library", url, OPEN_LIBRARY_HOSTS);
  const edition = data[`ISBN:${isbn}`];
  if (!edition) return;
  const match = matchBook(book, {
    title: edition.title,
    author: (edition.authors || []).map((author) => author.name),
    isbn: edition.identifiers?.isbn_13 || edition.identifiers?.isbn_10 || book.isbn
  });
  if (!match.matches) return;
  for (const ebook of edition.ebooks || []) {
    const identifier = String(ebook.id || "").match(/^[A-Za-z0-9._-]+$/)?.[0];
    if (!identifier) continue;
    const verified = await verifyArchiveItem(identifier, request);
    if (!verified) continue;
    if (verified.access_type === "borrow") {
      const url = `https://openlibrary.org/borrow/ia/${encodeURIComponent(identifier)}`;
      const source = readingSource(url, "borrow", true);
      if (source) sources.push(source);
    }
    if (verified.access_type === "online") {
      const source = readingSource(verified.url, "online", true);
      if (source) sources.push(source);
    }
  }
}

function archiveTextAvailable(metadata) {
  if (metadata["access-restricted-item"] === true ||
      String(metadata["access-restricted-item"]).toLowerCase() === "true") return false;
  return (metadata.files || []).some((file) =>
    /^(?:djvutxt|text pdf|full text|daisy full text)$/i.test(String(file.format || ""))
  );
}

function borrowIsAvailable(data) {
  const availability = data.availability || data;
  const state = String(availability.status || availability.availability || "").toLowerCase();
  return availability.is_borrowable === true &&
    (availability.available_to_borrow === true ||
      availability.is_available === true ||
      state === "available");
}

async function verifyArchiveItem(identifier, request) {
  if (!/^[A-Za-z0-9._-]+$/.test(identifier)) return null;
  const metadataUrl = new URL(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
  const [metadataResponse, availabilityResponse] = await Promise.all([
    apiRequest(request, "Internet Archive", metadataUrl, INTERNET_ARCHIVE_HOSTS),
    apiRequest(
      request,
      "Internet Archive",
      new URL(`https://archive.org/services/loans/availability.php?identifier=${encodeURIComponent(identifier)}`),
      INTERNET_ARCHIVE_HOSTS
    )
  ]);
  const metadata = metadataResponse.metadata || metadataResponse;
  if (String(metadata.mediatype || "").toLowerCase() !== "texts") return null;
  const textMetadata = { ...metadata, files: metadata.files || metadataResponse.files || [] };
  const url = `https://archive.org/details/${encodeURIComponent(identifier)}`;
  if (borrowIsAvailable(availabilityResponse)) {
    return { url, access_type: "borrow" };
  }
  if (archiveTextAvailable(textMetadata)) return { url, access_type: "online" };
  return null;
}

function bookSearchFields() {
  return ["key", "title", "author_name", "isbn", "edition_key", "ia", "ebook_access"].join(",");
}

async function openLibrarySearch(book, request, sources) {
  const search = async (url) => {
    const data = await apiRequest(request, "Open Library", url, OPEN_LIBRARY_HOSTS);
    return data.docs || [];
  };
  let docs = [];
  const isbn = normalizeIsbn(book.isbn);
  if (isbn) {
    const isbnUrl = new URL("https://openlibrary.org/search.json");
    isbnUrl.searchParams.set("isbn", isbn);
    isbnUrl.searchParams.set("fields", bookSearchFields());
    isbnUrl.searchParams.set("limit", "5");
    docs.push(...await search(isbnUrl));
  }
  const hasMatchingIsbnResult = docs.some((doc) =>
    matchBook(book, { title: doc.title, author: doc.author_name, isbn: doc.isbn }).matches
  );
  if (!hasMatchingIsbnResult && book.title && book.author) {
    const titleUrl = new URL("https://openlibrary.org/search.json");
    titleUrl.searchParams.set("title", book.title);
    titleUrl.searchParams.set("author", book.author);
    titleUrl.searchParams.set("fields", bookSearchFields());
    titleUrl.searchParams.set("limit", "5");
    docs.push(...await search(titleUrl));
  }
  for (const doc of docs) {
    const match = matchBook(book, {
      title: doc.title,
      author: doc.author_name,
      isbn: doc.isbn
    });
    if (!match.matches) continue;
    for (const identifier of doc.ia || []) {
      const verified = await verifyArchiveItem(identifier, request);
      if (!verified) continue;
      const source = readingSource(verified.url, verified.access_type, match.exactMatch);
      if (source) sources.push(source);
      if (verified.access_type === "borrow") {
        const borrowUrl = `https://openlibrary.org/borrow/ia/${encodeURIComponent(identifier)}`;
        const borrowSource = readingSource(borrowUrl, "borrow", match.exactMatch);
        if (borrowSource) sources.push(borrowSource);
      }
    }
  }
}

async function discoverOpenLibrary(book, request, _adapter, sources) {
  await openLibraryReadApi(book, request, sources);
  await openLibrarySearch(book, request, sources);
}

function archiveQuery(book) {
  const isbn = normalizeIsbn(book.isbn);
  if (isbn) return `isbn:"${isbn}"`;
  if (!book.title || !book.author) return null;
  return `title:"${book.title}" AND creator:"${book.author}"`;
}

async function discoverInternetArchive(book, request, _adapter, sources) {
  const queries = [archiveQuery(book)].filter(Boolean);
  if (book.isbn && book.title && book.author) {
    queries.push(`title:"${book.title}" AND creator:"${book.author}"`);
  }
  const matchingDocs = [];
  for (const query of queries) {
    const url = new URL("https://archive.org/advancedsearch.php");
    url.searchParams.set("q", `${query} AND mediatype:texts`);
    url.searchParams.set("fl[]", "identifier");
    url.searchParams.append("fl[]", "title");
    url.searchParams.append("fl[]", "creator");
    url.searchParams.append("fl[]", "isbn");
    url.searchParams.append("fl[]", "mediatype");
    url.searchParams.set("rows", "5");
    url.searchParams.set("output", "json");
    const data = await apiRequest(request, "Internet Archive", url, INTERNET_ARCHIVE_HOSTS);
    const docs = (data.response?.docs || []).filter((doc) => matchBook(book, doc).matches);
    matchingDocs.push(...docs);
    if (docs.length) break;
  }
  for (const doc of matchingDocs) {
    const match = matchBook(book, doc);
    if (!match.matches) continue;
    const verified = await verifyArchiveItem(String(doc.identifier || ""), request);
    if (!verified) continue;
    const source = readingSource(verified.url, verified.access_type, match.exactMatch);
    if (source) sources.push(source);
  }
}

async function discoverGoogleBooks(book, request, adapter, sources) {
  if (!adapter?.isConfigured?.() || (!book.isbn && (!book.title || !book.author))) return;
  const items = [];
  const queries = [];
  if (normalizeIsbn(book.isbn)) queries.push(`isbn:${normalizeIsbn(book.isbn)}`);
  if (book.title && book.author) {
    queries.push(`intitle:${JSON.stringify(book.title)} inauthor:${JSON.stringify(book.author)}`);
  }
  for (const query of queries) {
    const url = new URL("https://www.googleapis.com/books/v1/volumes");
    url.searchParams.set("q", query);
    url.searchParams.set("printType", "books");
    url.searchParams.set("maxResults", "5");
    url.searchParams.set("key", process.env.GOOGLE_BOOKS_API_KEY);
    const data = await apiRequest(request, "Google Books", url, GOOGLE_BOOKS_HOSTS);
    items.push(...(data.items || []));
    if (items.some((item) => {
      const info = item.volumeInfo || {};
      return matchBook(book, {
        title: info.title,
        author: info.authors,
        industryIdentifiers: info.industryIdentifiers
      }).matches;
    })) break;
  }
  for (const item of items) {
    const info = item.volumeInfo || {};
    const match = matchBook(book, {
      title: info.title,
      author: info.authors,
      industryIdentifiers: info.industryIdentifiers
    });
    if (!match.matches) continue;
    const reading = getGoogleReadingMetadata(info, item.accessInfo || {});
    if (!reading.url) continue;
    const accessType = reading.mode === "full" ? "online" : "preview";
    const source = readingSource(reading.url, accessType, match.exactMatch);
    if (source) sources.push(source);
  }
}

async function discoverGutenberg(book, request, _adapter, sources) {
  if (!book.title || !book.author) return;
  const queries = [];
  if (normalizeIsbn(book.isbn)) queries.push(`${normalizeIsbn(book.isbn)} ${book.title} ${book.author}`);
  queries.push(`${book.title} ${book.author}`);
  let candidates = [];
  for (const query of [...new Set(queries)]) {
    const url = new URL("https://gutendex.com/books/");
    url.searchParams.set("search", query);
    url.searchParams.set("copyright", "false");
    url.searchParams.set("page_size", "10");
    const data = await apiRequest(request, "Project Gutenberg", url, GUTENBERG_HOSTS);
    candidates = (data.results || []).filter((item) => matchBook(book, {
      title: item.title,
      author: (item.authors || []).map((author) => author.name)
    }).matches);
    if (candidates.length) break;
  }
  for (const item of candidates) {
    if (item.copyright !== false) continue;
    const candidate = {
      title: item.title,
      author: (item.authors || []).map((author) => author.name)
    };
    const match = matchBook(book, candidate);
    if (!match.matches) continue;
    const readingUrl = findHtmlReadingEdition(item.formats);
    const source = readingSource(readingUrl, "online", match.exactMatch);
    if (source) sources.push(source);
  }
}

function wikisourceParameters(values) {
  const params = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    ...values
  });
  return params;
}

async function discoverWikisource(book, request, _adapter, sources) {
  if (!book.title || !book.author) return;
  const searchUrl = new URL("https://en.wikisource.org/w/api.php");
  searchUrl.search = wikisourceParameters({
    list: "search",
    srnamespace: "0",
    srlimit: "5",
    srsearch: `${book.title} ${book.author}`
  }).toString();
  const results = await apiRequest(request, "Wikisource", searchUrl, WIKISOURCE_HOSTS);
  for (const result of results.query?.search || []) {
    const detailUrl = new URL("https://en.wikisource.org/w/api.php");
    detailUrl.search = wikisourceParameters({
      action: "query",
      prop: "info|extracts",
      inprop: "url",
      exintro: "1",
      explaintext: "1",
      pageids: String(result.pageid)
    }).toString();
    const data = await apiRequest(request, "Wikisource", detailUrl, WIKISOURCE_HOSTS);
    const page = data.query?.pages?.[0];
    const extractedText = ` ${normalizeIdentityText(page?.extract)} `;
    const authorName = ` ${normalizeIdentityText(book.author)} `;
    if (!page || !extractedText.includes(authorName)) continue;
    const match = matchBook(book, { title: page.title, author: book.author });
    if (!match.matches) continue;
    const url = [page.canonicalurl, page.fullurl]
      .map((value) => providerUrl(value)?.url).find(Boolean);
    const source = readingSource(url, "online", match.exactMatch);
    if (source) sources.push(source);
  }
}

const DISCOVERY_PROVIDERS = [
  ["Open Library", "open-library", discoverOpenLibrary, "open-library"],
  ["Internet Archive", "internet-archive", discoverInternetArchive, "open-library"],
  ["Google Books", "google-books", discoverGoogleBooks, "google-books"],
  ["Project Gutenberg", "gutenberg", discoverGutenberg, "gutenberg"],
  ["Wikisource", "wikisource", discoverWikisource, "wikisource"]
];

async function discoverBookReadingSources(book, {
  sourceRegistry = require("./source-registry"),
  existingSources = [],
  skipProviders = []
} = {}) {
  const sources = [];
  const failures = [];
  const checks = [];
  const skip = new Set(skipProviders);
  for (const [provider, providerKey, discover, adapterSlug] of DISCOVERY_PROVIDERS) {
    if (skip.has(providerKey)) continue;
    const adapter = sourceRegistry[adapterSlug];
    if (providerKey === "google-books" &&
        typeof adapter?.isConfigured === "function" && !adapter.isConfigured()) continue;
    const request = requestFor(sourceRegistry, adapterSlug);
    if (!request) continue;
    const found = [];
    try {
      await discover(book, request, adapter, found);
      checks.push({ provider: providerKey, status: "completed", error_message: null });
    } catch (error) {
      const message = error.message || "Provider search failed";
      failures.push({ provider, message });
      checks.push({ provider: providerKey, status: "failed", error_message: message });
    } finally {
      sources.push(...found);
    }
  }
  const existing = new Set(existingSources
    .filter((source) => source.verification_status === "verified")
    .map((source) => source.url));
  const unique = new Map();
  for (const source of sources) {
    const key = `${source.provider}\n${source.url}`;
    if (!existing.has(source.url) && !unique.has(key)) unique.set(key, source);
  }
  return { sources: [...unique.values()], failures, checks };
}

module.exports = {
  matchBook,
  verifyArchiveItem,
  discoverBookReadingSources,
  DISCOVERY_PROVIDERS
};
