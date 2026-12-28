-- NobodyTrader Phase 2B Performance Optimization (forward-only migration).
-- Collapses Community send pre-persistence checks (rate limit + dedup + seq)
-- from 3-4 sequential/parallel PostgREST calls into ONE atomic RPC.
--
-- COMPATIBILITY:
-- - Does NOT change attachment/reply/mention validation.
-- - Does NOT burn sequence numbers on rate-limited or duplicate requests.
-- - Returns existingMsg inline when a duplicate is detected (saves another GET).
--
-- SECURITY:
-- - SECURITY DEFINER + set search_path = public, pg_temp.
-- - EXECUTE restricted strictly to service_role (public, anon, authenticated revoked).

create or replace function public.nt_comm_preflight(
  p_rl_key text,
  p_rl_max integer,
  p_rl_window_sec integer,
  p_dedup_key text,
  p_seq_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
  v_rl_count bigint;
  v_dedup_rec jsonb;
  v_existing_id text := null;
  v_existing_msg jsonb := null;
  v_msg_rec jsonb;
  v_seq bigint;
begin
  -- 1. Atomic rate-limit increment (preserves TTL window).
  v_rl_count := public.nt_kv_incr(p_rl_key, greatest(1, coalesce(p_rl_window_sec, 30)));
  if v_rl_count > greatest(1, coalesce(p_rl_max, 15)) then
    return jsonb_build_object(
      'allowed', false,
      'rlCount', v_rl_count,
      'existingId', null,
      'existingMsg', null,
      'seq', null
    );
  end if;

  -- 2. Optional deduplication lookup (with TTL check).
  if coalesce(btrim(p_dedup_key), '') <> '' then
    select value into v_dedup_rec
    from public.workspace_kv
    where key = p_dedup_key;

    if found and jsonb_typeof(v_dedup_rec) = 'object' then
      if (v_dedup_rec->>'exp') is null or (v_dedup_rec->>'exp')::bigint > v_now_ms then
        v_existing_id := nullif(v_dedup_rec->>'v', '');
      end if;
    end if;

    if v_existing_id is not null then
      select value into v_msg_rec
      from public.workspace_kv
      where key = 'nt:comm_kv:nt:comm:msg:' || v_existing_id;

      if found and jsonb_typeof(v_msg_rec) = 'object' then
        v_existing_msg := v_msg_rec->'v';
      end if;

      return jsonb_build_object(
        'allowed', true,
        'rlCount', v_rl_count,
        'existingId', v_existing_id,
        'existingMsg', v_existing_msg,
        'seq', null
      );
    end if;
  end if;

  -- 3. Allocate strict monotonic sequence number atomically.
  v_seq := public.nt_kv_incr(p_seq_key, null);

  return jsonb_build_object(
    'allowed', true,
    'rlCount', v_rl_count,
    'existingId', null,
    'existingMsg', null,
    'seq', v_seq
  );
end;
$$;

revoke all on function public.nt_comm_preflight(text, integer, integer, text, text) from public, anon, authenticated;
grant execute on function public.nt_comm_preflight(text, integer, integer, text, text) to service_role;
