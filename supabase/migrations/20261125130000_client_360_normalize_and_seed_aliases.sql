-- Migration 20261125130000: Fix client name normalization to match TypeScript and seed correct aliases
-- The SQL _client_360_normalize_name must match TypeScript normalizeClient:
-- lowercase, replace & with and, remove punctuation/underscores, collapse whitespace

-- 1. Fix the normalization function to match TypeScript behavior
create or replace function public._client_360_normalize_name(p_name text)
returns text
language plpgsql strict
as $func$
declare
    v text;
begin
    v := trim(coalesce(p_name, ''));
    v := lower(v);
    v := regexp_replace(v, '&', 'and', 'g');
    v := regexp_replace(v, '''', '', 'g');  -- remove straight apostrophe
    v := regexp_replace(v, chr(8217), '', 'g');  -- remove curly apostrophe (U+2019)
    v := regexp_replace(v, '[_-]+', ' ', 'g');
    return v;
end;
$func$;

-- 2. Also fix _client_360_cell_to_text to use the new normalization when comparing
-- (it already uses _client_360_normalize_name internally via the snapshot query)

-- 3. Seed the correct canonical clients and aliases
do $seed$
declare
    v_org text;
    v_canonical text;
    v_client_id text;
    v_aliases jsonb := '{
        "house of kinder": ["house & kinder", "house and kinder"],
        "labbada": ["labada"],
        "wipro": ["wipro light"],
        "levi''s": ["levi''s", "levis cropping", "levis_cropping"],
        "nasher miles": ["nasher mile"],
        "bioweaves": ["bioweave"],
        "papa don''t preach": ["papa don,t peach", "papa dont peach"],
        "levis": ["levi''s", "levis strauss & co", "levis strauss and co"],
        "safari": ["safari select", "safari-genie"]
    }'::jsonb;
    v_group jsonb;
begin
    -- For each organization that has client_360_clients
    for v_org in
        select distinct organization_id
        from public.client_360_clients
    loop
        for v_canonical, v_group in
            select key, value
            from jsonb_each(v_aliases)
        loop
            -- Upsert canonical client
            insert into public.client_360_clients
                (organization_id, canonical_name, needs_confirmation)
            values
                (v_org, v_canonical, false)
            on conflict (organization_id, canonical_name) do update
                set needs_confirmation = false,
                    updated_at = now();

            -- Get the client ID
            select id
                into v_client_id
                from public.client_360_clients
               where organization_id = v_org
                 and canonical_name = v_canonical;

            -- Insert aliases
            insert into public.client_360_client_aliases
                (client_id, organization_id, alias_text)
            select
                v_client_id,
                v_org,
                value
            from jsonb_array_elements_text(v_group)
            on conflict (organization_id, alias_text) do update
                set client_id = excluded.client_id;
        end loop;
    end loop;
end;
$seed$;

-- 3b. Collapse existing alias duplicates that differ only by normalised form
-- (case, "&"/"and", punctuation, underscores, extra spaces). Keep one row per
-- (organization_id, normalised alias) — the earliest created — preserving its
-- original casing as display text.
do $dedupe$
declare
    v_removed bigint;
begin
    with ranked as (
        select
            id,
            organization_id,
            client_id,
            row_number() over (
                partition by organization_id, public._client_360_normalize_name(alias_text)
                order by created_at nulls first, id
            ) as rn
        from public.client_360_client_aliases
    )
    delete from public.client_360_client_aliases a
    using ranked r
    where a.id = r.id
      and r.rn > 1;
    get diagnostics v_removed = row_count;
    raise notice '[Client 360 Fix] Removed % duplicate alias rows', v_removed;
end;
$dedupe$;

-- 4. Re-run the snapshot refresh to apply the new normalization and aliases
do $refresh$
declare
    v_rows bigint;
begin
    perform public.upsert_client_360_field_mappings();
    perform public.seed_client_360_client_aliases();
    select public.refresh_client_360_snapshot() into v_rows;
    raise notice '[Client 360 Fix] Upserted % rows into client_360_daily_snapshot with fixed normalization', v_rows;
exception when undefined_table then
    raise notice '[Client 360 Fix] Skipping snapshot refresh: tables not yet created';
end;
$refresh$;