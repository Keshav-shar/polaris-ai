-- Phase 10.11: a per-row change stamp, so GET /api/trees/:runId?since=<cursor> sends only the nodes that changed.
-- clock_timestamp(), not now(): a whole child set is written in one statement, and now() would give every later
-- statement of a long transaction the same stamp. Rows from before this migration take the migration's time.
alter table public.nodes
  add column updated_at timestamptz not null default clock_timestamp();

-- Stamped only when something a reader can SEE changed. upsert_nodes re-applies a redelivered message as an UPDATE
-- that changes nothing, and stamping that would resend unchanged nodes on every poll.
create function public.touch_node()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (new.topic, new.brief, new.depth, new.status, new.article_status, new.article_failure_reason)
     is distinct from (old.topic, old.brief, old.depth, old.status, old.article_status, old.article_failure_reason) then
    new.updated_at := clock_timestamp();
  else
    new.updated_at := old.updated_at;
  end if;
  return new;
end;
$$;

revoke all on function public.touch_node() from public, anon, authenticated;

create trigger nodes_touch
  before update on public.nodes
  for each row execute function public.touch_node();

-- The delta read: one run's rows changed after a moment.
create index nodes_run_updated_idx on public.nodes (run_id, updated_at);
