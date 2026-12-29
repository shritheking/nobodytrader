-- NobodyTrader Phase 2A Performance Optimization (forward-only migration).
-- Eliminates the sequential two-RPC waterfall during Community message send
-- by mirroring real (non-synthetic) messages into public.community_messages
-- inside the SAME transaction as public.nt_comm_push_and_trim.
--
-- COMPATIBILITY:
-- - Preserves the exact signature and return type of nt_comm_push_and_trim:
--   (p_list_key text, p_msg_key text, p_msg_value jsonb, p_msg_id text, p_max_len integer) -> jsonb
-- - Synthetic seed messages (system-mentor / system-* / cmsg-seed-*) stay in
--   workspace_kv only (no users(id) FK violation).
-- - If community_messages insert fails, the entire transaction rolls back
--   so workspace_kv and community_messages never silently diverge.
--
-- SECURITY:
-- - SECURITY DEFINER + set search_path = public, pg_temp.
-- - EXECUTE restricted strictly to service_role (public, anon, authenticated revoked).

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
  v_msg jsonb;
  v_msg_id text;
  v_channel text;
  v_user_id text;
  v_is_seed boolean := false;
  v_reply_id text;
  v_attach jsonb;
  v_body text;
  v_deleted boolean := false;
  v_msg_row public.community_messages%rowtype;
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

  -- 4. Atomically mirror real (non-seed) messages into public.community_messages
  --    within this SAME transaction (zero extra HTTPS round trip).
  if jsonb_typeof(p_msg_value) = 'string' then
    begin
      v_msg := (p_msg_value #>> '{}')::jsonb;
    exception when others then
      v_msg := null;
    end;
  elsif jsonb_typeof(p_msg_value) = 'object' then
    v_msg := p_msg_value;
  else
    v_msg := null;
  end if;

  if v_msg is not null and jsonb_typeof(v_msg) = 'object' then
    v_msg_id := coalesce(v_msg->>'id', '');
    v_channel := coalesce(v_msg->>'channel', '');
    v_user_id := coalesce(v_msg->>'userId', '');
    v_is_seed := (
      v_user_id = 'system-mentor'
      or v_user_id like 'system-%'
      or v_msg_id like 'cmsg-seed-%'
    );

    if not v_is_seed and v_msg_id <> '' and v_channel <> '' and v_user_id <> '' then
      v_deleted := coalesce((v_msg->>'deleted')::boolean, false);
      v_body := case when v_deleted then '' else coalesce(v_msg->>'text', '') end;
      v_reply_id := case
        when jsonb_typeof(v_msg->'replyTo') = 'object' then nullif(v_msg->'replyTo'->>'id', '')
        else null
      end;
      v_attach := case
        when v_msg ? 'attachments' and jsonb_typeof(v_msg->'attachments') <> 'null' then v_msg->'attachments'
        else null
      end;

      select * into v_msg_row
      from public.nt_insert_community_message(
        v_msg_id,
        v_channel,
        v_user_id,
        coalesce(v_msg->>'clientMsgId', ''),
        v_body,
        v_reply_id,
        v_attach
      );

      if v_deleted then
        update public.community_messages
        set deleted_at = now(), body = ''
        where id = v_msg_row.id;
      elsif (v_msg ? 'editedAt' and jsonb_typeof(v_msg->'editedAt') <> 'null')
            or (v_msg ? 'reactions' and jsonb_typeof(v_msg->'reactions') = 'object') then
        update public.community_messages
        set body = v_body,
            reactions = coalesce(v_msg->'reactions', '{}'::jsonb),
            edited_at = now()
        where id = v_msg_row.id;
      end if;
    end if;
  end if;

  return v_evicted;
end;
$$;

revoke all on function public.nt_comm_push_and_trim(text, text, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.nt_comm_push_and_trim(text, text, jsonb, text, integer) to service_role;
