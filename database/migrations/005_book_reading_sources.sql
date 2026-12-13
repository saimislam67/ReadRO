create table if not exists public.book_reading_sources (
  id uuid primary key default gen_random_uuid(),
  book_id uuid not null references public.books(id) on delete cascade,
  provider text not null,
  url text not null,
  access_type text not null check (access_type in ('online', 'borrow', 'preview')),
  verification_status text not null default 'unverified'
    check (verification_status in ('verified', 'unverified', 'invalid', 'outdated', 'unavailable', 'restricted')),
  source_origin text not null default 'automatic'
    check (source_origin in ('manual', 'automatic')),
  exact_match boolean not null default false,
  match_type text not null
    check (match_type in ('isbn', 'title_author', 'manual')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (book_id, url)
);

alter table public.book_reading_sources
  alter column verification_status set default 'unverified';

alter table public.book_reading_sources
  drop constraint if exists book_reading_sources_provider_check;

update public.book_reading_sources
set provider = case lower(provider)
  when 'google books' then 'google-books'
  when 'open library' then 'open-library'
  when 'internet archive' then 'internet-archive'
  when 'project gutenberg' then 'gutenberg'
  when 'standard ebooks' then 'standard-ebooks'
  when 'wikisource' then 'wikisource'
  else provider
end;

do $$
declare
  had_match_type boolean;
  migration_already_recorded boolean := false;
begin
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'book_reading_sources'
      and column_name = 'match_type'
  ) into had_match_type;

  if to_regclass('public.readro_schema_migrations') is not null then
    execute
      'select exists (
         select 1
         from public.readro_schema_migrations
         where name = $1
       )'
      into migration_already_recorded
      using '005_book_reading_sources.sql';
  end if;

  if not had_match_type then
    alter table public.book_reading_sources
      add column match_type text;
  end if;

  update public.book_reading_sources
  set match_type = 'manual'
  where source_origin = 'manual'
    and match_type is distinct from 'manual';

  update public.book_reading_sources
  set match_type = case
    when source_origin = 'manual' then 'manual'
    when exact_match then 'isbn'
    else 'title_author'
  end
  where match_type is null
     or match_type not in ('isbn', 'title_author', 'manual');

  update public.book_reading_sources
  set exact_match = (match_type = 'isbn')
  where exact_match is distinct from (match_type = 'isbn');

  if not migration_already_recorded then
    update public.book_reading_sources
    set verification_status = 'unverified'
    where source_origin = 'manual'
      and verification_status = 'verified';
  end if;
end;
$$;

alter table public.book_reading_sources
  alter column match_type set not null;

alter table public.book_reading_sources
  add constraint book_reading_sources_provider_check
  check (provider in (
    'google-books', 'open-library', 'internet-archive', 'gutenberg',
    'wikisource', 'standard-ebooks'
  ));

alter table public.book_reading_sources
  drop constraint if exists book_reading_sources_match_type_check;
alter table public.book_reading_sources
  add constraint book_reading_sources_match_type_check
  check (match_type in ('isbn', 'title_author', 'manual'));

alter table public.book_reading_sources
  drop constraint if exists book_reading_sources_exact_match_consistency_check;
alter table public.book_reading_sources
  add constraint book_reading_sources_exact_match_consistency_check
  check (exact_match = (match_type = 'isbn'));

create index if not exists book_reading_sources_book_idx
  on public.book_reading_sources (book_id, verification_status);

create table if not exists public.book_reading_discovery_checks (
  book_id uuid not null references public.books(id) on delete cascade,
  provider text not null check (provider in (
    'open-library', 'internet-archive', 'google-books', 'gutenberg', 'wikisource'
  )),
  status text not null check (status in ('completed', 'failed')),
  checked_at timestamptz not null default now(),
  error_message text,
  primary key (book_id, provider)
);

alter table public.book_reading_discovery_checks
  drop constraint if exists book_reading_discovery_checks_provider_check;
insert into public.book_reading_discovery_checks (
  book_id, provider, status, checked_at, error_message
)
select
  book_id, 'open-library', status, checked_at, error_message
from public.book_reading_discovery_checks
where provider = 'open-library-read'
on conflict (book_id, provider)
do update set
  status = excluded.status,
  checked_at = excluded.checked_at,
  error_message = excluded.error_message
where excluded.checked_at >= public.book_reading_discovery_checks.checked_at;

delete from public.book_reading_discovery_checks
where provider = 'open-library-read';
alter table public.book_reading_discovery_checks
  add constraint book_reading_discovery_checks_provider_check
  check (provider in (
    'open-library', 'internet-archive', 'google-books', 'gutenberg', 'wikisource'
  ));

insert into public.book_reading_sources (
  book_id, provider, url, access_type, verification_status, source_origin,
  exact_match, match_type
)
select
  books.id,
  case
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*books\.google\.com/books/?([?#].*)?$' then 'google-books'
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*openlibrary\.org/borrow/ia/[A-Za-z0-9._-]+/?([?#].*)?$' then 'open-library'
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*archive\.org/details/[A-Za-z0-9._-]+/?([?#].*)?$' then 'internet-archive'
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*gutenberg\.org/(ebooks/[0-9]+(\.html(\.(images|noimages))?)?|files/[0-9]+(/[^/?#]+)*/[^/?#]+\.html?|cache/epub/[0-9]+(/[^/?#]+)*/[^/?#]+\.html?)/?([?#].*)?$' then 'gutenberg'
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*en\.wikisource\.org/wiki/[^?#]+([?#].*)?$'
      and books.external_reading_url !~* '^https://([A-Za-z0-9-]+\.)*en\.wikisource\.org/wiki/(file|image):'
      and books.external_reading_url !~* '^https://([A-Za-z0-9-]+\.)*en\.wikisource\.org/wiki/special:(redirect/file|filepath)(/|[?#]|$)' then 'wikisource'
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*standardebooks\.org/ebooks/[^/]+/[^/]+/text/(single-page|parts)/?([?#].*)?$' then 'standard-ebooks'
  end,
  books.external_reading_url,
  case
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*books\.google\.com/books/?([?#].*)?$'
      and books.external_reading_mode = 'full' then 'online'
    when books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*books\.google\.com/books/?([?#].*)?$' then 'preview'
    else 'online'
  end,
  'unverified',
  'manual',
  false,
  'manual'
from public.books
where books.external_reading_url is not null
  and (
    books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*books\.google\.com/books/?([?#].*)?$'
    or books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*openlibrary\.org/borrow/ia/[A-Za-z0-9._-]+/?([?#].*)?$'
    or books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*archive\.org/details/[A-Za-z0-9._-]+/?([?#].*)?$'
    or books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*gutenberg\.org/(ebooks/[0-9]+(\.html(\.(images|noimages))?)?|files/[0-9]+(/[^/?#]+)*/[^/?#]+\.html?|cache/epub/[0-9]+(/[^/?#]+)*/[^/?#]+\.html?)/?([?#].*)?$'
    or (
      books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*en\.wikisource\.org/wiki/[^?#]+([?#].*)?$'
      and books.external_reading_url !~* '^https://([A-Za-z0-9-]+\.)*en\.wikisource\.org/wiki/(file|image):'
      and books.external_reading_url !~* '^https://([A-Za-z0-9-]+\.)*en\.wikisource\.org/wiki/special:(redirect/file|filepath)(/|[?#]|$)'
    )
    or books.external_reading_url ~ '^https://([A-Za-z0-9-]+\.)*standardebooks\.org/ebooks/[^/]+/[^/]+/text/(single-page|parts)/?([?#].*)?$'
  )
on conflict (book_id, url) do nothing;
