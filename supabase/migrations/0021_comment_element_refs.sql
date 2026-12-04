-- 0021_comment_element_refs.sql
-- A comment can point at elements of the board (RD-601): the ids of the
-- elements that were selected when it was written. Clicking the reference
-- scrolls the board to them; ids of deleted elements are just ignored.

alter table public.board_comments
  add column if not exists element_ids text[] not null default '{}';

alter table public.shared_board_comments
  add column if not exists element_ids text[] not null default '{}';

select pg_notify('pgrst', 'reload schema');
