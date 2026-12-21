-- Regions are a global navigation and authorization layer. Existing organization
-- boundaries remain intact; every existing workspace starts in one Default region.

create temp table _regions_hierarchy_migration_preflight on commit drop as
select
  (select count(*) from public.workspaces) as workspaces,
  (select count(*) from public.boards) as boards,
  (select count(*) from public.records) as records,
  (select count(*) from public.cell_values) as cell_values;

create table if not exists public.regions (
  id text primary key,
  name text not null,
  status text not null default 'active'
    check (status in ('active', 'archived')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists regions_name_lower_uidx
  on public.regions (lower(name));

create table if not exists public.region_members (
  region_id text not null references public.regions (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'admin' check (role = 'admin'),
  created_at timestamptz not null default now(),
  primary key (region_id, user_id)
);

create index if not exists region_members_user_id_idx
  on public.region_members (user_id, region_id);

insert into public.regions (id, name)
values ('region-default', 'Default')
on conflict (id) do nothing;

alter table public.workspaces
  add column if not exists region_id text,
  add column if not exists parent_workspace_id text
    references public.workspaces (id) on delete restrict;

update public.workspaces
   set region_id = 'region-default'
 where region_id is null;

alter table public.workspaces
  alter column region_id set default 'region-default',
  alter column region_id set not null;

alter table public.workspaces
  drop constraint if exists workspaces_region_id_fkey;
alter table public.workspaces
  add constraint workspaces_region_id_fkey
  foreign key (region_id) references public.regions (id) on delete restrict;

create index if not exists workspaces_region_id_idx
  on public.workspaces (region_id);
create index if not exists workspaces_parent_workspace_id_idx
  on public.workspaces (parent_workspace_id);

create or replace function public.can_manage_region(p_region_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
     and (
       public.is_super_admin()
       or exists (
         select 1
           from public.region_members rm
          where rm.region_id = p_region_id
            and rm.user_id = auth.uid()
            and rm.role = 'admin'
       )
     );
$$;

create or replace function public.can_view_workspace(p_workspace_id text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_kind public.workspace_kind;
  v_owner uuid;
  v_region text;
  v_org text;
begin
  if v_uid is null or p_workspace_id is null then
    return false;
  end if;

  select w.type, w.owner_id, w.region_id, w.organization_id
    into v_kind, v_owner, v_region, v_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null;

  if not found then
    return false;
  end if;

  if public.is_super_admin() then
    return true;
  end if;

  if v_kind <> 'personal' and v_owner = v_uid then
    return true;
  end if;

  -- Personal workspaces remain private even to a Region administrator.
  if v_kind = 'personal' then
    if v_owner = v_uid then
      return true;
    end if;
    return exists (
      select 1
        from public.workspace_personal_access a
       where a.workspace_id = p_workspace_id
         and a.user_id = v_uid
    );
  end if;

  if public.can_manage_region(v_region) then
    return true;
  end if;

  if public.current_role() = 'admin'
     and public.current_org_id() = v_org then
    return true;
  end if;

  return exists (
    select 1
      from public.workspace_members wm
     where wm.workspace_id = p_workspace_id
       and wm.user_id = v_uid
       and wm.can_view
  ) or exists (
    select 1
      from public.boards b
      left join public.client_board_access cba
        on cba.board_id = b.id
       and cba.user_id = v_uid
       and cba.can_view
      left join public.board_access_overrides o
        on o.board_id = b.id
       and o.user_id = v_uid
       and o.access = 'granted'
      left join public.board_admins ba
        on ba.workspace_id = b.workspace_id
       and ba.user_id = v_uid
       and ba.role in ('owner', 'admin')
      left join public.board_member_overrides bmo
        on bmo.board_id = b.id
       and bmo.user_id = v_uid
     where b.workspace_id = p_workspace_id
       and b.status is distinct from 'archived'
       and (
         cba.user_id is not null or o.user_id is not null
         or ba.user_id is not null or bmo.user_id is not null
       )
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
  v_uid uuid := auth.uid();
  v_kind public.workspace_kind;
  v_owner uuid;
  v_region text;
  v_org text;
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

  select w.type, w.owner_id, w.region_id, w.organization_id
    into v_kind, v_owner, v_region, v_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null;

  if not found then
    return false;
  end if;

  if public.is_super_admin() then
    return true;
  end if;

  if v_owner = v_uid then
    return true;
  end if;

  if v_kind = 'personal' then
    if v_owner = v_uid then
      return true;
    end if;
    return exists (
      select 1
        from public.workspace_personal_access a
       where a.workspace_id = p_workspace_id
         and a.user_id = v_uid
         and a.can_edit
    );
  end if;

  if public.can_manage_region(v_region) then
    return true;
  end if;

  if public.current_role() = 'admin'
     and public.current_org_id() = v_org then
    return true;
  end if;

  return exists (
    select 1
      from public.workspace_members wm
     where wm.workspace_id = p_workspace_id
       and wm.user_id = v_uid
       and wm.can_edit
  );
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
  v_region text;
  v_kind public.workspace_kind;
  v_org text;
begin
  if v_uid is null or p_workspace_id is null then
    return false;
  end if;

  select w.owner_id, w.region_id, w.type, w.organization_id
    into v_owner, v_region, v_kind, v_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null;

  if not found then
    return false;
  end if;

  if public.is_super_admin() or v_owner = v_uid then
    return true;
  end if;

  if v_kind <> 'personal' and public.can_manage_region(v_region) then
    return true;
  end if;

  if v_kind <> 'personal'
     and public.current_role() = 'admin'
     and public.current_org_id() = v_org then
    return true;
  end if;

  return exists (
    select 1
      from public.workspace_members wm
     where wm.workspace_id = p_workspace_id
       and wm.user_id = v_uid
       and (wm.role = 'admin' or wm.is_owner)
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
  v_owner uuid;
  v_region text;
  v_kind public.workspace_kind;
  v_org text;
begin
  if p_workspace_id is null then
    return false;
  end if;

  if public.is_service_role() then
    return true;
  end if;

  if v_uid is null then
    return false;
  end if;

  select w.owner_id, w.region_id, w.type, w.organization_id
    into v_owner, v_region, v_kind, v_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null;

  if not found then
    return false;
  end if;

  return public.is_super_admin()
      or v_owner = v_uid
      or (v_kind <> 'personal' and public.can_manage_region(v_region))
      or (
        v_kind <> 'personal'
        and public.current_role() = 'admin'
        and public.current_org_id() = v_org
      )
      or exists (
        select 1
          from public.workspace_members wm
         where wm.workspace_id = p_workspace_id
           and wm.user_id = v_uid
           and (wm.role = 'admin' or wm.is_owner)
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
  v_workspace_id text;
  v_region_id text;
  v_owner uuid;
  v_org text;
  v_workspace_kind public.workspace_kind;
  v_restricted boolean;
begin
  if v_uid is null or p_board_id is null then
    return false;
  end if;

  select b.workspace_id, w.region_id, w.owner_id, w.organization_id, w.type,
         coalesce(b.is_restricted, false)
    into v_workspace_id, v_region_id, v_owner, v_org, v_workspace_kind, v_restricted
    from public.boards b
    join public.workspaces w on w.id = b.workspace_id
   where b.id = p_board_id
     and b.status is distinct from 'archived'
     and w.deleted_at is null;

  if not found or not public.can_view_workspace(v_workspace_id) then
    return false;
  end if;

  if public.is_super_admin()
     or v_owner = v_uid
     or (v_workspace_kind <> 'personal' and public.can_manage_region(v_region_id))
     or (
       v_workspace_kind <> 'personal'
       and public.current_role() = 'admin'
       and public.current_org_id() = v_org
     ) then
    return true;
  end if;

  if not v_restricted then
    return true;
  end if;

  if exists (
    select 1 from public.board_admins ba
     where ba.workspace_id = v_workspace_id
       and ba.user_id = v_uid
       and ba.role in ('owner', 'admin')
  ) then
    return true;
  end if;

  if exists (
    select 1 from public.board_access_overrides o
     where o.board_id = p_board_id
       and o.user_id = v_uid
       and o.access = 'granted'
  ) then
    return true;
  end if;

  if exists (
    select 1 from public.board_access_overrides o
     where o.board_id = p_board_id
       and o.user_id = v_uid
       and o.access = 'revoked'
  ) then
    return false;
  end if;

  if exists (
    select 1 from public.board_member_overrides bmo
     where bmo.board_id = p_board_id
       and bmo.user_id = v_uid
       and bmo.access in ('owner', 'edit', 'view')
  ) then
    return true;
  end if;

  return exists (
    select 1
      from public.client_board_access cba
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
  v_workspace_id text;
  v_region_id text;
  v_owner uuid;
  v_workspace_kind public.workspace_kind;
begin
  if auth.uid() is null or p_board_id is null then
    return false;
  end if;

  select b.workspace_id, w.region_id, w.owner_id, w.type
    into v_workspace_id, v_region_id, v_owner, v_workspace_kind
    from public.boards b
    join public.workspaces w on w.id = b.workspace_id
   where b.id = p_board_id
     and b.status is distinct from 'archived'
     and w.deleted_at is null;

  if not found or not public.can_view_workspace(v_workspace_id) then
    return false;
  end if;

  if public.is_super_admin()
     or v_owner = auth.uid()
     or (v_workspace_kind <> 'personal' and public.can_manage_region(v_region_id)) then
    return true;
  end if;

  if public.current_role() in ('admin', 'staff') then
    return public.can_edit_workspace(v_workspace_id);
  end if;

  if exists (
    select 1 from public.board_admins ba
     where ba.workspace_id = v_workspace_id
       and ba.user_id = auth.uid()
       and ba.role in ('owner', 'admin')
  ) then
    return true;
  end if;

  return exists (
    select 1
      from public.client_board_access cba
     where cba.user_id = auth.uid()
       and cba.board_id = p_board_id
       and cba.can_view
  ) or exists (
    select 1 from public.board_member_overrides bmo
     where bmo.board_id = p_board_id
       and bmo.user_id = auth.uid()
       and bmo.access in ('owner', 'edit')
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
  v_workspace_id text;
begin
  if auth.uid() is null or p_board_id is null then
    return false;
  end if;

  select b.workspace_id into v_workspace_id
    from public.boards b
   where b.id = p_board_id;

  if not found then
    return false;
  end if;

  return public.can_delete_workspace(v_workspace_id)
      or public.can_edit_board(p_board_id);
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
  v_region text;
  v_kind public.workspace_kind;
  v_org text;
  v_role text;
  v_can_edit boolean;
  v_is_owner boolean;
begin
  if p_workspace_id is null or p_user_id is null then
    return null;
  end if;

  select w.owner_id, w.region_id, w.type, w.organization_id
    into v_owner, v_region, v_kind, v_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null;

  if not found then
    return null;
  end if;

  if public.is_super_admin_user(p_user_id) then
    return 'owner';
  end if;

  if v_owner = p_user_id then
    return 'owner';
  end if;

  if v_kind <> 'personal' and exists (
    select 1 from public.region_members rm
     where rm.region_id = v_region
       and rm.user_id = p_user_id
       and rm.role = 'admin'
  ) then
    return 'edit';
  end if;

  if v_kind <> 'personal' and exists (
    select 1 from public.organization_members om
     where om.organization_id = v_org
       and om.user_id = p_user_id
       and om.role = 'admin'
  ) then
    return 'edit';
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

create or replace function public.can_view_region(p_region_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_region_id is not null
     and (
       public.is_super_admin()
       or public.can_manage_region(p_region_id)
       or exists (
         select 1
           from public.workspaces w
          where w.region_id = p_region_id
            and w.deleted_at is null
            and public.can_view_workspace(w.id)
       )
     );
$$;

create or replace function public.get_my_regions()
returns table (
  id text,
  name text,
  status text,
  can_manage boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.name, r.status, public.can_manage_region(r.id)
    from public.regions r
   where public.can_view_region(r.id)
     and (r.status = 'active' or public.can_manage_region(r.id))
   order by (r.id = 'region-default') desc, lower(r.name);
$$;

drop function if exists public.get_my_region_tree();

create or replace function public.get_my_region_tree(p_region_id text default null)
returns table (
  region_id text,
  region_name text,
  region_status text,
  region_can_manage boolean,
  region_can_create boolean,
  workspace_id text,
  workspace_name text,
  workspace_slug text,
  organization_id text,
  parent_workspace_id text,
  workspace_can_manage boolean,
  board_id text,
  board_name text,
  board_slug text,
  board_is_restricted boolean,
  board_created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.id, r.name, r.status, public.can_manage_region(r.id),
         public.is_super_admin(),
         w.id, w.name, w.slug, w.organization_id, w.parent_workspace_id,
         public.can_manage_workspace_members(w.id),
         b.id, b.name, b.slug, coalesce(b.is_restricted, false), b.created_at
    from public.regions r
    left join public.workspaces w
      on w.region_id = r.id
     and (p_region_id is null or w.region_id = p_region_id)
     and w.deleted_at is null
     and public.can_view_workspace(w.id)
    left join public.boards b
      on b.workspace_id = w.id
     and b.status is distinct from 'archived'
     and public.can_view_board(b.id)
   where public.can_view_region(r.id)
     and (r.status = 'active' or public.can_manage_region(r.id))
   order by (r.id = 'region-default') desc, lower(r.name),
            w.parent_workspace_id nulls first, lower(w.name), lower(b.name);
$$;

create or replace function public.create_region(p_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text := 'region-' || gen_random_uuid()::text;
  v_name text := nullif(btrim(p_name), '');
begin
  if not public.is_super_admin() then
    raise exception 'regions: only the super admin can create a Region'
      using errcode = '42501';
  end if;
  if v_name is null or length(v_name) > 80 then
    raise exception 'regions: name must be between 1 and 80 characters'
      using errcode = '22023';
  end if;

  insert into public.regions (id, name, created_by)
  values (v_id, v_name, auth.uid());
  return v_id;
end
$$;

create or replace function public.rename_region(p_region_id text, p_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(btrim(p_name), '');
begin
  if not public.can_manage_region(p_region_id) then
    raise exception 'regions: permission denied'
      using errcode = '42501';
  end if;
  if v_name is null or length(v_name) > 80 then
    raise exception 'regions: name must be between 1 and 80 characters'
      using errcode = '22023';
  end if;

  update public.regions
     set name = v_name, updated_at = now()
   where id = p_region_id;
  if not found then
    raise exception 'regions: not found' using errcode = 'P0002';
  end if;
end
$$;

create or replace function public.archive_region(p_region_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_region(p_region_id) then
    raise exception 'regions: permission denied'
      using errcode = '42501';
  end if;
  if p_region_id = 'region-default' then
    raise exception 'regions: the Default Region cannot be archived'
      using errcode = '22023';
  end if;
  update public.regions
     set status = 'archived', updated_at = now()
   where id = p_region_id;
  if not found then
    raise exception 'regions: not found' using errcode = 'P0002';
  end if;
end
$$;

create or replace function public.delete_region(p_region_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_region(p_region_id) then
    raise exception 'regions: permission denied'
      using errcode = '42501';
  end if;
  if p_region_id = 'region-default' then
    raise exception 'regions: the Default Region cannot be deleted'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.workspaces w where w.region_id = p_region_id) then
    raise exception 'regions: move or delete all workspaces before deleting this Region'
      using errcode = '23503';
  end if;
  delete from public.regions where id = p_region_id;
  if not found then
    raise exception 'regions: not found' using errcode = 'P0002';
  end if;
end
$$;

create or replace function public.set_region_admin(
  p_region_id text,
  p_user_id uuid,
  p_is_admin boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_manage_region(p_region_id) then
    raise exception 'regions: permission denied'
      using errcode = '42501';
  end if;
  if p_user_id is null then
    raise exception 'regions: user is required' using errcode = '22023';
  end if;

  if p_is_admin then
    insert into public.region_members (region_id, user_id, role)
    values (p_region_id, p_user_id, 'admin')
    on conflict (region_id, user_id) do nothing;
  else
    if p_user_id = auth.uid() and not public.is_super_admin() then
      raise exception 'regions: a Region admin cannot remove their own access'
        using errcode = '42501';
    end if;
    delete from public.region_members
     where region_id = p_region_id and user_id = p_user_id;
  end if;
end
$$;

create or replace function public.set_region_admin_by_email(
  p_region_id text,
  p_email text,
  p_is_admin boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
begin
  if not public.can_manage_region(p_region_id) then
    raise exception 'regions: permission denied'
      using errcode = '42501';
  end if;
  select u.id into v_user_id
    from auth.users u
   where lower(u.email) = lower(btrim(p_email))
   limit 1;
  if not found then
    raise exception 'regions: no account found for that email'
      using errcode = '22023';
  end if;
  perform public.set_region_admin(p_region_id, v_user_id, p_is_admin);
end
$$;

create or replace function public.create_workspace_in_region(
  p_name text,
  p_region_id text,
  p_organization_id text default null,
  p_parent_workspace_id text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id text := 'ws-' || gen_random_uuid()::text;
  v_name text := nullif(btrim(p_name), '');
  v_region_status text;
  v_org_id text;
  v_parent_org text;
  v_slug text;
begin
   if not public.can_manage_region(p_region_id)
      and not (
        p_region_id = 'region-default'
        and public.current_role() = 'admin'
        and public.current_org_id() = coalesce(p_organization_id, public.current_org_id())
      ) then
    raise exception 'workspaces: permission denied'
      using errcode = '42501';
  end if;
  if v_name is null or length(v_name) > 120 then
    raise exception 'workspaces: name must be between 1 and 120 characters'
      using errcode = '22023';
  end if;

  select r.status into v_region_status
    from public.regions r where r.id = p_region_id;
  if not found or v_region_status <> 'active' then
    raise exception 'workspaces: Region is not active'
      using errcode = '22023';
  end if;

  if p_parent_workspace_id is not null then
    select w.organization_id into v_parent_org
      from public.workspaces w
     where w.id = p_parent_workspace_id
       and w.region_id = p_region_id
       and w.parent_workspace_id is null
       and w.deleted_at is null;
    if not found then
      raise exception 'workspaces: parent must be an active root Workspace in this Region'
        using errcode = '22023';
    end if;
    if p_organization_id is not null and p_organization_id <> v_parent_org then
      raise exception 'workspaces: a Sub-workspace must use its parent organization'
        using errcode = '22023';
    end if;
    v_org_id := v_parent_org;
  else
    v_org_id := p_organization_id;
    if v_org_id is null then
      select w.organization_id into v_org_id
        from public.workspaces w
       where w.region_id = p_region_id
         and w.deleted_at is null
       order by w.created_at
       limit 1;
    end if;
    if v_org_id is null then
      v_org_id := public.current_org_id();
    end if;
  end if;

  if v_org_id is null or not exists (
    select 1 from public.organizations o where o.id = v_org_id
  ) then
    raise exception 'workspaces: organization is required'
      using errcode = '22023';
  end if;

  v_slug := trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
  if v_slug = '' then
    v_slug := 'workspace';
  end if;
  v_slug := left(v_slug, 80) || '-' || left(replace(v_id, 'ws-', ''), 8);

  insert into public.workspaces (
    id, organization_id, region_id, parent_workspace_id, name, slug,
    description, status, type, created_by, owner_id, created_at, updated_at
  )
  values (
    v_id, v_org_id, p_region_id, p_parent_workspace_id, v_name, v_slug,
    '', 'active', 'standard', auth.uid(), auth.uid(), now(), now()
  );

  if auth.uid() is not null then
    insert into public.workspace_members
      (user_id, workspace_id, role, can_view, can_edit, is_owner)
    values
      (auth.uid(), v_id, 'admin', true, true, true)
    on conflict (user_id, workspace_id) do nothing;
  end if;

  return v_id;
end
$$;

create or replace function public.rename_workspace_in_region(
  p_workspace_id text,
  p_name text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(btrim(p_name), '');
begin
  if not public.can_manage_workspace_members(p_workspace_id) then
    raise exception 'workspaces: permission denied'
      using errcode = '42501';
  end if;
  if v_name is null or length(v_name) > 120 then
    raise exception 'workspaces: name must be between 1 and 120 characters'
      using errcode = '22023';
  end if;
  update public.workspaces
     set name = v_name, updated_at = now()
   where id = p_workspace_id
     and deleted_at is null;
  if not found then
    raise exception 'workspaces: not found' using errcode = 'P0002';
  end if;
end
$$;

create or replace function public.move_workspace_to_region(
  p_workspace_id text,
  p_region_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source_region text;
  v_target_status text;
  v_parent text;
  v_children text[];
begin
  select w.region_id, w.parent_workspace_id
    into v_source_region, v_parent
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null
   for update;
  if not found then
    raise exception 'workspaces: not found' using errcode = 'P0002';
  end if;
  if v_parent is not null then
    raise exception 'workspaces: move the parent Workspace to move its Sub-workspaces'
      using errcode = '22023';
  end if;
  if not public.can_manage_region(v_source_region)
     or not public.can_manage_region(p_region_id) then
    raise exception 'workspaces: permission denied for source or destination Region'
      using errcode = '42501';
  end if;
  select r.status into v_target_status
    from public.regions r where r.id = p_region_id;
  if not found or v_target_status <> 'active' then
    raise exception 'workspaces: destination Region is not active'
      using errcode = '22023';
  end if;

  select coalesce(array_agg(w.id), '{}'::text[])
    into v_children
    from public.workspaces w
   where w.parent_workspace_id = p_workspace_id;

  update public.workspaces
     set parent_workspace_id = null
   where parent_workspace_id = p_workspace_id;
  update public.workspaces
     set region_id = p_region_id, updated_at = now()
   where id = p_workspace_id;
  update public.workspaces
     set region_id = p_region_id, updated_at = now()
   where id = any(v_children);
  update public.workspaces
     set parent_workspace_id = p_workspace_id, updated_at = now()
   where id = any(v_children);
end
$$;

create or replace function public.move_board_to_workspace(
  p_board_id text,
  p_workspace_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source_workspace text;
  v_source_region text;
  v_target_region text;
  v_target_org text;
  v_source_org text;
  v_table text;
  v_has_workspace_id boolean;
  v_has_organization_id boolean;
  v_has_board_id boolean;
begin
  select b.workspace_id, w.region_id, w.organization_id
    into v_source_workspace, v_source_region, v_source_org
    from public.boards b
    join public.workspaces w on w.id = b.workspace_id
   where b.id = p_board_id
     and b.status is distinct from 'archived'
   for update of b;
  if not found then
    raise exception 'boards: not found' using errcode = 'P0002';
  end if;

  select w.region_id, w.organization_id
    into v_target_region, v_target_org
    from public.workspaces w
   where w.id = p_workspace_id
     and w.deleted_at is null
     and w.status = 'active'
   for update;
  if not found then
    raise exception 'workspaces: destination not found or inactive'
      using errcode = 'P0002';
  end if;

  if not public.can_manage_workspace_members(v_source_workspace)
     or not public.can_manage_workspace_members(p_workspace_id) then
    raise exception 'boards: permission denied for source or destination Workspace'
      using errcode = '42501';
  end if;

  update public.boards
     set workspace_id = p_workspace_id,
         organization_id = v_target_org,
         updated_at = now()
   where id = p_board_id;

  foreach v_table in array array[
    'groups', 'columns', 'records', 'cell_values', 'views',
    'column_dependencies', 'permissions', 'search_index',
    'relationships', 'derived_values', 'dependency_graph_edges',
    'comments', 'attachments', 'connected_boards', 'mirror_fields',
    'automations', 'automation_actions', 'automation_runs',
    'client_board_access', 'board_member_overrides', 'board_access_overrides',
    'board_access_requests', 'activity_logs', 'notifications', 'webhooks', 'api_keys'
  ] loop
    if to_regclass('public.' || quote_ident(v_table)) is null then
      continue;
    end if;

    select exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = v_table
         and column_name = 'workspace_id'
    ), exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = v_table
         and column_name = 'organization_id'
    ), exists (
      select 1 from information_schema.columns
       where table_schema = 'public'
         and table_name = v_table
         and column_name = 'board_id'
    )
      into v_has_workspace_id, v_has_organization_id, v_has_board_id;

    if v_has_workspace_id and v_has_board_id then
      if v_has_organization_id then
        execute format(
          'update public.%I set workspace_id = $1, organization_id = $2 where board_id = $3',
          v_table
        ) using p_workspace_id, v_target_org, p_board_id;
      else
        execute format(
          'update public.%I set workspace_id = $1 where board_id = $2',
          v_table
        ) using p_workspace_id, p_board_id;
      end if;
    end if;
  end loop;
end
$$;

create or replace function public.search_region_items(
  p_query text,
  p_region_id text,
  p_all_regions boolean default false
)
returns table (
  item_type text,
  item_id text,
  title text,
  snippet text,
  region_id text,
  region_name text,
  workspace_id text,
  workspace_name text,
  board_slug text
)
language sql
stable
security definer
set search_path = ''
as $$
  with q as (
    select left(btrim(coalesce(p_query, '')), 120) as term
  ),
  allowed_regions as (
    select r.id, r.name
      from public.regions r, q
     where q.term <> ''
       and public.can_view_region(r.id)
       and (p_all_regions or r.id = p_region_id)
  ),
  matches as (
    select 'workspace'::text as item_type, w.id as item_id, w.name as title,
           ''::text as snippet, r.id as region_id, r.name as region_name,
           w.id as workspace_id, w.name as workspace_name, null::text as board_slug
      from allowed_regions r
      join public.workspaces w on w.region_id = r.id
      cross join q
     where w.deleted_at is null
       and public.can_view_workspace(w.id)
       and w.name ilike '%' || q.term || '%'
    union all
    select 'board', b.id, b.name, '', r.id, r.name, w.id, w.name, b.slug
      from allowed_regions r
      join public.workspaces w on w.region_id = r.id
      join public.boards b on b.workspace_id = w.id
      cross join q
     where w.deleted_at is null
       and b.status is distinct from 'archived'
       and public.can_view_board(b.id)
       and b.name ilike '%' || q.term || '%'
    union all
    select 'record', s.record_id, r.title, left(s.content, 180),
           rg.id, rg.name, w.id, w.name, b.slug
      from allowed_regions rg
      join public.workspaces w on w.region_id = rg.id
      join public.boards b on b.workspace_id = w.id
      join public.search_index s on s.board_id = b.id
      join public.records r on r.id = s.record_id
      cross join q
     where w.deleted_at is null
       and b.status is distinct from 'archived'
       and public.can_view_board(b.id)
       and s.content ilike '%' || q.term || '%'
  )
  select m.item_type, m.item_id, m.title, m.snippet, m.region_id,
         m.region_name, m.workspace_id, m.workspace_name, m.board_slug
    from matches m
   order by lower(m.title)
   limit 100;
$$;

alter table public.regions enable row level security;
drop policy if exists regions_select_accessible on public.regions;
create policy regions_select_accessible on public.regions
  for select using (public.is_service_role() or public.can_view_region(id));
drop policy if exists regions_insert_super_admin on public.regions;
create policy regions_insert_super_admin on public.regions
  for insert with check (public.is_super_admin());
drop policy if exists regions_update_admin on public.regions;
create policy regions_update_admin on public.regions
  for update using (public.can_manage_region(id))
  with check (
    public.can_manage_region(id)
    and (id <> 'region-default' or status = 'active')
  );
drop policy if exists regions_delete_empty_admin on public.regions;
create policy regions_delete_empty_admin on public.regions
  for delete using (
    public.can_manage_region(id)
    and id <> 'region-default'
    and not exists (select 1 from public.workspaces w where w.region_id = id)
  );

alter table public.region_members enable row level security;
drop policy if exists region_members_select_scoped on public.region_members;
create policy region_members_select_scoped on public.region_members
  for select using (
    public.is_service_role()
    or user_id = auth.uid()
    or public.can_manage_region(region_id)
  );
drop policy if exists region_members_insert_admin on public.region_members;
create policy region_members_insert_admin on public.region_members
  for insert with check (public.can_manage_region(region_id));
drop policy if exists region_members_update_admin on public.region_members;
create policy region_members_update_admin on public.region_members
  for update using (public.can_manage_region(region_id))
  with check (public.can_manage_region(region_id));
drop policy if exists region_members_delete_admin on public.region_members;
create policy region_members_delete_admin on public.region_members
  for delete using (public.can_manage_region(region_id));

drop policy if exists workspaces_select_visible on public.workspaces;
create policy workspaces_select_visible on public.workspaces
  for select using (public.is_service_role() or public.can_view_workspace(id));
drop policy if exists workspaces_insert_admin on public.workspaces;
create policy workspaces_insert_admin on public.workspaces
  for insert with check (public.can_manage_region(region_id));
drop policy if exists workspaces_update_admin on public.workspaces;
create policy workspaces_update_admin on public.workspaces
  for update using (public.can_manage_region(region_id))
  with check (public.can_manage_region(region_id));
drop policy if exists workspaces_delete_admin on public.workspaces;
create policy workspaces_delete_admin on public.workspaces
  for delete using (public.is_service_role() or public.can_delete_workspace(id));

drop policy if exists boards_select_visible on public.boards;
create policy boards_select_visible on public.boards
  for select using (
    public.is_service_role()
    or public.is_super_admin()
    or (
      public.current_role() in ('admin', 'staff')
      and public.can_view_board(id)
    )
  );
drop policy if exists boards_insert_internal on public.boards;
create policy boards_insert_internal on public.boards
  for insert with check (public.can_edit_workspace(workspace_id));
drop policy if exists boards_update_internal on public.boards;
create policy boards_update_internal on public.boards
  for update using (public.can_edit_workspace(workspace_id))
  with check (public.can_edit_workspace(workspace_id));
drop policy if exists boards_delete_internal on public.boards;
create policy boards_delete_internal on public.boards
  for delete using (public.is_service_role() or public.can_delete_board(id));

drop policy if exists region_scope_guard on public.workspaces;
create policy region_scope_guard on public.workspaces
  as restrictive for all
  using (public.is_service_role() or public.can_view_workspace(id))
  with check (public.is_service_role() or public.can_manage_region(region_id));

drop policy if exists region_scope_guard on public.boards;
create policy region_scope_guard on public.boards
  as restrictive for all
  using (public.is_service_role() or public.can_view_board(id))
  with check (public.is_service_role() or public.can_edit_workspace(workspace_id));

-- A restrictive guard complements legacy permissive policies. It prevents an
-- old org-role policy from bypassing the Region/workspace visibility helpers.
create table if not exists public.regions_rls_restore_state (
  table_name text primary key,
  row_security_was_enabled boolean not null
);
revoke all on public.regions_rls_restore_state from public, anon, authenticated, service_role;

insert into public.regions_rls_restore_state (table_name, row_security_was_enabled)
select c.relname, c.relrowsecurity
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind in ('r', 'p')
   and not c.relrowsecurity
   and exists (
     select 1 from information_schema.columns col
      where col.table_schema = 'public'
        and col.table_name = c.relname
        and col.column_name = 'workspace_id'
   )
on conflict (table_name) do nothing;

do $$
declare
  v_table text;
  v_has_board_id boolean;
  v_scope text;
begin
  for v_table in
    select c.table_name
      from information_schema.columns c
      join pg_class t on t.relname = c.table_name
      join pg_namespace n on n.oid = t.relnamespace
     where c.table_schema = 'public'
       and c.column_name = 'workspace_id'
       and c.table_name not in ('workspaces', 'boards')
       and n.nspname = 'public'
       and t.relkind in ('r', 'p')
     group by c.table_name
  loop
    select exists (
      select 1 from information_schema.columns c
       where c.table_schema = 'public'
         and c.table_name = v_table
         and c.column_name = 'board_id'
    ) into v_has_board_id;

    if v_has_board_id then
      v_scope := 'public.is_service_role() or public.is_super_admin() or public.can_view_board(board_id::text)';
      execute format(
        'drop policy if exists region_scope_guard on public.%I',
        v_table
      );
      execute format('alter table public.%I enable row level security', v_table);
      execute format(
        'create policy region_scope_guard on public.%I as restrictive for all using (%s) with check (%s)',
        v_table, v_scope, v_scope
      );
    else
      v_scope := 'public.is_service_role() or public.is_super_admin() or public.can_view_workspace(workspace_id)';
      execute format(
        'drop policy if exists region_scope_guard on public.%I',
        v_table
      );
      execute format('alter table public.%I enable row level security', v_table);
      execute format(
        'create policy region_scope_guard on public.%I as restrictive for all using (%s) with check (%s)',
        v_table, v_scope, v_scope
      );
    end if;
  end loop;
end
$$;

create or replace function public.guard_workspace_region_hierarchy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_parent_org text;
  v_parent_region text;
  v_parent_parent text;
begin
  if tg_op = 'UPDATE'
     and old.deleted_at is null
     and new.deleted_at is not null
     and exists (
       select 1 from public.workspaces child
        where child.parent_workspace_id = new.id
          and child.deleted_at is null
     ) then
    raise exception 'workspaces: move or delete sub-workspaces before deleting the parent'
      using errcode = '23514';
  end if;

  if new.region_id is null or not exists (
    select 1 from public.regions r where r.id = new.region_id
  ) then
    raise exception 'workspaces: valid Region is required'
      using errcode = '23503';
  end if;

  if new.parent_workspace_id is null then
    if exists (
      select 1 from public.workspaces child
       where child.parent_workspace_id = new.id
         and child.id <> new.id
    ) and tg_op = 'UPDATE' then
      raise exception 'workspaces: a Workspace with sub-workspaces cannot become a sub-workspace'
        using errcode = '23514';
    end if;
    return new;
  end if;

  if new.parent_workspace_id = new.id then
    raise exception 'workspaces: a Workspace cannot parent itself'
      using errcode = '23514';
  end if;

  select w.organization_id, w.region_id, w.parent_workspace_id
    into v_parent_org, v_parent_region, v_parent_parent
    from public.workspaces w
   where w.id = new.parent_workspace_id
     and w.deleted_at is null;
  if not found
     or v_parent_parent is not null
     or v_parent_region is distinct from new.region_id
     or v_parent_org is distinct from new.organization_id then
    raise exception 'workspaces: sub-workspaces must have an active root parent in the same Region and Organization'
      using errcode = '23514';
  end if;
  return new;
end
$$;

drop trigger if exists workspaces_region_hierarchy_guard on public.workspaces;
create trigger workspaces_region_hierarchy_guard
  before insert or update of region_id, parent_workspace_id, organization_id, deleted_at
  on public.workspaces
  for each row execute function public.guard_workspace_region_hierarchy();

revoke all on function public.can_manage_region(text) from public;
revoke all on function public.can_view_region(text) from public;
revoke all on function public.get_my_regions() from public, anon;
revoke all on function public.get_my_region_tree(text) from public, anon;
revoke all on function public.create_region(text) from public, anon;
revoke all on function public.rename_region(text, text) from public, anon;
revoke all on function public.archive_region(text) from public, anon;
revoke all on function public.delete_region(text) from public, anon;
revoke all on function public.set_region_admin(text, uuid, boolean) from public, anon;
revoke all on function public.set_region_admin_by_email(text, text, boolean) from public, anon;
revoke all on function public.create_workspace_in_region(text, text, text, text) from public, anon;
revoke all on function public.rename_workspace_in_region(text, text) from public, anon;
revoke all on function public.move_workspace_to_region(text, text) from public, anon;
revoke all on function public.move_board_to_workspace(text, text) from public, anon;
revoke all on function public.search_region_items(text, text, boolean) from public, anon;

grant execute on function public.can_manage_region(text) to authenticated, service_role;
grant execute on function public.can_view_region(text) to authenticated, service_role;
grant execute on function public.get_my_regions() to authenticated, service_role;
grant execute on function public.get_my_region_tree(text) to authenticated, service_role;
grant execute on function public.create_region(text) to authenticated;
grant execute on function public.rename_region(text, text) to authenticated;
grant execute on function public.archive_region(text) to authenticated;
grant execute on function public.delete_region(text) to authenticated;
grant execute on function public.set_region_admin(text, uuid, boolean) to authenticated;
grant execute on function public.set_region_admin_by_email(text, text, boolean) to authenticated;
grant execute on function public.create_workspace_in_region(text, text, text, text) to authenticated;
grant execute on function public.rename_workspace_in_region(text, text) to authenticated;
grant execute on function public.move_workspace_to_region(text, text) to authenticated;
grant execute on function public.move_board_to_workspace(text, text) to authenticated;
grant execute on function public.search_region_items(text, text, boolean) to authenticated;

grant select, insert, update, delete on public.regions to authenticated;
grant select, insert, update, delete on public.region_members to authenticated;

do $$
declare
  v_before record;
  v_after record;
begin
  select * into v_before from _regions_hierarchy_migration_preflight;
  select
    (select count(*) from public.workspaces) as workspaces,
    (select count(*) from public.boards) as boards,
    (select count(*) from public.records) as records,
    (select count(*) from public.cell_values) as cell_values
    into v_after;

  if v_before.workspaces <> v_after.workspaces
     or v_before.boards <> v_after.boards
     or v_before.records <> v_after.records
     or v_before.cell_values <> v_after.cell_values then
    raise exception 'regions migration changed existing workspace or board data counts';
  end if;
  if exists (
    select 1 from public.workspaces where region_id <> 'region-default'
  ) then
    raise exception 'regions migration did not assign every existing workspace to Default';
  end if;

  raise notice 'regions: all existing workspaces assigned to Default without changing their IDs or data';
  raise notice 'regions migration row counts verified: % workspaces, % boards, % records, % cells',
    v_after.workspaces, v_after.boards, v_after.records, v_after.cell_values;
  raise notice 'regions: scoped workspace/board access, one-level nesting, move and search RPCs are in place';
end
$$;
