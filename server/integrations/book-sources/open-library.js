const { SourceAdapter } = require("../adapter-interface");
const { normalizeBook, isAdultOrInappropriate } = require("../normalizer");

const HOSTS = ["openlibrary.org"];
const MAX_LIMIT = 100;

class OpenLibraryAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "open-library",
      name: "Open Library",
      type: "book",
      mode: "catalogue-api",
      metadataOnly: true,
      attribution: "Open Library"
    }, options);
  }

  async testConnection() {
    await this.fetchRecords({ limit: 1 });
    return true;
  }

  async fetchRecords({ limit = 20, cursor = "0" } = {}) {
    const pageSize = Math.min(MAX_LIMIT, Math.max(1, Number(limit) || 20));
    const offset = Math.max(0, Number.parseInt(cursor, 10) || 0);
    const url = new URL("https://openlibrary.org/search.json");
    url.searchParams.set("q", "subject:fiction");
    url.searchParams.set("fields", "key,title,author_name,first_publish_year,cover_i,cover_edition_key,subject,language,isbn,description");
    url.searchParams.set("limit", String(pageSize));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("sort", "new");
    const data = await this.request("Open Library", url.toString(), {
      allowedHosts: HOSTS,
      minIntervalMs: 1000
    });
    const records = (data.docs || []).filter((doc) => !isAdultOrInappropriate({
      title: doc.title,
      subjects: doc.subject
    })).map((doc) => {
      const key = typeof doc.key === "string" && /^\/(?:works|books)\/[A-Za-z0-9]+$/i.test(doc.key)
        ? doc.key
        : null;
      if (!key) return null;
      const coverId = Number(doc.cover_i);
      const coverEditionKey = typeof doc.cover_edition_key === "string" &&
        /^[A-Za-z0-9]+$/.test(doc.cover_edition_key)
        ? doc.cover_edition_key
        : null;
      const coverUrl = Number.isSafeInteger(coverId) && coverId > 0
        ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg`
        : coverEditionKey
          ? `https://covers.openlibrary.org/b/olid/${coverEditionKey}-L.jpg`
          : null;
      return normalizeBook({
        title: doc.title,
        author: (doc.author_name || []).join(", "),
        description: doc.description,
        cover_url: coverUrl,
        genre: (doc.subject || []).slice(0, 3).join(", "),
        language: (doc.language || []).join(", "),
        publication_year: doc.first_publish_year,
        isbn: (doc.isbn || []).find((value) => /^\d{9}[\dXx]$|^\d{13}$/.test(value)),
        source_identifier: key,
        source_url: `https://openlibrary.org${key}`,
        license: "Open Library catalogue metadata; check the item's terms for images and full text"
      }, { allowedHosts: ["openlibrary.org", "covers.openlibrary.org"] });
    }).filter(Boolean);
    const nextOffset = offset + pageSize;
    return {
      records,
      nextCursor: data.numFound > nextOffset ? String(nextOffset) : null
    };
  }
}

module.exports = { OpenLibraryAdapter };
