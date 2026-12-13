# ReadRo

ReadRo is a modular Node.js/Express and Supabase PostgreSQL library for public book and manga discovery. It uses separate HTML documents, shared CSS/JavaScript, REST APIs, protected administrator pages, source adapters, and a server-side 24-hour synchronization schedule.

## Prerequisites

- Node.js 20 or newer
- A Supabase project
- A session secret for production

## Local setup

1. Install dependencies: `npm install`
2. Create the local config by copying `.env.example` to `.env` (PowerShell: `Copy-Item .env.example .env`; macOS/Linux: `cp .env.example .env`).
3. Configure the values described below. Keep `.env` local; Git ignores it.
4. Set `DATABASE_URL` to a direct PostgreSQL connection URL, then run `npm run migrate` to apply pending schema migrations.
5. Run `npm run create-admin` in an interactive terminal. Enter the username and password at the prompts; password input is hidden. Existing usernames are rejected and never overwritten.
6. Start the development server: `npm run dev` (or `npm start`).
7. Open `http://localhost:3000`.

With Supabase variables empty, development starts with an explicitly warned, non-persistent memory fallback. It is not a substitute for the configured PostgreSQL database.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | HTTP port; defaults to `3000`. |
| `NODE_ENV` | No | `development`, `test`, or `production`. |
| `APP_URL` | No | Canonical deployment URL; included for deployment configuration. |
| `SESSION_SECRET` | Production | Unique, random value, at least 32 characters. Generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`. Never reuse or commit it. |
| `SUPABASE_URL` | Production | Supabase project URL, used by the server Supabase client. |
| `SUPABASE_SERVICE_ROLE_KEY` | Production | Private server-side Supabase key. Never send it to a browser or commit it. |
| `SUPABASE_ANON_KEY` | No | Public/anon project key; currently not needed by server operations. |
| `DATABASE_URL` | When running migrations | Direct PostgreSQL URL used only by the migration runner. It is separate from the Supabase JS/PostgREST application connection. |
| `SUPABASE_CA_CERT` | No | Optional path to a PEM CA certificate for PostgreSQL TLS. Defaults to the bundled Supabase Root CA 2021 certificate. Certificate verification remains enabled. |
| `SUPABASE_STORAGE_BUCKET` | No | Optional bucket name for future permitted asset uploads; current application does not upload to Storage. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | Local fallback only | Optional local-memory-mode login. Set both, use a unique password of at least 12 characters. In Supabase mode, create the administrator with the script instead. |
| `GOOGLE_BOOKS_API_KEY` | Google Books only | Server-side Google Books API key; required to enable that provider, but not required to run ReadRo. |
| `ANILIST_CLIENT_ID`, `ANILIST_CLIENT_SECRET` | No | Optional OAuth credentials; public catalogue reads currently do not need them. |

Production startup fails with safe error messages if the session secret or Supabase URL/service key is missing or invalid. Development mode warns and uses memory storage if Supabase is not configured. Secret values are never included in these messages.

## Obtaining Supabase configuration

Create a Supabase project, then open **Project Settings → API** to copy the Project URL into `SUPABASE_URL` and the private `service_role`/secret key into `SUPABASE_SERVICE_ROLE_KEY`. Keep the service key only in server environment settings; it bypasses normal Row Level Security protections.

The application runtime uses the Supabase JavaScript client over HTTPS/PostgREST. That is not a direct PostgreSQL connection and cannot run SQL DDL or database transactions. The migration runner uses the `pg` PostgreSQL driver and needs a separate `DATABASE_URL`.

In Supabase, open **Project Settings → Database → Connection string**, choose the URI format, and copy a **Direct connection** or **Session pooler** URL into the local `.env` as `DATABASE_URL`. If your network does not support IPv6/direct access, use Supabase's Session pooler connection string. The URL must include PostgreSQL username, password, host, port, and database name. URL-encode special characters in the password. The runner verifies TLS using the bundled Supabase Root CA 2021 certificate and does not disable certificate checks. To use a separately managed PEM certificate, set `SUPABASE_CA_CERT` to its path. Never put the URL or private keys in client-side code or commit them. A Supabase project URL, anon key, or service-role key is not a substitute for `DATABASE_URL`.

## Supabase Storage

Storage is not required by the current application: no code uploads content to Storage. If you later add an authorized asset-upload feature, create a bucket in **Storage**, configure access policies and permitted file types, and set its name in `SUPABASE_STORAGE_BUCKET`. Store only assets ReadRo is authorized to host. Never make a service-role key available in frontend JavaScript.

## Database migrations

The runner discovers ordered `NNN_name.sql` files under `database/migrations`, creates a `public.readro_schema_migrations` history table if it does not exist, and stores each file's SHA-256 checksum. Each migration and its history record run in one PostgreSQL transaction under an advisory lock. Re-running skips migrations already applied; changing an applied file stops with an error so create a new numbered migration instead. The runner does not drop or replace application tables. It is forward-only: a failed transaction is rolled back automatically, but an applied migration has no automatic down-migration. Any rollback after commit requires a separately reviewed SQL change and a backup.

After confirming `DATABASE_URL` points to the intended database and a backup exists, run `npm run migrate`. Without a valid direct PostgreSQL URL, the runner exits with a safe setup error and does not claim that migrations succeeded. Do not run migrations against production without an intentional review and backup.

Migration 002 only adds nullable `sources.sync_cursor`; manually removing it later would discard provider pagination positions (not book/manga rows), restart pagination, and should only be done after pausing sync and reviewing a backup. ReadRo blocks source sync when the configured PostgREST schema reports that this column is missing.

Migration 003 only adds nullable `books.external_reading_url`; it does not change existing catalogue rows. Removing that column later would discard saved book reading links.
Migration 004 only adds nullable `books.external_reading_mode`, which distinguishes a provider-confirmed Google Books full view from a preview.
Migration 005 creates `book_reading_sources` for multiple independently verified reading choices and backfills existing valid legacy links as manual sources. Apply pending migrations before using multi-source discovery in Supabase; migration 005 is not run automatically by the application.

The controlled Open Library test sync is an exception to the cursor requirement: it requests the first page with a limit of five, inserts only validated metadata, fills only missing metadata on duplicates, and does not read or write `sync_cursor`. It still requires migration 001's existing `sources`, `books`, and `source_sync_logs` tables.

Create an admin after migration and server configuration with `npm run create-admin`. Enter the username, password, and confirmation interactively; the password is hidden while typing and stored only as a bcrypt hash. Do not pass credentials as command-line arguments. Duplicate usernames are rejected without changing existing accounts.

To remove only the accidental placeholder admin account, run `npm run remove-placeholder-admin` in an interactive terminal and type `DELETE YOUR_USERNAME` when prompted. The command targets only the exact username `YOUR_USERNAME`; it does not accept a username argument and makes no change unless the confirmation matches.

## Provider setup

The registry includes paginated metadata adapters for Open Library, Google Books, Project Gutenberg (Gutendex, requesting non-copyrighted catalogue records), Standard Ebooks (OPDS), Wikisource (MediaWiki API), DOAB (OAI-PMH), AniList (GraphQL), and Kitsu. Google Books requires the server-side `GOOGLE_BOOKS_API_KEY`; the other listed public catalogue APIs do not currently require credentials. Provider availability, terms, regional restrictions, and rate limits may change. The admin connection test reports reachability only; it is not a guarantee of continued availability or permission to republish provider data.

Run `npm run providers:check` for sequential, read-only, one-item API/feed connectivity checks. The command skips unconfigured providers, labels MANGA Plus as link-only, never invokes synchronization or database writes, and distinguishes a reachable endpoint from a successful import.

MANGA Plus is registered as a manual official-link-only source. It does not expose a documented public catalogue API through this integration and is not automatically synchronized. Only official title/viewer URLs are accepted for manually managed links.

All synchronized records are metadata-only, unpublished, and have internal reading disabled. No provider response is treated as authorized chapter or book content, and ReadRo does not host imported text or scans. Administrators must review provider terms and applicable rights before any separate publishing or reading feature is enabled. Adult and explicitly mature records, invalid provider URLs, and unauthorized reading assets are rejected or omitted.

Book sync now performs targeted reading discovery for each matched/imported book across the Open Library Read and Search APIs, Internet Archive Search/metadata/lending APIs, Google Books, Project Gutenberg, and Wikisource. ISBN/edition matches are preferred; otherwise both normalized title and author must match exactly. Internet Archive results are accepted only when the metadata confirms readable text or the lending API confirms that a borrow is currently available. Ordinary Open Library catalogue pages are not reading links. Provider failures are reported independently and do not prevent other supported providers from being searched.

Verified book sources are stored separately with provider, URL, access type (`online`, `borrow`, or `preview`), verification status, origin, and match confidence. Public book details offer a choice of verified sources and omit invalid, unavailable, restricted, or outdated entries. Admin book details can trigger a provider-backed discovery search, review source status, and remove obsolete links. Existing legacy reading URLs are backfilled as manual sources by migration 005; automatic results never replace a valid manual URL or source. Manga storage and official MANGA Plus validation remain unchanged. Reading URLs must use HTTPS and an approved provider reading path; Gutenberg downloads and Wikisource file/download routes are rejected. Links open in a separate tab and ReadRo never downloads, mirrors, or hosts linked content.

## Synchronization

The server scheduler runs at 03:00 server time once per day and prevents one long-running scheduler instance from being started twice. It synchronizes only enabled providers; manual synchronization is available from `/admin/synchronization.html` or `POST /api/admin/sync`. Global `maintenance_mode` pauses both scheduled and manual synchronization. Each run processes one page per source and stores the provider cursor for the next run. Apply migrations before enabling synchronization so the `sources.sync_cursor` column exists. The Sources admin page also accepts manually managed official MANGA Plus title/viewer links; this provider has no automatic catalogue sync.

If the hosting process sleeps, use a Render Cron Job or external scheduled request to call the protected manual endpoint. The endpoint requires an administrator session; in that environment use a provider-approved scheduled worker with credentials.

## API

- `GET /api/health`
- `GET /api/books`
- `GET /api/books/:id`
- `GET /api/books/:id` (includes verified `reading_sources` choices)
- `GET /api/manga`
- `GET /api/manga/:id`
- `GET /api/search?q=&type=all|books|manga`
- `GET /api/discover`
- `POST /api/ratings`
- `POST /api/admin/login`
- `POST /api/admin/logout`
- `GET /api/admin/dashboard`
- `GET /api/admin/books`
- `POST /api/admin/books`
- `PATCH /api/admin/books/:id`
- `POST /api/admin/books/:id/reading-sources/discover`
- `PATCH /api/admin/books/:bookId/reading-sources/:sourceId`
- `DELETE /api/admin/books/:bookId/reading-sources/:sourceId`
- `DELETE /api/admin/books/:id`
- Equivalent endpoints exist for manga
- `GET /api/admin/sources`
- `PATCH /api/admin/sources/:id`
- `POST /api/admin/sources/:id/test`
- `POST /api/admin/sources/:id/sync`
- `POST /api/admin/sources/open-library/test-sync` (Open Library only; at most five records)
- `POST /api/admin/sources/mangaplus/links`
- `POST /api/admin/sync`
- `GET /api/admin/sync-logs`

## Security

- Do not commit `.env`
- Store only the Supabase service-role key on the server
- Use a random `SESSION_SECRET`
- Rotate credentials immediately if exposure occurs
- Run Supabase Row Level Security policies separately for your deployment
- The public API never uses the service-role key

## Deployment

Deploy with `render.yaml` or a Node web service. In Render, open the service **Environment** settings and add `NODE_ENV=production`, `SESSION_SECRET` (generate a unique value as above), `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY` as private environment variables. Do not add credentials to `render.yaml` or commit them. For migrations, securely configure `DATABASE_URL` for the one-off migration command/job, run `npm run migrate`, then remove the variable from the long-lived web service if it is not otherwise needed. Configure optional provider variables there only if needed. Ensure the service is always running for the in-process scheduler, or configure an external scheduled worker.

## Tests

Run `npm test`.

Tests verify mocked provider discovery and availability, strict edition matching, manual-source preservation, verified-only public choices, admin authentication/CSRF, and source review/removal. No live provider searches are required to run the test suite.
