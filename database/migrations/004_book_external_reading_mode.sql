alter table public.books
  add column if not exists external_reading_mode text;
