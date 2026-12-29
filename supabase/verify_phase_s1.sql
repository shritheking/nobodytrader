-- Read-only verification query for NobodyTrader Phase S1/S2.
-- Run this in your Supabase DEVELOPMENT project's SQL Editor AFTER applying
-- supabase/migrations/20261228000001_phase_s1_foundation.sql.
-- Safe: performs zero writes and returns no user secrets.

with expected_tables(name) as (
  values
    ('users'), ('user_sessions'), ('auth_tokens'), ('mentor_sessions'),
    ('session_reservations'), ('workspace_kv'), ('community_channels'),
    ('community_messages'), ('community_memberships'), ('community_moderation'),
    ('community_read_receipts'), ('community_mentions'), ('google_meet_oauth'),
    ('google_meet_spaces'), ('audit_logs')
),
expected_rpcs(name) as (
  values
    ('nt_reserve_session'),
    ('nt_cancel_reservation'),
    ('nt_consume_auth_token'),
    ('nt_insert_community_message')
)
select 'tables_present' as check_name,
       count(*)::text || ' / 15' as result
from information_schema.tables t
join expected_tables e on e.name = t.table_name
where t.table_schema = 'public'

union all

select 'tables_with_rls_enabled',
       count(*)::text || ' / 15'
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join expected_tables e on e.name = c.relname
where n.nspname = 'public'
  and c.relkind = 'r'
  and c.relrowsecurity = true

union all

select 'public_anon_policies',
       count(*)::text || ' (expected 0)'
from pg_policies
where schemaname = 'public'

union all

select 'rpcs_present',
       count(*)::text || ' / 4'
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join expected_rpcs e on e.name = p.proname
where n.nspname = 'public'

union all

select 'rpcs_anon_executable',
       count(*)::text || ' (expected 0)'
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join expected_rpcs e on e.name = p.proname
where n.nspname = 'public'
  and (
    has_function_privilege('anon', p.oid, 'execute')
    or has_function_privilege('authenticated', p.oid, 'execute')
  )

union all

select 'rpcs_service_role_executable',
       count(*)::text || ' / 4'
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
join expected_rpcs e on e.name = p.proname
where n.nspname = 'public'
  and has_function_privilege('service_role', p.oid, 'execute')

union all

select 'community_channels_seeded',
       count(*)::text || ' / 6'
from public.community_channels

union all

select 'google_meet_v1_check_present',
       count(*)::text || ' / 1'
from pg_constraint con
join pg_class rel on rel.oid = con.conrelid
join pg_namespace n on n.oid = rel.relnamespace
where n.nspname = 'public'
  and rel.relname = 'google_meet_oauth'
  and con.contype = 'c';
