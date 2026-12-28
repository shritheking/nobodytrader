-- NobodyTrader Phase S4 Community Fixes (forward-only migration).
-- Fix 1: Atomic nt_comm_push_and_trim RPC matching PUSH_AND_TRIM_LUA in api/community.js.
-- Fix 2: Atomic nt_kv_release_lock RPC for token-safe lock release matching RELEASE_LOCK_LUA.
--
-- SECURITY:
-- - Zero destructive table/data operations.
-- - public, anon, and authenticated remain revoked.
-- - SECURITY DEFINER + set search_path = public, pg_temp; EXECUTE granted to service_role only.

create or replace function public.nt_comm_push_and_trim(
  p_list_key text,
  p_msg_key text,
  p_msg_value jsonb,
  p_msg_id text,
  p_max_len integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_list jsonb;
  v_len integer;
  v_max integer := greatest(1, coalesce(p_max_len, 1000));
  v_overflow integer;
  v_evicted jsonb := '[]'::jsonb;
  v_trimmed jsonb := '[]'::jsonb;
  v_msg_id_json jsonb := to_jsonb(p_msg_id);
begin
  -- 1. Atomically store message record at p_msg_key.
  insert into public.workspace_kv (key, value)
  values (p_msg_key, jsonb_build_object('v', p_msg_value, 'exp', null))
  on conflict (key) do update set
    value = excluded.value,
    updated_at = now();

  -- 2. Lock channel message ID list and append p_msg_id idempotently (RPUSH semantics).
  insert into public.workspace_kv (key, value)
  values (p_list_key, '[]'::jsonb)
  on conflict (key) do nothing;

  select value into v_list
  from public.workspace_kv
  where key = p_list_key
  for update;

  if jsonb_typeof(v_list) <> 'array' then
    v_list := '[]'::jsonb;
  end if;

  -- Preserve idempotency: only append if msg_id is not already present.
  if not exists (
    select 1 from jsonb_array_elements(v_list) as t(elem)
    where t.elem = v_msg_id_json
  ) then
    v_list := v_list || jsonb_build_array(v_msg_id_json);
  end if;

  -- 3. Trim to p_max_len and return evicted IDs in FIFO order.
  v_len := jsonb_array_length(v_list);
  if v_len > v_max then
    v_overflow := v_len - v_max;

    select coalesce(jsonb_agg(elem order by ord), '[]'::jsonb)
    into v_evicted
    from jsonb_array_elements(v_list) with ordinality as t(elem, ord)
    where (ord - 1) < v_overflow;

    select coalesce(jsonb_agg(elem order by ord), '[]'::jsonb)
    into v_trimmed
    from jsonb_array_elements(v_list) with ordinality as t(elem, ord)
    where (ord - 1) >= v_overflow;

    v_list := v_trimmed;
  end if;

  update public.workspace_kv
  set value = v_list, updated_at = now()
  where key = p_list_key;

  return v_evicted;
end;
$$;

create or replace function public.nt_kv_release_lock(
  p_key text,
  p_token text
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer := 0;
begin
  delete from public.workspace_kv
  where key = p_key
    and (value->>'v') = p_token;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

revoke all on function public.nt_comm_push_and_trim(text, text, jsonb, text, integer) from public, anon, authenticated;
revoke all on function public.nt_kv_release_lock(text, text) from public, anon, authenticated;

grant execute on function public.nt_comm_push_and_trim(text, text, jsonb, text, integer) to service_role;
grant execute on function public.nt_kv_release_lock(text, text) to service_role;
