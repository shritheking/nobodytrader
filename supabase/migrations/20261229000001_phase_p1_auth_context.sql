-- NobodyTrader Phase 1 Performance Optimization (forward-only migration).
-- Reduces currentUser() authentication database round trips from ~4 to 1.
--
-- SECURITY:
-- - Never caches auth validity; logout, expiry, and revocation apply immediately.
-- - Never returns password_hash, totp_secret, or recovery_hashes.
-- - SECURITY DEFINER + set search_path = public, pg_temp.
-- - EXECUTE restricted strictly to service_role (public, anon, authenticated revoked).

create or replace function public.nt_get_auth_context(
  p_jti text,
  p_email text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_session public.user_sessions%rowtype;
  v_user public.users%rowtype;
  v_meta jsonb;
  v_clean_meta jsonb;
begin
  if coalesce(btrim(p_jti), '') = '' or v_email = '' then
    return null;
  end if;

  -- 1. Validate active (non-expired) session in user_sessions.
  select * into v_session
  from public.user_sessions
  where jti = p_jti
    and expires_at > now();

  if not found then
    return null;
  end if;

  -- 2. Resolve matching user and confirm ownership (user_id + email).
  select * into v_user
  from public.users
  where id = v_session.user_id
    and email = v_email::citext;

  if not found then
    return null;
  end if;

  -- 3. Load optional user metadata (tokenVersion, handleCore, joinedAt, etc.)
  --    and strip sensitive credential fields before returning.
  select value into v_meta
  from public.workspace_kv
  where key = 'nt:user_meta:' || v_email;

  if jsonb_typeof(v_meta) = 'object' then
    v_clean_meta := v_meta - 'passwordHash' - 'password_hash' - 'totpSecret' - 'totp_secret' - 'recoveryHashes' - 'recovery_hashes';
  else
    v_clean_meta := '{}'::jsonb;
  end if;

  return jsonb_build_object(
    'session', jsonb_build_object(
      'jti', v_session.jti,
      'userId', v_session.user_id,
      'expiresAt', v_session.expires_at
    ),
    'user', v_clean_meta || jsonb_build_object(
      'id', v_user.id,
      'email', lower(v_user.email::text),
      'handle', coalesce(v_user.handle::text, ''),
      'name', v_user.name,
      'role', v_user.role,
      'tier', v_user.tier,
      'googleSub', v_user.google_sub,
      'emailVerified', v_user.email_verified,
      'emailVerifiedAt', v_user.email_verified_at,
      'totpEnabled', v_user.totp_enabled,
      'status', v_user.status,
      'avatarUrl', v_user.avatar_url,
      'tokenVersion', case
        when (v_clean_meta->>'tokenVersion') ~ '^[0-9]{1,9}$'
          then (v_clean_meta->>'tokenVersion')::integer
        else 1
      end
    )
  );
end;
$$;

revoke all on function public.nt_get_auth_context(text, text) from public, anon, authenticated;
grant execute on function public.nt_get_auth_context(text, text) to service_role;
