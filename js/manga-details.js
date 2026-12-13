(async function () {
  const el = document.getElementById("details");
  const id = new URLSearchParams(location.search).get("id");
  if (!id) {
    el.innerHTML = '<div class="error-state">This manga link is missing an identifier.</div>';
    return;
  }

  try {
    const item = await ReadRo.api(`/api/manga/${encodeURIComponent(id)}`);
    document.title = `${item.title} - ReadRo`;
    const readingLink = ReadRo.readingLink(item.external_reading_url, "manga");
    const sourceUrl = ReadRo.externalUrl(item.source_url);
    const readingAction = readingLink
      ? `<a class="primary-button" href="${ReadRo.escape(readingLink.url)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${ReadRo.escape(readingLink.action)}</a>`
      : "";
    const readingStatus = readingLink
      ? `<p class="reading-attribution">${ReadRo.escape(readingLink.action)} provided by ${ReadRo.escape(readingLink.provider)}.</p>`
      : '<p class="reading-unavailable">Reading link unavailable.</p>';
    el.innerHTML = `<article class="detail-hero"><img class="detail-cover cover-image" src="${ReadRo.escape(ReadRo.cover(item))}" alt="${ReadRo.escape(item.title)} cover"><div class="detail-copy"><p class="author">${ReadRo.escape(item.author || "Unknown creator")}</p><h1>${ReadRo.escape(item.title)}</h1><p>${ReadRo.escape(item.type || "Manga")} · ${ReadRo.escape(item.status || "Status unavailable")} · ${ReadRo.escape(item.genre || "General")}</p><p class="description">${ReadRo.escape(item.description || "No description is available.")}</p><p>★ ${Number(item.average_rating || 0).toFixed(1)} (${Number(item.vote_count || 0)} votes)</p><div class="detail-actions">${readingAction}</div>${readingStatus}${sourceUrl ? `<p class="source-attribution"><a href="${ReadRo.escape(sourceUrl)}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">View original source</a></p>` : ""}<div id="rating"></div></div></article>`;
    if (window.ReadRoRatings) ReadRoRatings.mount("rating", "manga", item.id);
  } catch (error) {
    el.innerHTML = `<div class="error-state">${ReadRo.escape(error.message)}</div>`;
  }
})();
