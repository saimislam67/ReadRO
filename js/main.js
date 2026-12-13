const DEFAULT_COVER_URL = "/assets/default-covers/cover.svg";
const READING_PROVIDERS = {
  book: [
    { host: "books.google.com", path: /^\/books\/?$/, provider: "Google Books", action: "Read Preview" },
    { host: "openlibrary.org", path: /^\/borrow\/ia\/[A-Za-z0-9._-]+\/?$/i, provider: "Open Library", action: "Borrow" },
    { host: "archive.org", path: /^\/details\/[A-Za-z0-9._-]+\/?$/i, provider: "Internet Archive", action: "Read Online" },
    { host: "gutenberg.org", path: /^\/(?:ebooks\/\d+(?:\.html(?:\.(?:images|noimages))?)?|files\/\d+\/(?:[^/]+\/)*[^/]+\.html?|cache\/epub\/\d+\/(?:[^/]+\/)*[^/]+\.html?)\/?$/i, provider: "Project Gutenberg", action: "Read Online" },
    { host: "en.wikisource.org", path: /^\/wiki\/(?!(?:file|image):|special:(?:redirect\/file|filepath)(?:\/|$))[^/].*$/i, provider: "Wikisource", action: "Read Online" },
    { host: "standardebooks.org", path: /^\/ebooks\/[^/]+\/[^/]+\/text\/(?:single-page|parts)\/?$/, provider: "Standard Ebooks", action: "Read Online" }
  ],
  manga: [
    { host: "mangaplus.shueisha.co.jp", path: /^\/(?:titles|viewer)\/[A-Za-z0-9_-]+\/?$/, provider: "MANGA Plus by SHUEISHA", action: "Read Online" }
  ]
};

function resolveCoverUrl(value) {
  if (typeof value !== "string" || !value.trim()) return DEFAULT_COVER_URL;
  try {
    const url = new URL(value.trim(), location.origin);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return DEFAULT_COVER_URL;
    if (url.protocol === "http:" && url.origin !== location.origin) url.protocol = "https:";
    return url.href;
  } catch {
    return DEFAULT_COVER_URL;
  }
}

function resolveReadingLink(value, type, mode) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password) return null;
    let pathname;
    try { pathname = decodeURIComponent(url.pathname); } catch { return null; }
    const providers = READING_PROVIDERS[type] || [];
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
  } catch {
    return null;
  }
}

function resolveExternalUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

document.addEventListener("error", (event) => {
  const image = event.target;
  if (image?.tagName !== "IMG" || !image.classList.contains("cover-image") ||
      image.dataset.coverFallback === "true") return;
  image.dataset.coverFallback = "true";
  image.src = DEFAULT_COVER_URL;
}, true);

window.ReadRo = {
  async api(path, options) {
    const response = await fetch(path, options);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "The request could not be completed");
    return data;
  },
  cover(item) { return resolveCoverUrl(item?.cover_url); },
  readingLink(value, type, mode) { return resolveReadingLink(value, type, mode); },
  externalUrl(value) { return resolveExternalUrl(value); },
  escape(value) { const div = document.createElement("div"); div.textContent = value == null ? "" : String(value); return div.innerHTML; },
  footer() {
    return `<footer class="footer"><div><strong style="color:var(--text)">ReadRo</strong><p>Discover legally available books and manga.</p></div><nav class="footer-links"><a href="/pages/about.html">About</a><a href="/pages/contact.html">Contact</a><a href="/pages/privacy.html">Privacy</a><a href="/pages/copyright.html">Copyright</a></nav></footer>`;
  }
};
