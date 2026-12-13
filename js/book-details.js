(async function () {
  const el = document.getElementById("details");
  const id = new URLSearchParams(location.search).get("id");
  if (!id) {
    el.innerHTML = '<div class="error-state">This book link is missing an identifier.</div>';
    return;
  }

  try {
    const item = await ReadRo.api(`/api/books/${encodeURIComponent(id)}`);
    document.title = `${item.title} - ReadRo`;
    const readingSources = (Array.isArray(item.reading_sources) ? item.reading_sources : [])
      .filter((source) => source.verification_status === "verified")
      .map((source) => {
        const link = ReadRo.readingLink(
          source.url,
          "book",
          source.access_type === "online" ? "full" : null
        );
        if (!link) return "";
        const action = source.access_type === "borrow" ? "Borrow" :
          source.access_type === "preview" ? "Read Preview" : "Read Online";
        return `<a class="primary-button" href="${ReadRo.escape(link.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${ReadRo.escape(action)} at ${ReadRo.escape(link.provider)}</a>`;
      }).filter(Boolean);
    if (!readingSources.length) {
      const legacyLink = ReadRo.readingLink(
        item.external_reading_url,
        "book",
        item.external_reading_mode
      );
      if (legacyLink) {
        readingSources.push(`<a class="primary-button" href="${ReadRo.escape(legacyLink.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${ReadRo.escape(legacyLink.action)} at ${ReadRo.escape(legacyLink.provider)}</a>`);
      }
    }
    const internalReadAvailable = item.internal_reading_allowed && item.reading_asset_url;
    const readingActions = [
      internalReadAvailable
        ? `<a class="primary-button" href="/pages/book-reader.html?id=${encodeURIComponent(item.id)}">Read</a>`
        : "",
      ...readingSources
    ].filter(Boolean).join("");
    const readingStatus = readingSources.length
      ? `<p class="reading-attribution">Choose a verified reading source below.</p>`
      : internalReadAvailable
        ? ""
        : '<p class="reading-unavailable">Reading link unavailable.</p>';
    const sourceUrl = ReadRo.externalUrl(item.source_url);
    el.innerHTML = `<article class="detail-hero"><img class="detail-cover cover-image" src="${ReadRo.escape(ReadRo.cover(item))}" alt="${ReadRo.escape(item.title)} cover"><div class="detail-copy"><p class="author">${ReadRo.escape(item.author || "Unknown author")}</p><h1>${ReadRo.escape(item.title)}</h1><p>${ReadRo.escape(item.genre || "General")} · ${ReadRo.escape(item.language || "Language unspecified")} · ${ReadRo.escape(item.publication_year || "")}</p><p class="description">${ReadRo.escape(item.description || "No description is available.")}</p><p>★ ${Number(item.average_rating || 0).toFixed(1)} (${Number(item.vote_count || 0)} votes)</p><div class="detail-actions">${readingActions}</div>${readingStatus}${sourceUrl ? `<p class="source-attribution"><a href="${ReadRo.escape(sourceUrl)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">View original source</a></p>` : ""}<div id="rating"></div></div></article>`;
    if (window.ReadRoRatings) ReadRoRatings.mount("rating", "book", item.id);
  } catch (error) {
    el.innerHTML = `<div class="error-state">${ReadRo.escape(error.message)}</div>`;
  }
})();
