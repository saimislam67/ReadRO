create table if not exists admins (
  id uuid primary key default gen_random_uuid(),
  username text unique not null,
  password_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists authors (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists genres (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,
  content_type text not null check (content_type in ('book','manga','both')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists sources (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  provider_type text not null check (provider_type in ('book','manga')),
  enabled boolean not null default false,
  automatic_publishing boolean not null default false,
  credentials jsonb not null default '{}'::jsonb,
  last_sync_at timestamptz,
  next_sync_at timestamptz,
  imported_count integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists books (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  title text not null,
  author text,
  description text,
  cover_url text,
  genre text,
  language text,
  publication_year integer,
  publisher text,
  isbn text,
  source_id uuid references sources(id) on delete set null,
  source_identifier text,
  source_url text,
  license text,
  internal_reading_allowed boolean not null default false,
  reading_asset_url text,
  published boolean not null default false,
  average_rating numeric(3,2) not null default 0,
  vote_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(source_id, source_identifier)
);

create table if not exists manga (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  title text not null,
  alternative_title text,
  author text,
  artist text,
  description text,
  cover_url text,
  genre text,
  type text,
  status text,
  source_id uuid references sources(id) on delete set null,
  source_identifier text,
  source_url text,
  license text,
  external_reading_url text,
  internal_reading_allowed boolean not null default false,
  latest_chapter text,
  published boolean not null default false,
  average_rating numeric(3,2) not null default 0,
  vote_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(source_id, source_identifier)
);

create table if not exists chapters (
  id uuid primary key default gen_random_uuid(),
  manga_id uuid not null references manga(id) on delete cascade,
  chapter_number text,
  title text,
  pages jsonb not null default '[]'::jsonb,
  authorized boolean not null default false,
  source_url text,
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists ratings (
  id uuid primary key default gen_random_uuid(),
  content_type text not null check (content_type in ('book','manga')),
  content_id text not null,
  rating integer not null check (rating between 1 and 5),
  anonymous_hash text,
  user_agent_hash text,
  created_at timestamptz not null default now()
);
create index if not exists ratings_content_idx on ratings(content_type, content_id);

create table if not exists source_sync_logs (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references sources(id) on delete set null,
  source_name text,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  discovered integer not null default 0,
  added integer not null default 0,
  updated integer not null default 0,
  duplicates integer not null default 0,
  skipped integer not null default 0,
  failed integer not null default 0,
  status text not null default 'running',
  error_details text
);

create table if not exists featured_content (
  id uuid primary key default gen_random_uuid(),
  content_type text not null check (content_type in ('book','manga')),
  content_id uuid not null,
  section text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists website_settings (
  id integer primary key default 1,
  name text not null default 'ReadRo',
  logo_url text,
  announcement text,
  seo_title text,
  seo_description text,
  contact_email text,
  maintenance_mode boolean not null default false,
  updated_at timestamptz not null default now()
);
