const { XMLParser } = require("fast-xml-parser");
const { SourceAdapter } = require("../adapter-interface");
const { normalizeBook } = require("../normalizer");

const HOSTS = ["standardebooks.org"];
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: true
});

function list(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function text(value) {
  if (typeof value === "string" || typeof value === "number") return String(value);
  return value && typeof value["#text"] === "string" ? value["#text"] : "";
}

function parseFeed(xml) {
  let data;
  try {
    data = parser.parse(xml);
  } catch {
    throw new Error("Standard Ebooks returned an invalid OPDS feed.");
  }
  const feed = data.feed;
  if (!feed || typeof feed !== "object") throw new Error("Standard Ebooks response is not an OPDS feed.");
  const entries = list(feed.entry);
  const next = list(feed.link).find((link) => link["@rel"] === "next")?.["@href"] || null;
  return { entries, next };
}

class StandardEbooksAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "standard-ebooks",
      name: "Standard Ebooks",
      type: "book",
      mode: "opds-feed",
      metadataOnly: true,
      attribution: "Standard Ebooks"
    }, options);
  }

  async testConnection() {
    await this.fetchRecords({ limit: 1 });
    return true;
  }

  async fetchRecords({ limit = 20, cursor } = {}) {
    const url = cursor || "https://standardebooks.org/opds/all";
    const xml = await this.request("Standard Ebooks", url, {
      allowedHosts: HOSTS,
      responseType: "text",
      headers: { Accept: "application/atom+xml, application/xml;q=0.9" },
      minIntervalMs: 1000
    });
    const { entries, next } = parseFeed(xml);
    const records = entries.slice(0, Math.min(50, Math.max(1, Number(limit) || 20))).map((entry) => {
      const links = list(entry.link);
      const sourceUrl = links.find((link) =>
        link["@rel"] === "alternate" && (!link["@type"] || String(link["@type"]).includes("html"))
      )?.["@href"] || text(entry.id);
      const coverUrl = links.find((link) =>
        String(link["@rel"] || "").includes("image")
      )?.["@href"] || null;
      const authors = list(entry.author).map((author) => text(author.name)).filter(Boolean);
      const identifier = text(entry.id) || sourceUrl;
      return normalizeBook({
        title: text(entry.title),
        author: authors.join(", "),
        description: text(entry.summary) || text(entry.content),
        cover_url: coverUrl,
        genre: list(entry.category).map((category) => category["@term"] || text(category)).filter(Boolean).join(", "),
        language: text(entry.language) || text(entry["dc:language"]),
        source_identifier: identifier,
        source_url: sourceUrl,
        license: text(entry.rights) || "Standard Ebooks public-domain edition; review the linked work's rights and attribution"
      }, { allowedHosts: HOSTS });
    }).filter(Boolean);
    return { records, nextCursor: next };
  }
}

module.exports = { StandardEbooksAdapter, parseFeed };
