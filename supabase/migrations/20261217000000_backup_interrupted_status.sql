-- Mark in-flight backup runs that no longer have an active client (closed tab,
-- refresh, or server timeout) as `interrupted` so they can be resumed, and add a
-- heartbeat column so staleness is measured against real progress rather than
-- started_at alone.
--
-- Safe to run once in the Supabase SQL editor.

alter table public.backup_runs
  drop constraint if exists backup_runs_status_check,
  add constraint backup_runs_status_check
    check (status in ('running', 'success', 'partial', 'failed', 'interrupted'));

alter table public.backup_runs
  add column if not exists heartbeat_at timestamptz;

update public.backup_runs
  set heartbeat_at = started_at
  where heartbeat_at is null;

create index if not exists backup_runs_status_heartbeat_idx
  on public.backup_runs (status, heartbeat_at);

do $$
declare
  v_count integer;
begin
  select count(*) into v_count
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'backup_runs'
    and column_name = 'heartbeat_at';

  if v_count = 1 then
    raise notice 'backup_runs: interrupted status added; heartbeat_at column present';
  else
    raise warning 'backup_runs: heartbeat_at column was not added';
  end if;
end;
$$;
