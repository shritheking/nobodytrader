-- NobodyTrader Phase SR2: Atomic Community Request Context RPC (forward-only migration)
--
-- Combines Wave 1 (nt_get_auth_context) + Wave 2 (ban, mod_roles, mute,
-- membership, seeded) into ONE single PostgreSQL round trip for /api/community.
--
-- SECURITY:
-- - Reuses public.nt_get_auth_context() internally; does NOT duplicate auth logic.
-- - Never caches auth validity; logout, expiry, and revocation apply immediately.
-- - Never returns password_hash, totp_secret, or recovery_hashes.
-- - SECURITY DEFINER + set search_path = public, pg_temp.
-- - EXECUTE restricted strictly to service_role (public, anon, authenticated revoked).
-- - Does NOT modify any existing table, row, RPC, or RLS policy.

create or replace function public.nt_get_comm_request_context(
  p_jti text,
  p_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_auth jsonb;
  v_user_id text;
  v_ban_raw text;
  v_mod_role text;
  v_mute_raw text;
  v_membership_raw text;
  v_seeded boolean := false;
begin
  -- 1. Delegate strictly to the existing single-trip auth RPC.
  v_auth := public.nt_get_auth_context(p_jti, p_email);
  if v_auth is null then
    return null;
  end if;

  v_user_id := coalesce(v_auth->'user'->>'id', '');
  if v_user_id = '' then
    return null;
  end if;

  -- 2. Read Community moderation, role, membership, and seed marker in one pass.
  select value->>v_user_id into v_ban_raw
  from public.workspace_kv
  where key = 'nt:comm_hash:nt:comm:bans';

  select value->>v_user_id into v_mod_role
  from public.workspace_kv
  where key = 'nt:comm_hash:nt:comm:mod_roles';

  select value->>v_user_id into v_mute_raw
  from public.workspace_kv
  where key = 'nt:comm_hash:nt:comm:mutes';

  select value->>v_user_id into v_membership_raw
  from public.workspace_kv
  where key = 'nt:comm_hash:nt:comm:memberships';

  select (value->>'v') = '1' into v_seeded
  from public.workspace_kv
  where key = 'nt:comm_kv:nt:comm:seeded';

  return jsonb_build_object(
    'session', v_auth->'session',
    'user', v_auth->'user',
    'banRaw', v_ban_raw,
    'modRole', v_mod_role,
    'muteRaw', v_mute_raw,
    'membershipRaw', v_membership_raw,
    'seeded', coalesce(v_seeded, false)
  );
end;
$$;

revoke all on function public.nt_get_comm_request_context(text, text) from public, anon, authenticated;
grant execute on function public.nt_get_comm_request_context(text, text) to service_role;
