-- Roll back Region metadata and authorization while preserving all workspaces,
-- boards, and their data. Region grouping and Region-admin assignments are removed.

drop trigger if exists workspaces_region_hierarchy_guard on public.workspaces;
drop function if exists public.guard_workspace_region_hierarchy();

drop function if exists public.get_my_region_tree();
drop function if exists public.get_my_regions();
drop function if exists public.search_region_items(text, text, boolean);
drop function if exists public.move_board_to_workspace(text, text);
drop function if exists public.move_workspace_to_region(text, text);
drop function if exists public.create_workspace_in_region(text, text, text, text);
drop function if exists public.rename_workspace_in_region(text, text);
drop function if exists public.set_region_admin_by_email(text, text, boolean);
drop function if exists public.set_region_admin(text, uuid, boolean);
drop function if exists public.delete_region(text);
drop function if exists public.archive_region(text);
drop function if exists public.rename_region(text, text);
drop function if exists public.create_region(text);

create or replace function public.can_view_workspace(p_workspace_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_kind  public.workspace_kind;
  v_owner uuid;
  v_org   text;
begin
  if v_uid is null or p_workspace_id is null then
    return false;
  end if;

  if public.is_super_admin() then
    return exists (
      select 1 from public.workspaces w
       where w.id = p_workspace_id and w.deleted_at is null
    );
  end if;

  select w.type, w.owner_id, w.organization_id
    into v_kind, v_owner, v_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null;
  if not found then
    return false;
  end if;

  if v_kind = 'personal' then
    if v_owner = v_uid then
      return true;
    end if;
    return exists (
      select 1 from public.workspace_personal_access a
       where a.workspace_id = p_workspace_id and a.user_id = v_uid
    );
  end if;

  if public.current_role() = 'admin' then
    return v_org is not null and v_org = public.current_org_id();
  end if;

  return exists (
    select 1 from public.workspace_members wm
     where wm.workspace_id = p_workspace_id
       and wm.user_id = v_uid
       and wm.can_view
  );
end
$$;

create or replace function public.can_edit_workspace(p_workspace_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_kind  public.workspace_kind;
  v_owner uuid;
  v_org   text;
begin
  if v_uid is null or p_workspace_id is null then
    return false;
  end if;
  if public.is_service_role() then
    return exists (
      select 1 from public.workspaces w
       where w.id = p_workspace_id and w.deleted_at is null
    );
  end if;
  if public.is_super_admin() then
    return exists (
      select 1 from public.workspaces w
       where w.id = p_workspace_id and w.deleted_at is null
    );
  end if;

  select w.type, w.owner_id, w.organization_id
    into v_kind, v_owner, v_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null;
  if not found then
    return false;
  end if;

  if v_kind = 'personal' then
    if v_owner = v_uid then
      return true;
    end if;
    return exists (
      select 1 from public.workspace_personal_access a
       where a.workspace_id = p_workspace_id
         and a.user_id = v_uid
         and a.can_edit
    );
  end if;

  if public.current_role() = 'admin' then
    return v_org is not null and v_org = public.current_org_id();
  end if;
  if public.current_role() = 'staff' then
    return exists (
      select 1 from public.workspace_members wm
       where wm.workspace_id = p_workspace_id
         and wm.user_id = v_uid
         and wm.can_edit
    );
  end if;
  return false;
end
$$;

create or replace function public.can_manage_workspace_members(p_workspace_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_owner uuid;
  v_org text;
begin
  if v_uid is null or p_workspace_id is null then
    return false;
  end if;
  select w.owner_id, w.organization_id into v_owner, v_org
    from public.workspaces w where w.id = p_workspace_id;

  if v_owner = v_uid or public.is_super_admin() then
    return true;
  end if;
  if public.current_role() = 'admin' then
    return v_org is not null and v_org = public.current_org_id();
  end if;
  return exists (
    select 1 from public.workspace_members wm
     where wm.workspace_id = p_workspace_id
       and wm.user_id = v_uid
       and wm.role = 'admin'
  );
end
$$;

create or replace function public.can_delete_workspace(p_workspace_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or p_workspace_id is null then
    return false;
  end if;
  if public.is_service_role() or public.is_super_admin() then
    return true;
  end if;
  return exists (
    select 1 from public.workspaces w
     where w.id = p_workspace_id
       and (
         w.owner_id = v_uid
         or public.current_role() = 'admin'
         or exists (
           select 1 from public.workspace_members wm
            where wm.workspace_id = w.id
              and wm.user_id = v_uid
              and lower(wm.role) = 'admin'
         )
       )
  );
end
$$;

create or replace function public.can_view_board(p_board_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws text;
begin
  if v_uid is null or p_board_id is null then
    return false;
  end if;
  select b.workspace_id into v_ws
    from public.boards b where b.id = p_board_id;
  if not found then
    return false;
  end if;
  if public.is_super_admin() then
    return true;
  end if;
  if public.current_role() = 'admin' then
    return public.can_view_workspace(v_ws);
  end if;
  if public.current_role() = 'staff' then
    if not public.can_view_workspace(v_ws) then
      return false;
    end if;
    return not exists (
      select 1 from public.board_access_overrides o
       where o.board_id = p_board_id
         and o.user_id = v_uid
         and o.access = 'revoked'
    );
  end if;
  if not public.can_view_workspace(v_ws) then
    return false;
  end if;
  return exists (
    select 1 from public.client_board_access cba
     where cba.user_id = v_uid
       and cba.board_id = p_board_id
       and cba.can_view
  );
end
$$;

create or replace function public.can_edit_board(p_board_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws text;
begin
  if v_uid is null or p_board_id is null then
    return false;
  end if;
  select b.workspace_id into v_ws
    from public.boards b where b.id = p_board_id;
  if not found then
    return false;
  end if;
  if public.is_super_admin() then
    return true;
  end if;
  if public.current_role() = 'admin' then
    return public.can_view_workspace(v_ws);
  end if;
  if public.current_role() = 'staff' then
    return public.can_edit_workspace(v_ws);
  end if;
  return exists (
    select 1 from public.client_board_access cba
     where cba.user_id = v_uid
       and cba.board_id = p_board_id
       and cba.can_view
  );
end
$$;

create or replace function public.can_delete_board(p_board_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_ws text;
begin
  if v_uid is null or p_board_id is null then
    return false;
  end if;
  if public.is_service_role() or public.is_super_admin() then
    return true;
  end if;
  select b.workspace_id into v_ws
    from public.boards b where b.id = p_board_id;
  if not found then
    return false;
  end if;
  if public.can_delete_workspace(v_ws) then
    return true;
  end if;
  return public.can_edit_board(p_board_id);
end
$$;

create or replace function public.resolve_workspace_access(p_workspace_id text, p_user_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_owner uuid;
  v_role text;
  v_can_edit boolean;
  v_is_owner boolean;
begin
  if p_workspace_id is null or p_user_id is null then
    return null;
  end if;
  select w.owner_id into v_owner
    from public.workspaces w where w.id = p_workspace_id;
  if not found then
    return null;
  end if;
  if public.is_super_admin_user(p_user_id) then
    return 'owner';
  end if;
  if v_owner = p_user_id then
    return 'owner';
  end if;
  select wm.role::text, wm.can_edit, wm.is_owner
    into v_role, v_can_edit, v_is_owner
    from public.workspace_members wm
   where wm.workspace_id = p_workspace_id
     and wm.user_id = p_user_id;
  if not found then
    return null;
  end if;
  if v_is_owner then
    return 'owner';
  end if;
  if v_role = 'admin' or v_role = 'staff' or v_can_edit then
    return 'edit';
  end if;
  return 'view';
end
$$;

drop policy if exists workspaces_select_visible on public.workspaces;
create policy workspaces_select_visible on public.workspaces
  for select using (public.is_service_role() or public.can_view_workspace(id));
drop policy if exists workspaces_insert_admin on public.workspaces;
create policy workspaces_insert_admin on public.workspaces
  for insert with check (
    public.is_service_role() or public.is_super_admin() or public.current_role() = 'admin'
  );
drop policy if exists workspaces_update_admin on public.workspaces;
create policy workspaces_update_admin on public.workspaces
  for update using (
    public.is_service_role() or public.is_super_admin() or public.current_role() = 'admin'
  )
  with check (
    public.is_service_role() or public.is_super_admin() or public.current_role() = 'admin'
  );
drop policy if exists workspaces_delete_admin on public.workspaces;
create policy workspaces_delete_admin on public.workspaces
  for delete using (
    public.is_service_role() or public.can_delete_workspace(id)
  );

drop policy if exists boards_select_visible on public.boards;
create policy boards_select_visible on public.boards
  for select using (
    public.is_service_role()
    or public.is_super_admin()
    or public.current_role() in ('admin', 'staff')
  );
drop policy if exists boards_insert_internal on public.boards;
create policy boards_insert_internal on public.boards
  for insert with check (
    public.is_service_role() or public.is_super_admin() or public.current_role() = 'admin'
  );
drop policy if exists boards_update_internal on public.boards;
create policy boards_update_internal on public.boards
  for update using (
    public.is_service_role() or public.is_super_admin() or public.current_role() = 'admin'
  )
  with check (
    public.is_service_role() or public.is_super_admin() or public.current_role() = 'admin'
  );
drop policy if exists boards_delete_internal on public.boards;
create policy boards_delete_internal on public.boards
  for delete using (
    public.is_service_role() or public.can_delete_board(id)
  );

drop policy if exists region_scope_guard on public.workspaces;
drop policy if exists region_scope_guard on public.boards;

drop policy if exists regions_select_accessible on public.regions;
drop policy if exists regions_insert_super_admin on public.regions;
drop policy if exists regions_update_admin on public.regions;
drop policy if exists regions_delete_empty_admin on public.regions;
drop policy if exists region_members_select_scoped on public.region_members;
drop policy if exists region_members_insert_admin on public.region_members;
drop policy if exists region_members_update_admin on public.region_members;
drop policy if exists region_members_delete_admin on public.region_members;

do $$
declare
  v_row record;
begin
  for v_row in
    select table_name, row_security_was_enabled
      from public.regions_rls_restore_state
  loop
    execute format(
      'drop policy if exists region_scope_guard on public.%I',
      v_row.table_name
    );
    if not v_row.row_security_was_enabled then
      execute format(
        'alter table public.%I disable row level security',
        v_row.table_name
      );
    end if;
  end loop;
end
$$;

revoke all on function public.can_manage_region(text) from public, anon, authenticated, service_role;
revoke all on function public.can_view_region(text) from public, anon, authenticated, service_role;
drop function if exists public.can_view_region(text);
drop function if exists public.can_manage_region(text);

alter table public.workspaces drop column if exists parent_workspace_id;
alter table public.workspaces drop column if exists region_id;

drop table if exists public.region_members;
drop table if exists public.regions;
drop table if exists public.regions_rls_restore_state;

do $$
begin
  raise notice 'regions rollback: Region grouping and Region-admin assignments removed; workspace and board contents preserved';
end
$$;
