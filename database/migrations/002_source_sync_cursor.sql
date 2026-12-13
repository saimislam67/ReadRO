alter table public.sources
  add column if not exists sync_cursor text;
