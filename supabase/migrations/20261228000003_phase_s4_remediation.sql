-- NobodyTrader Phase S4 Remediation (forward-only migration).
-- P1: Align mentor_sessions CHECK constraints with API validation
--     (allow DEMO_STREAM status and duration_minutes 5..1440).
-- P2: Add atomic SECURITY DEFINER RPCs for workspace_kv SET NX, INCR, EXPIRE,
--     HSET, HDEL, LPUSH/RPUSH, LTRIM, SADD, SREM to prevent read-modify-write races.
-- LOW: Add atomic cleanup RPCs for auth_tokens and google_meet_spaces deletion.
--
-- SECURITY:
-- - Zero destructive table/data operations.
-- - public, anon, and authenticated remain revoked.
-- - All RPCs use set search_path = public, pg_temp and grant EXECUTE to service_role only.

-- ---------------------------------------------------------------------------
-- P1: mentor_sessions constraint alignment
-- ---------------------------------------------------------------------------
alter table public.mentor_sessions
  drop constraint if exists mentor_sessions_status_check;

alter table public.mentor_sessions
  add constraint mentor_sessions_status_check
  check (status in ('DEMO_STREAM', 'UPCOMING', 'LIVE', 'COMPLETED', 'CANCELLED', 'ENDED', 'EXPIRED'));

alter table public.mentor_sessions
  drop constraint if exists mentor_sessions_duration_minutes_check;

alter table public.mentor_sessions
  add constraint mentor_sessions_duration_minutes_check
  check (duration_minutes between 5 and 1440);

