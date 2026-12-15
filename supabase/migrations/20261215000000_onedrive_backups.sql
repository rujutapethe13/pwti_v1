create table if not exists public.backup_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null unique references public.workspaces(id) on delete cascade,
  connected_by uuid not null references auth.users(id) on delete cascade,
  onedrive_user_id text,
  onedrive_email text,
  refresh_token_encrypted text not null,
  status text not null default 'connected'
    check (status in ('connected', 'needs_reconnect')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.backup_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references public.workspaces(id) on delete cascade,
  started_by uuid references auth.users(id) on delete set null,
  trigger_type text not null check (trigger_type in ('manual', 'cron')),
  status text not null default 'running'
    check (status in ('running', 'success', 'partial', 'failed')),
  board_ids text[] not null default '{}',
  current_board_index integer not null default 0,
  folder_path text,
  onedrive_url text,
  retention_count integer not null default 14,
  error_details jsonb not null default '[]'::jsonb,
  started_at timestamptz not null default now(),
  completed_at timestamptz
);

create table if not exists public.backup_files (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.backup_runs(id) on delete cascade,
  workspace_id text not null references public.workspaces(id) on delete cascade,
  board_id text references public.boards(id) on delete set null,
  view_id text,
  file_type text not null check (file_type in ('summary', 'manifest', 'board', 'view')),
  file_path text not null,
  storage_path text,
  file_size bigint not null default 0,
  sha256 text,
  status text not null default 'pending'
    check (status in ('pending', 'success', 'failed', 'skipped')),
  error_details text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (run_id, file_path)
);

create index if not exists backup_connections_workspace_status_idx
  on public.backup_connections (workspace_id, status);
create index if not exists backup_runs_workspace_started_idx
  on public.backup_runs (workspace_id, started_at desc);
create index if not exists backup_runs_status_idx
  on public.backup_runs (status, started_at);
create index if not exists backup_files_run_status_idx
  on public.backup_files (run_id, status);
create index if not exists backup_files_workspace_created_idx
  on public.backup_files (workspace_id, created_at desc);

alter table public.backup_connections enable row level security;
alter table public.backup_runs enable row level security;
alter table public.backup_files enable row level security;

drop policy if exists backup_connections_admin_all on public.backup_connections;
create policy backup_connections_admin_all on public.backup_connections
  for all to authenticated
  using (public.can_manage_workspace_members(workspace_id))
  with check (public.can_manage_workspace_members(workspace_id));

drop policy if exists backup_runs_admin_all on public.backup_runs;
create policy backup_runs_admin_all on public.backup_runs
  for all to authenticated
  using (public.can_manage_workspace_members(workspace_id))
  with check (public.can_manage_workspace_members(workspace_id));

drop policy if exists backup_files_admin_all on public.backup_files;
create policy backup_files_admin_all on public.backup_files
  for all to authenticated
  using (public.can_manage_workspace_members(workspace_id))
  with check (public.can_manage_workspace_members(workspace_id));

grant select, insert, update, delete on public.backup_connections to authenticated;
grant select, insert, update, delete on public.backup_runs to authenticated;
grant select, insert, update, delete on public.backup_files to authenticated;
