const { SourceAdapter } = require("../adapter-interface");
const { normalizeManga } = require("../normalizer");

const HOSTS = ["mangaplus.shueisha.co.jp"];

class MangaPlusAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "mangaplus",
      name: "MANGA Plus by SHUEISHA",
      type: "manga",
      mode: "publisher-links-only",
      metadataOnly: true,
      automaticSync: false,
      attribution: "MANGA Plus by SHUEISHA",
      note: "No documented public catalogue API is configured. Add official links manually."
    }, options);
  }

  isConfigured() {
    return true;
  }

  async testConnection() {
    return { linkOnly: true, message: this.definition.note };
  }

  async fetchRecords() {
    throw new Error(this.definition.note);
  }

  normalizeLink(item) {
    const url = item?.external_reading_url || item?.source_url;
    if (!url || !/^https:\/\/mangaplus\.shueisha\.co\.jp\/(?:titles|viewer)\/[A-Za-z0-9_-]+(?:\/)?(?:\?.*)?$/i.test(url)) {
      throw new Error("MANGA Plus links must be official HTTPS title or viewer URLs.");
    }
    const id = url.match(/\/(?:titles|viewer)\/([A-Za-z0-9_-]+)/i)?.[1];
    return normalizeManga({
      ...item,
      source_identifier: id,
      source_url: `https://mangaplus.shueisha.co.jp/titles/${encodeURIComponent(id)}`,
      external_reading_url: url,
      license: "Official MANGA Plus link; reading availability is controlled by the publisher"
    }, { allowedHosts: HOSTS });
  }
}

module.exports = { MangaPlusAdapter };
