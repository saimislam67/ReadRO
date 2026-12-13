const express = require("express");
const { z } = require("zod");
const store = require("../database/store");
const { asyncHandler } = require("../utils/errors");
const {
  getExternalReadingLink,
  getReadingProviderId
} = require("../integrations/reading-links");
const router = express.Router();

function paginate(req) {
  const page = Math.max(1, Number(req.query.page || 1));
  const limit = Math.min(50, Math.max(1, Number(req.query.limit || 20)));
  return { page, limit, offset: (page - 1) * limit };
}

function formatBookReadingSource(source) {
  const link = getExternalReadingLink(source.url, "book");
  if (!link || source.verification_status !== "verified") return null;
  const provider = getReadingProviderId(link.provider);
  if (!provider || source.provider !== provider) return null;
  const accessType = ["online", "borrow", "preview"].includes(source.access_type)
    ? source.access_type
    : link.provider === "Google Books" ? "preview" : "online";
  const action = accessType === "borrow" ? "Borrow" :
    accessType === "preview" ? "Read Preview" : "Read Online";
  return {
    id: source.id || null,
    provider,
    provider_name: link.provider,
    url: link.url,
    access_type: accessType,
    verification_status: "verified",
    source_origin: source.source_origin === "manual" ? "manual" : "automatic",
    exact_match: Boolean(source.exact_match),
    match_type: ["isbn", "title_author", "manual"].includes(source.match_type)
      ? source.match_type
      : source.source_origin === "manual" ? "manual" : source.exact_match ? "isbn" : "title_author",
    action
  };
}

async function bookReadingSources(item, stored = []) {
  return stored.map(formatBookReadingSource).filter(Boolean);
}

async function publicList(req, res, table) {
  const { page, limit, offset } = paginate(req);
  const result = await store.list(table, { publishedOnly: true, limit, offset, order: { column: "created_at", ascending: false } });
  res.json({ items: result.rows, page, limit, total: result.count });
}

router.get("/health", (req, res) => res.json({ ok: true, database: store.enabled ? "supabase" : "memory-fallback" }));
router.get("/books", asyncHandler((req, res) => publicList(req, res, "books")));
router.get("/books/:id", asyncHandler(async (req, res) => {
  const item = await store.get("books", req.params.id);
  if (!item || !item.published) return res.status(404).json({ error: "Book not found" });
  const storedReadingSources = await store.listBookReadingSources(item.id);
  const storedLegacySource = storedReadingSources.find((source) =>
    source.url === item.external_reading_url
  );
  const legacyVerified = Boolean(storedLegacySource &&
    storedLegacySource.verification_status === "verified");
  const readingLink = legacyVerified ? getExternalReadingLink(
    item.external_reading_url,
    "book",
    item.external_reading_mode
  ) : null;
  const readingSources = await bookReadingSources(item, storedReadingSources);
  const primarySource = readingSources[0] || null;
  res.json({
    ...item,
    external_reading_url: primarySource?.url || null,
    external_reading_mode: primarySource?.provider === "google-books" &&
      primarySource.access_type === "online" ? "full" : null,
    reading_provider: primarySource?.provider_name || null,
    reading_action: primarySource?.action || null,
    reading_sources: readingSources
  });
}));
router.get("/manga", asyncHandler((req, res) => publicList(req, res, "manga")));
router.get("/manga/:id", asyncHandler(async (req, res) => {
  const item = await store.get("manga", req.params.id);
  if (!item || !item.published) return res.status(404).json({ error: "Manga not found" });
  const readingLink = getExternalReadingLink(item.external_reading_url, "manga");
  res.json({
    ...item,
    external_reading_url: readingLink?.url || null,
    reading_provider: readingLink?.provider || null,
    reading_action: readingLink?.action || null
  });
}));

router.get("/search", asyncHandler(async (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const type = String(req.query.type || "all");
  const { limit, offset } = paginate(req);
  const books = type === "manga" ? [] : (await store.list("books", { publishedOnly: true, limit: 50 })).rows;
  const manga = type === "books" ? [] : (await store.list("manga", { publishedOnly: true, limit: 50 })).rows;
  const match = (item) => [item.title, item.alternative_title, item.author, item.artist, item.description, item.genre, item.genres]
    .filter(Boolean).join(" ").toLowerCase().includes(q);
  res.json({ books: books.filter(match).slice(offset, offset + limit), manga: manga.filter(match).slice(offset, offset + limit) });
}));

router.get("/discover", asyncHandler(async (req, res) => {
  const [books, manga] = await Promise.all([
    store.list("books", { publishedOnly: true, limit: 12, order: { column: "created_at", ascending: false } }),
    store.list("manga", { publishedOnly: true, limit: 12, order: { column: "created_at", ascending: false } })
  ]);
  res.json({ trendingBooks: books.rows, trendingManga: manga.rows, hiddenGems: [], recentlyAdded: [...books.rows, ...manga.rows].slice(0, 12) });
}));

const ratingSchema = z.object({
  content_type: z.enum(["book", "manga"]),
  content_id: z.string().uuid().or(z.string().min(1)),
  rating: z.number().int().min(1).max(5)
});
router.post("/ratings", asyncHandler(async (req, res) => {
  const parsed = ratingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid rating", details: parsed.error.flatten() });
  const anonymousHash = req.ip ? Buffer.from(req.ip).toString("base64").slice(0, 64) : "unknown";
  const previous = await store.list("ratings", { limit: 500 });
  if (previous.rows.some((rating) =>
    rating.content_type === parsed.data.content_type &&
    rating.content_id === parsed.data.content_id &&
    rating.anonymous_hash === anonymousHash
  )) {
    return res.status(409).json({ error: "A rating from this anonymous session already exists" });
  }
  const record = await store.insert("ratings", {
    ...parsed.data,
    anonymous_hash: anonymousHash,
    user_agent_hash: req.get("user-agent") || ""
  });
  const allRatings = await store.list("ratings", { limit: 1000 });
  const itemRatings = allRatings.rows.filter((rating) =>
    rating.content_type === parsed.data.content_type && rating.content_id === parsed.data.content_id
  );
  const average = itemRatings.reduce((sum, rating) => sum + rating.rating, 0) / itemRatings.length;
  const table = parsed.data.content_type === "book" ? "books" : "manga";
  await store.update(table, parsed.data.content_id, {
    average_rating: Number(average.toFixed(2)),
    vote_count: itemRatings.length
  });
  res.status(201).json({ ok: true, id: record.id });
}));

module.exports = router;
