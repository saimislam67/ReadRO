const { SourceAdapter } = require("../adapter-interface");
const { normalizeBook, isAdultOrInappropriate } = require("../normalizer");
const { getExternalReadingLink } = require("../reading-links");

const HOSTS = ["en.wikisource.org"];

class WikisourceAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "wikisource",
      name: "Wikisource",
      type: "book",
      mode: "mediawiki-api",
      metadataOnly: true,
      attribution: "Wikisource"
    }, options);
  }

  async testConnection() {
    await this.fetchRecords({ limit: 1 });
    return true;
  }

  async fetchRecords({ limit = 20, cursor } = {}) {
    const pageSize = Math.min(50, Math.max(1, Number(limit) || 20));
    const url = new URL("https://en.wikisource.org/w/api.php");
    const params = {
      action: "query",
      generator: "categorymembers",
      gcmtitle: "Category:Featured_texts",
      gcmnamespace: "0",
      gcmlimit: String(pageSize),
      prop: "extracts|info",
      exintro: "1",
      explaintext: "1",
      inprop: "url",
      format: "json",
      formatversion: "2"
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (cursor) url.searchParams.set("gcmcontinue", cursor);
    const data = await this.request("Wikisource", url.toString(), {
      allowedHosts: HOSTS,
      minIntervalMs: 1000
    });
    const pages = Array.isArray(data.query?.pages) ? data.query.pages : [];
    const records = pages.filter((page) => !isAdultOrInappropriate({
      title: page.title,
      description: page.extract,
      categories: page.categories
    })).map((page) => {
      const slug = String(page.title || "").replace(/ /g, "_");
      const constructedUrl = `https://en.wikisource.org/wiki/${encodeURIComponent(slug)}`;
      const readingUrl = [page.canonicalurl, page.fullurl]
        .map((url) => getExternalReadingLink(url, "book")?.url)
        .find(Boolean) || null;
      const sourceUrl = readingUrl || constructedUrl;
      return normalizeBook({
        title: page.title,
        description: page.extract,
        source_identifier: String(page.pageid),
        source_url: sourceUrl,
        external_reading_url: readingUrl,
        license: "Wikisource work; verify the individual page's licence and attribution before re-use"
      }, { allowedHosts: HOSTS });
    }).filter(Boolean);
    return { records, nextCursor: data.continue?.gcmcontinue || null };
  }
}

module.exports = { WikisourceAdapter };
