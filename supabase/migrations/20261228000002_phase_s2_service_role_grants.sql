-- NobodyTrader Phase S2 follow-up migration: explicit service_role privileges.
-- Fixes Postgres 42501 (insufficient_privilege) when PostgREST executes as
-- service_role against RLS-protected tables with zero public/anon policies.
--
-- SECURITY:
-- - public, anon, and authenticated remain completely revoked.
-- - RLS remains enabled on all 15 tables with 0 public/anon policies.
-- - Only server-side service_role receives CRUD + sequence privileges.

grant usage on schema public to service_role;

grant select, insert, update, delete on table
  public.users,
  public.user_sessions,
  public.auth_tokens,
  public.mentor_sessions,
  public.session_reservations,
  public.workspace_kv,
  public.community_channels,
  public.community_messages,
  public.community_memberships,
  public.community_moderation,
  public.community_read_receipts,
  public.community_mentions,
  public.google_meet_oauth,
  public.google_meet_spaces,
  public.audit_logs
to service_role;

grant usage, select on all sequences in schema public to service_role;
