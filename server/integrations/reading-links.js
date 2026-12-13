const { isAllowedHttpsUrl } = require("./http");

const READING_PROVIDERS = {
  book: [
    {
      host: "books.google.com",
      path: /^\/books\/?$/,
      provider: "Google Books",
      action: "Read Preview"
    },
    {
      host: "openlibrary.org",
      path: /^\/borrow\/ia\/[A-Za-z0-9._-]+\/?$/i,
      provider: "Open Library",
      action: "Borrow"
    },
    {
      host: "archive.org",
      path: /^\/details\/[A-Za-z0-9._-]+\/?$/i,
      provider: "Internet Archive",
      action: "Read Online"
    },
    {
      host: "gutenberg.org",
      path: /^\/(?:ebooks\/\d+(?:\.html(?:\.(?:images|noimages))?)?|files\/\d+\/(?:[^/]+\/)*[^/]+\.html?|cache\/epub\/\d+\/(?:[^/]+\/)*[^/]+\.html?)\/?$/i,
      provider: "Project Gutenberg",
      action: "Read Online"
    },
    {
      host: "en.wikisource.org",
      path: /^\/wiki\/(?!(?:file|image):|special:(?:redirect\/file|filepath)(?:\/|$))[^/].*$/i,
      provider: "Wikisource",
      action: "Read Online"
    },
    {
      host: "standardebooks.org",
      path: /^\/ebooks\/[^/]+\/[^/]+\/text\/(?:single-page|parts)\/?$/,
      provider: "Standard Ebooks",
      action: "Read Online"
    }
  ],
  manga: [
    {
      host: "mangaplus.shueisha.co.jp",
      path: /^\/(?:titles|viewer)\/[A-Za-z0-9_-]+\/?$/,
      provider: "MANGA Plus by SHUEISHA",
      action: "Read Online"
    }
  ]
};

const READING_PROVIDER_IDS = {
  "Google Books": "google-books",
  "Open Library": "open-library",
  "Internet Archive": "internet-archive",
  "Project Gutenberg": "gutenberg",
  Wikisource: "wikisource",
  "Standard Ebooks": "standard-ebooks"
};

function getReadingProviderId(provider) {
  return READING_PROVIDER_IDS[provider] || null;
}

function getExternalReadingLink(value, type, mode) {
  const providers = READING_PROVIDERS[type];
  if (typeof value !== "string" || value.length > 2048 ||
      !providers || !isAllowedHttpsUrl(value, providers.map((provider) => provider.host))) {
    return null;
  }
  const url = new URL(value);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  const provider = providers.find((candidate) =>
    (url.hostname === candidate.host || url.hostname.endsWith(`.${candidate.host}`)) &&
    candidate.path.test(pathname)
  );
  if (!provider) return null;
  if ([...url.searchParams].some(([key]) =>
    ["attachment", "download", "export", "file"].includes(key.toLowerCase())
  )) return null;
  if (provider.provider === "Google Books" &&
      [...url.searchParams].some(([key, parameter]) =>
        key.toLowerCase() === "output" && parameter.toLowerCase() !== "reader"
      )) return null;
  const action = type === "book" && provider.provider === "Google Books" && mode === "full"
    ? "Read Online"
    : provider.action;
  return { url: url.href, provider: provider.provider, action };
}

function normalizeExternalReadingUrl(value, type) {
  return getExternalReadingLink(value, type)?.url || null;
}

module.exports = {
  READING_PROVIDERS,
  READING_PROVIDER_IDS,
  getReadingProviderId,
  getExternalReadingLink,
  normalizeExternalReadingUrl
};
