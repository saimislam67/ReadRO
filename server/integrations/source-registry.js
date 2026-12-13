const { GutenbergAdapter } = require("./book-sources/gutenberg");
const { OpenLibraryAdapter } = require("./book-sources/open-library");
const { GoogleBooksAdapter } = require("./book-sources/google-books");
const { DoabAdapter } = require("./book-sources/doab");
const { WikisourceAdapter } = require("./book-sources/wikisource");
const { StandardEbooksAdapter } = require("./book-sources/standard-ebooks");
const { AniListAdapter } = require("./manga-sources/anilist");
const { KitsuAdapter } = require("./manga-sources/kitsu");
const { MangaPlusAdapter } = require("./manga-sources/manga-plus");

module.exports = {
  gutenberg: new GutenbergAdapter(),
  "open-library": new OpenLibraryAdapter(),
  "google-books": new GoogleBooksAdapter(),
  doab: new DoabAdapter(),
  wikisource: new WikisourceAdapter(),
  "standard-ebooks": new StandardEbooksAdapter(),
  anilist: new AniListAdapter(),
  kitsu: new KitsuAdapter(),
  mangaplus: new MangaPlusAdapter()
};
