const { SourceAdapter } = require("../adapter-interface");
const { normalizeManga } = require("../normalizer");

const HOSTS = ["kitsu.io"];
const ALLOWED_AGE_RATINGS = new Set(["G", "PG", "PG-13", "PG13"]);
const MAX_LIMIT = 20;

class KitsuAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "kitsu",
      name: "Kitsu",
      type: "manga",
      mode: "json-api",
      metadataOnly: true,
      attribution: "Kitsu"
    }, options);
  }

  async testConnection() {
    await this.fetchRecords({ limit: 1 });
    return true;
  }

  async fetchRecords({ limit = 20, cursor = "0" } = {}) {
    const pageSize = Math.min(MAX_LIMIT, Math.max(1, Number(limit) || 20));
    const offset = Math.max(0, Number.parseInt(cursor, 10) || 0);
    const url = new URL("https://kitsu.io/api/edge/manga");
    url.searchParams.set("page[limit]", String(pageSize));
    url.searchParams.set("page[offset]", String(offset));
    url.searchParams.set("sort", "-userCount");
    url.searchParams.set("include", "categories");
    const data = await this.request("Kitsu", url.toString(), {
      allowedHosts: HOSTS,
      minIntervalMs: 1200,
      headers: { Accept: "application/vnd.api+json" }
    });
    const categories = new Map((data.included || [])
      .filter((item) => item.type === "categories")
      .map((item) => [item.id, item.attributes?.title || item.attributes?.slug || ""]));
    const records = (data.data || []).map((item) => {
      const attributes = item.attributes || {};
      const categoryIds = item.relationships?.categories?.data || [];
      const titles = attributes.titles || {};
      const ageRating = String(attributes.ageRating || "").toUpperCase();
      const safeRating = !ageRating || ALLOWED_AGE_RATINGS.has(ageRating);
      const slug = attributes.slug || item.id;
      return normalizeManga({
        title: attributes.canonicalTitle || titles.en || titles.en_us || titles.en_jp,
        alternative_title: titles.en || titles.en_us || titles.en_jp,
        description: attributes.synopsis,
        cover_url: attributes.posterImage?.large || attributes.posterImage?.original,
        type: attributes.mangaType || attributes.subtype,
        status: attributes.status,
        latest_chapter: attributes.chapterCount ? String(attributes.chapterCount) : null,
        genre: categoryIds.map((category) => categories.get(category.id)).filter(Boolean).join(", "),
        source_identifier: item.id,
        source_url: `https://kitsu.io/manga/${encodeURIComponent(slug)}`,
        license: "Kitsu catalogue metadata; artwork and reading content remain subject to their own rights",
        ageRating,
        categories: categoryIds.map((category) => categories.get(category.id)).filter(Boolean),
        explicit: !safeRating
      });
    }).filter(Boolean);
    const nextOffset = offset + pageSize;
    const hasNext = Boolean(data.links?.next) || records.length === pageSize;
    return { records, nextCursor: hasNext ? String(nextOffset) : null };
  }
}

module.exports = { KitsuAdapter };
