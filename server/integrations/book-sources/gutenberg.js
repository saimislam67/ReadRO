const { SourceAdapter } = require("../adapter-interface");
const { normalizeBook, isAdultOrInappropriate } = require("../normalizer");
const { getExternalReadingLink } = require("../reading-links");

const HOSTS = ["gutendex.com"];
const MAX_PAGE_SIZE = 32;

function findHtmlReadingEdition(formats = {}) {
  const candidates = Object.entries(formats)
    .filter(([format, value]) => /^text\/html(?:\s*;|$)/i.test(format) && typeof value === "string")
    .sort(([left], [right]) => Number(right.toLowerCase() === "text/html") -
      Number(left.toLowerCase() === "text/html"));
  return candidates.find(([, url]) =>
    getExternalReadingLink(url, "book")?.provider === "Project Gutenberg"
  )?.[1] || null;
}

class GutenbergAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "gutenberg",
      name: "Project Gutenberg",
      type: "book",
      mode: "documented-catalogue-api",
      metadataOnly: true,
      attribution: "Project Gutenberg / Gutendex"
    }, options);
  }

  async testConnection() {
    await this.fetchRecords({ limit: 1 });
    return true;
  }

  async fetchRecords({ limit = 20, cursor = "1" } = {}) {
    const page = Math.max(1, Number.parseInt(cursor, 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Number(limit) || 20));
    const url = new URL("https://gutendex.com/books/");
    url.searchParams.set("copyright", "false");
    url.searchParams.set("page", String(page));
    const data = await this.request("Project Gutenberg catalogue", url.toString(), {
      allowedHosts: HOSTS,
      minIntervalMs: 1100
    });
    const records = (data.results || []).filter((book) =>
      book.copyright === false && !isAdultOrInappropriate({
        title: book.title,
        subjects: book.subjects,
        bookshelves: book.bookshelves
      })
    ).slice(0, pageSize).map((book) => normalizeBook({
      title: book.title,
      author: (book.authors || []).map((author) => author.name).join(", "),
      description: (book.summaries || []).join(" "),
      cover_url: book.formats?.["image/jpeg"] || book.formats?.["image/png"] || null,
      genre: (book.bookshelves || []).slice(0, 3).join(", "),
      language: (book.languages || []).join(", "),
      source_identifier: String(book.id),
      source_url: `https://www.gutenberg.org/ebooks/${encodeURIComponent(book.id)}`,
      external_reading_url: findHtmlReadingEdition(book.formats),
      license: "Project Gutenberg identifies this work as public domain in the United States; confirm regional rights at the source",
      copyright: book.copyright
    }, { allowedHosts: ["gutenberg.org"] })).filter(Boolean);

    return {
      records,
      nextCursor: data.next ? String(page + 1) : null
    };
  }
}

module.exports = { GutenbergAdapter, findHtmlReadingEdition };
