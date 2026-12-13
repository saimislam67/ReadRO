const { SourceAdapter } = require("../adapter-interface");
const { normalizeManga } = require("../normalizer");
const { getExternalReadingLink } = require("../reading-links");

const HOSTS = ["graphql.anilist.co"];
const MAX_LIMIT = 50;
const QUERY = `
  query ReadRoManga($page: Int!, $perPage: Int!) {
    Page(page: $page, perPage: $perPage) {
      pageInfo { hasNextPage }
      media(type: MANGA, isAdult: false, sort: TRENDING_DESC) {
        id
        isAdult
        title { romaji english native }
        coverImage { extraLarge large }
        staff { edges { role node { name { full } } } }
        genres
        status
        description(asHtml: false)
        format
        siteUrl
        externalLinks { url site type }
        chapters
      }
    }
  }
`;

class AniListAdapter extends SourceAdapter {
  constructor(options = {}) {
    super({
      slug: "anilist",
      name: "AniList",
      type: "manga",
      mode: "graphql-api",
      metadataOnly: true,
      attribution: "AniList"
    }, options);
  }

  async testConnection() {
    const data = await this.request("AniList", "https://graphql.anilist.co", {
      allowedHosts: HOSTS,
      method: "POST",
      minIntervalMs: 1200,
      body: {
        query: "query ReadRoConnectionCheck { Page(page: 1, perPage: 1) { media(type: MANGA, isAdult: false) { id } } }"
      },
      headers: { "Content-Type": "application/json" }
    });
    if (!data.data?.Page) throw new Error("AniList connection check returned no page.");
    return true;
  }

  async fetchRecords({ limit = 20, cursor = "1" } = {}) {
    const page = Math.max(1, Number.parseInt(cursor, 10) || 1);
    const pageSize = Math.min(MAX_LIMIT, Math.max(1, Number(limit) || 20));
    const data = await this.request("AniList", "https://graphql.anilist.co", {
      allowedHosts: HOSTS,
      method: "POST",
      minIntervalMs: 1200,
      body: { query: QUERY, variables: { page, perPage: pageSize } },
      headers: { "Content-Type": "application/json" }
    });
    if (Array.isArray(data.errors) && data.errors.length) {
      throw new Error(`AniList GraphQL returned ${data.errors[0].extensions?.code || "a query error"}.`);
    }
    const result = data.data?.Page;
    if (!result) throw new Error("AniList returned no manga page.");
    const records = (result.media || []).map((item) => {
      const staff = item.staff?.edges || [];
      const authors = staff.filter((edge) => /story|author|writer/i.test(edge.role || ""))
        .map((edge) => edge.node?.name?.full).filter(Boolean);
      const artists = staff.filter((edge) => /art|illustrat/i.test(edge.role || ""))
        .map((edge) => edge.node?.name?.full).filter(Boolean);
      const officialReadingUrl = (item.externalLinks || [])
        .map((link) => getExternalReadingLink(link.url, "manga")?.url)
        .find(Boolean) || null;
      return normalizeManga({
        title: item.title?.romaji || item.title?.english || item.title?.native,
        alternative_title: item.title?.english || item.title?.native,
        author: [...new Set(authors)].join(", "),
        artist: [...new Set(artists)].join(", "),
        cover_url: item.coverImage?.extraLarge || item.coverImage?.large,
        genre: (item.genres || []).join(", "),
        type: item.format,
        status: item.status,
        description: item.description,
        latest_chapter: item.chapters ? String(item.chapters) : null,
        source_identifier: String(item.id),
        source_url: item.siteUrl,
        external_reading_url: officialReadingUrl,
        license: "AniList catalogue metadata; artwork and reading content remain subject to their own rights",
        isAdult: item.isAdult
      });
    }).filter(Boolean);
    return {
      records,
      nextCursor: result.pageInfo?.hasNextPage ? String(page + 1) : null
    };
  }
}

module.exports = { AniListAdapter, QUERY };