-- ---------------------------------------------------------------------------
-- P2: Atomic workspace_kv RPCs
-- ---------------------------------------------------------------------------
create or replace function public.nt_kv_set_nx(
  p_key text,
  p_value jsonb,
  p_ex_sec integer default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
  v_exp_ms bigint := case when p_ex_sec is not null and p_ex_sec > 0 then v_now_ms + (p_ex_sec::bigint * 1000) else null end;
  v_env jsonb := jsonb_build_object('v', p_value, 'exp', v_exp_ms);
  v_rows integer := 0;
begin
  -- First attempt atomic insert.
  insert into public.workspace_kv (key, value)
  values (p_key, v_env)
  on conflict (key) do nothing;

  get diagnostics v_rows = row_count;
  if v_rows > 0 then
    return true;
  end if;

  -- If key exists, atomically reclaim only if its TTL envelope has expired.
  update public.workspace_kv
  set value = v_env, updated_at = now()
  where key = p_key
    and (value->>'exp') is not null
    and (value->>'exp')::bigint <= v_now_ms;

  get diagnostics v_rows = row_count;
  return v_rows > 0;
end;
$$;

create or replace function public.nt_kv_incr(
  p_key text,
  p_ex_sec integer default null
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
  v_exp_ms bigint := case when p_ex_sec is not null and p_ex_sec > 0 then v_now_ms + (p_ex_sec::bigint * 1000) else null end;
  v_next bigint;
begin
  insert into public.workspace_kv (key, value)
  values (p_key, jsonb_build_object('v', '1', 'exp', v_exp_ms))
  on conflict (key) do update set
    value = case
      when (public.workspace_kv.value->>'exp') is not null
           and (public.workspace_kv.value->>'exp')::bigint <= v_now_ms
        then jsonb_build_object('v', '1', 'exp', v_exp_ms)
      else jsonb_build_object(
        'v', ((coalesce(nullif(public.workspace_kv.value->>'v', ''), '0'))::bigint + 1)::text,
        'exp', coalesce(public.workspace_kv.value->'exp', to_jsonb(v_exp_ms))
      )
    end,
    updated_at = now()
  returning (value->>'v')::bigint into v_next;

  return v_next;
end;
$$;

create or replace function public.nt_kv_expire(
  p_key text,
  p_ex_sec integer
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
  v_exp_ms bigint := case when p_ex_sec is not null and p_ex_sec > 0 then v_now_ms + (p_ex_sec::bigint * 1000) else null end;
  v_rows integer := 0;
begin
  update public.workspace_kv
  set value = jsonb_set(coalesce(value, '{}'::jsonb), '{exp}', coalesce(to_jsonb(v_exp_ms), 'null'::jsonb), true),
      updated_at = now()
  where key = p_key;

  get diagnostics v_rows = row_count;
  return case when v_rows > 0 then 1 else 0 end;
end;
$$;

create or replace function public.nt_kv_hset(
  p_key text,
  p_fields jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.workspace_kv (key, value)
  values (p_key, coalesce(p_fields, '{}'::jsonb))
  on conflict (key) do update set
    value = case
      when jsonb_typeof(public.workspace_kv.value) = 'object'
        then public.workspace_kv.value || coalesce(p_fields, '{}'::jsonb)
      else coalesce(p_fields, '{}'::jsonb)
    end,
    updated_at = now();

  return 1;
end;
$$;

create or replace function public.nt_kv_hdel(
  p_key text,
  p_fields text[]
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_removed integer := 0;
  v_field text;
begin
  select value into v_before from public.workspace_kv where key = p_key for update;
  if not found or jsonb_typeof(v_before) <> 'object' then
    return 0;
  end if;

  v_after := v_before;
  foreach v_field in array coalesce(p_fields, array[]::text[]) loop
    if v_after ? v_field then
      v_after := v_after - v_field;
      v_removed := v_removed + 1;
    end if;
  end loop;

  if v_removed > 0 then
    update public.workspace_kv set value = v_after, updated_at = now() where key = p_key;
  end if;
  return v_removed;
end;
$$;

create or replace function public.nt_kv_list_push(
  p_key text,
  p_items jsonb,
  p_prepend boolean default true
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_next jsonb;
begin
  insert into public.workspace_kv (key, value)
  values (p_key, case when jsonb_typeof(p_items) = 'array' then p_items else '[]'::jsonb end)
  on conflict (key) do update set
    value = case
      when jsonb_typeof(public.workspace_kv.value) <> 'array' then coalesce(p_items, '[]'::jsonb)
      when p_prepend then coalesce(p_items, '[]'::jsonb) || public.workspace_kv.value
      else public.workspace_kv.value || coalesce(p_items, '[]'::jsonb)
    end,
    updated_at = now()
  returning value into v_next;

  return jsonb_array_length(v_next);
end;
$$;

create or replace function public.nt_kv_list_trim(
  p_key text,
  p_start integer,
  p_stop integer
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_arr jsonb;
  v_len integer;
  v_s integer;
  v_e integer;
  v_out jsonb := '[]'::jsonb;
begin
  select value into v_arr from public.workspace_kv where key = p_key for update;
  if not found or jsonb_typeof(v_arr) <> 'array' then
    return 'OK';
  end if;

  v_len := jsonb_array_length(v_arr);
  v_s := case when p_start < 0 then greatest(0, v_len + p_start) else p_start end;
  v_e := case when p_stop < 0 then greatest(0, v_len + p_stop) else least(v_len - 1, p_stop) end;

  if v_s < v_len and v_s <= v_e then
    select coalesce(jsonb_agg(elem order by ord), '[]'::jsonb)
    into v_out
    from jsonb_array_elements(v_arr) with ordinality as t(elem, ord)
    where (ord - 1) between v_s and v_e;
  end if;

  update public.workspace_kv set value = v_out, updated_at = now() where key = p_key;
  return 'OK';
end;
$$;

create or replace function public.nt_kv_sadd(
  p_key text,
  p_members jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cur jsonb;
  v_next jsonb;
  v_before_len integer := 0;
  v_after_len integer := 0;
begin
  insert into public.workspace_kv (key, value)
  values (p_key, '[]'::jsonb)
  on conflict (key) do nothing;

  select value into v_cur from public.workspace_kv where key = p_key for update;
  if jsonb_typeof(v_cur) <> 'array' then
    v_cur := '[]'::jsonb;
  end if;
  v_before_len := jsonb_array_length(v_cur);

  select coalesce(jsonb_agg(distinct val), '[]'::jsonb)
  into v_next
  from (
    select elem as val from jsonb_array_elements(v_cur) as t1(elem)
    union all
    select elem as val from jsonb_array_elements(coalesce(p_members, '[]'::jsonb)) as t2(elem)
  ) u;

  v_after_len := jsonb_array_length(v_next);
  update public.workspace_kv set value = v_next, updated_at = now() where key = p_key;
  return greatest(0, v_after_len - v_before_len);
end;
$$;

create or replace function public.nt_kv_srem(
  p_key text,
  p_members jsonb
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cur jsonb;
  v_next jsonb;
  v_before_len integer := 0;
  v_after_len integer := 0;
begin
  select value into v_cur from public.workspace_kv where key = p_key for update;
  if not found or jsonb_typeof(v_cur) <> 'array' then
    return 0;
  end if;
  v_before_len := jsonb_array_length(v_cur);

  select coalesce(jsonb_agg(elem), '[]'::jsonb)
  into v_next
  from jsonb_array_elements(v_cur) as t(elem)
  where not exists (
    select 1 from jsonb_array_elements(coalesce(p_members, '[]'::jsonb)) as m(val)
    where m.val = t.elem
  );

  v_after_len := jsonb_array_length(v_next);
  if v_after_len <> v_before_len then
    update public.workspace_kv set value = v_next, updated_at = now() where key = p_key;
  end if;
  return greatest(0, v_before_len - v_after_len);
end;
$$;

-- ---------------------------------------------------------------------------
-- LOW: Cleanup RPCs for auth_tokens and google_meet_spaces
-- ---------------------------------------------------------------------------
create or replace function public.nt_delete_auth_token(
  p_kind text,
  p_token_hash text
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer := 0;
begin
  delete from public.auth_tokens
  where kind = p_kind and token_hash = p_token_hash;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

create or replace function public.nt_delete_meet_space(
  p_space_id text
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_rows integer := 0;
begin
  delete from public.google_meet_spaces where space_id = p_space_id;
  get diagnostics v_rows = row_count;
  return v_rows;
end;
$$;

-- Restrict execution strictly to service_role
revoke all on function public.nt_kv_set_nx(text, jsonb, integer) from public, anon, authenticated;
revoke all on function public.nt_kv_incr(text, integer) from public, anon, authenticated;
revoke all on function public.nt_kv_expire(text, integer) from public, anon, authenticated;
revoke all on function public.nt_kv_hset(text, jsonb) from public, anon, authenticated;
revoke all on function public.nt_kv_hdel(text, text[]) from public, anon, authenticated;
revoke all on function public.nt_kv_list_push(text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.nt_kv_list_trim(text, integer, integer) from public, anon, authenticated;
revoke all on function public.nt_kv_sadd(text, jsonb) from public, anon, authenticated;
revoke all on function public.nt_kv_srem(text, jsonb) from public, anon, authenticated;
revoke all on function public.nt_delete_auth_token(text, text) from public, anon, authenticated;
revoke all on function public.nt_delete_meet_space(text) from public, anon, authenticated;

grant execute on function public.nt_kv_set_nx(text, jsonb, integer) to service_role;
grant execute on function public.nt_kv_incr(text, integer) to service_role;
grant execute on function public.nt_kv_expire(text, integer) to service_role;
grant execute on function public.nt_kv_hset(text, jsonb) to service_role;
grant execute on function public.nt_kv_hdel(text, text[]) to service_role;
grant execute on function public.nt_kv_list_push(text, jsonb, boolean) to service_role;
grant execute on function public.nt_kv_list_trim(text, integer, integer) to service_role;
grant execute on function public.nt_kv_sadd(text, jsonb) to service_role;
grant execute on function public.nt_kv_srem(text, jsonb) to service_role;
grant execute on function public.nt_delete_auth_token(text, text) to service_role;
grant execute on function public.nt_delete_meet_space(text) to service_role;
