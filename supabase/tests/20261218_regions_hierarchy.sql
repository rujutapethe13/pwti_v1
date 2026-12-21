-- Run immediately after applying 20261218000000_regions_hierarchy.sql on a
-- non-production database copy. All fixtures are rolled back.
begin;

do $$
declare
  v_admin uuid;
  v_member uuid;
  v_org_source text;
  v_org_target text;
  v_region text := 'region-test-' || gen_random_uuid()::text;
  v_other_region text := 'region-test-other-' || gen_random_uuid()::text;
  v_root text := gen_random_uuid()::text;
  v_sub text := gen_random_uuid()::text;
  v_foreign text := gen_random_uuid()::text;
  v_target text := gen_random_uuid()::text;
  v_board text := gen_random_uuid()::text;
  v_record text := gen_random_uuid()::text;
  v_column text := gen_random_uuid()::text;
  v_cell text := gen_random_uuid()::text;
  v_name text := 'Region fixture ' || gen_random_uuid()::text;
begin
  if exists (
    select 1 from public.workspaces where region_id <> 'region-default'
  ) then
    raise exception 'Run this test immediately after migration on a fresh copy; non-Default workspaces already exist';
  end if;

  select u.id into v_admin
    from auth.users u
   where not public.is_super_admin_user(u.id)
   order by u.created_at
   limit 1;
  select u.id into v_member
    from auth.users u
   where not public.is_super_admin_user(u.id)
     and u.id <> v_admin
   order by u.created_at
   limit 1;
  select id into v_org_source from public.organizations order by id limit 1;

  if v_admin is null or v_member is null or v_org_source is null then
    raise exception 'Test copy needs two non-super-admin users and one Organization';
  end if;

  v_org_target := 'org-region-test-' || gen_random_uuid()::text;
  insert into public.organizations (id, name, status, plan)
  values (v_org_target, v_name, 'active', 'starter');

  insert into public.regions (id, name)
  values (v_region, v_name), (v_other_region, v_name || ' Other');

  insert into public.region_members (region_id, user_id, role)
  values
    (v_region, v_admin, 'admin'),
    (v_other_region, v_admin, 'admin'),
    ('region-default', v_admin, 'admin');

  insert into public.workspaces
    (id, organization_id, region_id, name, slug, owner_id, created_by)
  values
    (v_root, v_org_source, v_region, 'Region root', 'region-root-' || replace(v_root, 'ws-region-test-', ''), null, null),
    (v_foreign, v_org_source, v_other_region, 'Other region', 'region-other-' || replace(v_foreign, 'ws-region-foreign-', ''), null, null),
    (v_target, v_org_target, 'region-default', 'Move target', 'region-target-' || replace(v_target, 'ws-region-target-', ''), null, null);

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', v_admin::text, true);

  insert into public.workspaces
    (id, organization_id, region_id, parent_workspace_id, name, slug, owner_id, created_by)
  values
    (v_sub, v_org_source, v_region, v_root, 'Sub-workspace fixture', 'region-sub-' || replace(v_sub, '-', ''), null, null);

  begin
    insert into public.workspaces
      (id, organization_id, region_id, parent_workspace_id, name, slug)
    values
      ('ws-region-depth-' || gen_random_uuid()::text, v_org_source, v_region,
       v_sub, 'Too deep', 'region-too-deep-' || gen_random_uuid()::text);
    raise exception 'A third workspace level was accepted';
  exception when check_violation then
    raise notice 'PASS: third workspace level rejected';
  end;

  drop trigger if exists notify_workspace_invite on public.workspace_members;

  insert into public.workspace_members
    (user_id, workspace_id, role, can_view, can_edit, is_owner)
  values (v_member, v_sub, 'staff', true, false, false);

  insert into public.boards
    (id, organization_id, workspace_id, slug, name, status, is_restricted)
  values (v_board, v_org_source, v_sub, 'region-board-' || replace(v_board, 'board-region-test-', ''), 'Move fixture', 'active', true);

  insert into public.client_board_access
    (user_id, workspace_id, board_id, can_view, can_create, can_delete)
  values (v_member, v_sub, v_board, false, false, false);

  insert into public.columns
    (id, organization_id, workspace_id, board_id, key, label, type)
  values (v_column, v_org_source, v_sub, v_board, 'region-test', 'Region test', 'text');

  insert into public.records
    (id, organization_id, workspace_id, board_id, title, status)
  values (v_record, v_org_source, v_sub, v_board, 'Move fixture record', 'active');

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_member::text, 'role', 'authenticated')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', v_member::text, true);

  if public.can_manage_region(v_region)
     or public.can_view_workspace(v_root)
     or not public.can_view_workspace(v_sub)
     or public.can_view_workspace(v_foreign)
     or public.can_view_board(v_board) then
    raise exception 'Member access was not limited to their assigned workspace and board';
  end if;
  update public.client_board_access
     set can_view = true
   where user_id = v_member and board_id = v_board;
  if not public.can_view_board(v_board) then
    raise exception 'Explicit board access did not grant restricted board visibility';
  end if;
  update public.client_board_access
     set can_view = false
   where user_id = v_member and board_id = v_board;

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', v_admin::text, true);

  if not public.can_manage_region(v_region)
     or not public.can_view_workspace(v_sub)
     or not public.can_view_board(v_board) then
    raise exception 'Region admin did not receive expected Region/workspace/board access';
  end if;
  if public.can_view_workspace(v_foreign) then
    raise exception 'Region admin can see a workspace in an unassigned Region';
  end if;
  if exists (
    select 1
      from public.get_my_region_tree(v_region) tree
     where tree.region_id <> v_region
       and (tree.workspace_id is not null or tree.board_id is not null)
  ) then
    raise exception 'Region-scoped tree returned another Region workspace or board';
  end if;

  perform public.move_board_to_workspace(v_board, v_target);
  if not exists (
    select 1 from public.boards
     where id = v_board and workspace_id = v_target and organization_id = v_org_target
  ) or not exists (
    select 1 from public.records
     where id = v_record and workspace_id = v_target and organization_id = v_org_target
  ) then
    raise exception 'Cross-organization board move did not update all fixture data';
  end if;

  perform public.move_workspace_to_region(v_root, v_other_region);
  if not exists (
    select 1 from public.workspaces
     where id = v_root and region_id = v_other_region
  ) or not exists (
    select 1 from public.workspaces
     where id = v_sub and region_id = v_other_region
       and parent_workspace_id = v_root
  ) then
    raise exception 'Workspace move did not preserve the one-level hierarchy';
  end if;

  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', v_member::text, 'role', 'authenticated')::text,
    true
  );
  perform set_config('request.jwt.claim.sub', v_member::text, true);

  if public.can_manage_region(v_region)
     or not public.can_view_workspace(v_sub)
     or public.can_view_workspace(v_foreign)
     or public.can_view_board(v_board) then
    raise exception 'Moved board remained visible without destination workspace access';
  end if;

  begin
    perform public.create_workspace_in_region('Unauthorized', v_region, v_org_source, null);
    raise exception 'A regular member created a workspace';
  exception when insufficient_privilege then
    raise notice 'PASS: regular member cannot create a workspace';
  end;

  raise notice 'PASS: Region and workspace permissions, one-level nesting, workspace moves, and cross-organization board data move';
end
$$;

rollback;
