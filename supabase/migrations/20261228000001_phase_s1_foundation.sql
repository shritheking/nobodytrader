-- NobodyTrader Phase S1: Supabase PostgreSQL Foundation Migration
-- NOTE: Do NOT run against Production without completing Phase S2 Preview testing.
-- Access model: RLS enabled on ALL tables with ZERO public/anon policies.
-- All database reads/writes execute strictly server-side using SUPABASE_SERVICE_ROLE_KEY.

create extension if not exists citext;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Utility trigger: keep updated_at current
-- ---------------------------------------------------------------------------
create or replace function public.nt_set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- 1. users
-- ---------------------------------------------------------------------------
create table if not exists public.users (
  id text primary key,
  email citext not null unique,
  handle citext not null unique,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  role text not null default 'member' check (role in ('member', 'mentor', 'admin')),
  tier text not null default 'Free' check (tier in ('Free', 'Pro', 'VIP', 'Mentor')),
  password_hash text,
  google_sub text unique,
  email_verified boolean not null default false,
  email_verified_at timestamptz,
  totp_enabled boolean not null default false,
  totp_secret text,
  recovery_hashes jsonb not null default '[]'::jsonb,
  status text not null default 'active' check (status in ('active', 'suspended', 'deleted')),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_users_role on public.users (role);
create index if not exists idx_users_status on public.users (status) where status <> 'active';

create trigger trg_users_updated_at
  before update on public.users
  for each row execute function public.nt_set_updated_at();

-- ---------------------------------------------------------------------------
-- 2. user_sessions (mirrors nt:session:<jti>)
-- ---------------------------------------------------------------------------
create table if not exists public.user_sessions (
  jti text primary key,
  user_id text not null references public.users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_user_sessions_user_exp
  on public.user_sessions (user_id, expires_at desc);
create index if not exists idx_user_sessions_expires_at
  on public.user_sessions (expires_at);

-- ---------------------------------------------------------------------------
-- 3. auth_tokens (OTP, email verify, password reset, OAuth state & link)
-- ---------------------------------------------------------------------------
create table if not exists public.auth_tokens (
  id uuid primary key default gen_random_uuid(),
  email citext,
  kind text not null check (kind in ('otp', 'verify', 'reset', 'gstate', 'glink')),
  token_hash text not null unique,
  payload jsonb not null default '{}'::jsonb,
  attempts integer not null default 0 check (attempts >= 0 and attempts <= 10),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_auth_tokens_active_lookup
  on public.auth_tokens (kind, email, expires_at desc)
  where consumed_at is null;
create index if not exists idx_auth_tokens_expires_at
  on public.auth_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- 4. mentor_sessions (mirrors nt:ws:session:<id>)
-- ---------------------------------------------------------------------------
create table if not exists public.mentor_sessions (
  id text primary key,
  title text not null check (char_length(btrim(title)) between 1 and 160),
  day text not null default '',
  time_label text not null default '',
  instructor text not null default 'Mr Nobody',
  instructor_role text not null default '',
  category text not null default '',
  status text not null default 'UPCOMING'
    check (status in ('UPCOMING', 'LIVE', 'COMPLETED', 'CANCELLED', 'ENDED', 'EXPIRED')),
  scheduled_at text not null default '',
  start_time timestamptz,
  duration_minutes integer not null default 60 check (duration_minutes between 15 and 480),
  description text not null default '',
  required_tier text not null default 'Free' check (required_tier in ('Free', 'Pro', 'VIP')),
  host_user_id text references public.users (id) on delete set null,
  meeting_provider text not null default 'nobody_meet'
    check (meeting_provider in ('nobody_meet', 'google_meet')),
  google_meet_uri text,
  google_meet_space_name text,
  seat_limit integer not null default 20 check (seat_limit > 0 and seat_limit <= 1000),
  seats_taken integer not null default 0 check (seats_taken >= 0 and seats_taken <= seat_limit),
  recording_duration text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_mentor_sessions_status_start
  on public.mentor_sessions (status, start_time desc nulls last);
create index if not exists idx_mentor_sessions_host
  on public.mentor_sessions (host_user_id);

create trigger trg_mentor_sessions_updated_at
  before update on public.mentor_sessions
  for each row execute function public.nt_set_updated_at();

-- ---------------------------------------------------------------------------
-- 5. session_reservations (mirrors nt:ws:rsv:<sessionId>:<userId>)
-- ---------------------------------------------------------------------------
create table if not exists public.session_reservations (
  id text primary key,
  session_id text not null references public.mentor_sessions (id) on delete cascade,
  user_id text not null references public.users (id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'cancelled')),
  created_at timestamptz not null default now(),
  unique (session_id, user_id)
);

create index if not exists idx_session_reservations_user
  on public.session_reservations (user_id, created_at desc);
create index if not exists idx_session_reservations_session
  on public.session_reservations (session_id);

-- ---------------------------------------------------------------------------
-- 6. workspace_kv (watchlist, trades, positions, orders, metadata flags)
-- ---------------------------------------------------------------------------
create table if not exists public.workspace_kv (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create trigger trg_workspace_kv_updated_at
  before update on public.workspace_kv
  for each row execute function public.nt_set_updated_at();

-- ---------------------------------------------------------------------------
-- 7. community_channels
-- ---------------------------------------------------------------------------
create table if not exists public.community_channels (
  id text primary key,
  name text not null,
  description text not null default '',
  min_role text not null default 'member' check (min_role in ('member', 'mentor', 'admin')),
  min_tier text not null default 'Free' check (min_tier in ('Free', 'Pro', 'VIP')),
  read_only_for_members boolean not null default false,
  sort_order integer not null default 0,
  last_seq bigint not null default 0 check (last_seq >= 0),
  created_at timestamptz not null default now()
);

insert into public.community_channels (id, name, min_role, min_tier, read_only_for_members, sort_order)
values
  ('announcements', 'Announcements', 'member', 'Free', true, 1),
  ('rules',         'Rules',         'member', 'Free', true, 2),
  ('general',       'General',       'member', 'Free', false, 3),
  ('setups',        'Setups',        'member', 'Free', false, 4),
  ('signals',       'Signals',       'member', 'Pro',  false, 5),
  ('psychology',    'Psychology',    'member', 'Free', false, 6)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- 8. community_messages (no 1,000-message cap; full SQL pagination & search)
-- ---------------------------------------------------------------------------
create table if not exists public.community_messages (
  id text primary key,
  seq bigserial not null unique,
  channel_id text not null references public.community_channels (id) on delete cascade,
  author_id text not null references public.users (id) on delete cascade,
  client_msg_id text,
  body text not null default '',
  reply_to_id text references public.community_messages (id) on delete set null,
  reactions jsonb not null default '{}'::jsonb,
  attachment_meta jsonb,
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  unique (channel_id, author_id, client_msg_id)
);

create index if not exists idx_comm_messages_channel_seq
  on public.community_messages (channel_id, seq desc)
  where deleted_at is null;
create index if not exists idx_comm_messages_author
  on public.community_messages (author_id, created_at desc);
create index if not exists idx_comm_messages_reply_to
  on public.community_messages (reply_to_id)
  where reply_to_id is not null;

-- ---------------------------------------------------------------------------
-- 9. community_memberships
-- ---------------------------------------------------------------------------
create table if not exists public.community_memberships (
  user_id text not null references public.users (id) on delete cascade,
  channel_id text not null references public.community_channels (id) on delete cascade,
  role text not null default 'member' check (role in ('member', 'moderator', 'mentor', 'admin')),
  status text not null default 'active' check (status in ('active', 'pending', 'removed')),
  joined_at timestamptz not null default now(),
  primary key (user_id, channel_id)
);

create index if not exists idx_comm_memberships_channel
  on public.community_memberships (channel_id);

-- ---------------------------------------------------------------------------
-- 10. community_moderation (bans & mutes)
-- ---------------------------------------------------------------------------
create table if not exists public.community_moderation (
  id uuid primary key default gen_random_uuid(),
  target_user_id text not null references public.users (id) on delete cascade,
  kind text not null check (kind in ('ban', 'mute')),
  reason text not null default '',
  actor_id text references public.users (id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_comm_moderation_target_kind
  on public.community_moderation (target_user_id, kind, expires_at);

-- ---------------------------------------------------------------------------
-- 11. community_read_receipts
-- ---------------------------------------------------------------------------
create table if not exists public.community_read_receipts (
  user_id text not null references public.users (id) on delete cascade,
  channel_id text not null references public.community_channels (id) on delete cascade,
  last_read_seq bigint not null default 0 check (last_read_seq >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, channel_id)
);

-- ---------------------------------------------------------------------------
-- 12. community_mentions
-- ---------------------------------------------------------------------------
create table if not exists public.community_mentions (
  id uuid primary key default gen_random_uuid(),
  target_user_id text not null references public.users (id) on delete cascade,
  message_id text not null references public.community_messages (id) on delete cascade,
  channel_id text not null references public.community_channels (id) on delete cascade,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (target_user_id, message_id)
);

create index if not exists idx_comm_mentions_unread
  on public.community_mentions (target_user_id, created_at desc)
  where read_at is null;

-- ---------------------------------------------------------------------------
-- 13. google_meet_oauth (stores AES-256-GCM ciphertext verbatim)
-- ---------------------------------------------------------------------------
create table if not exists public.google_meet_oauth (
  user_id text primary key references public.users (id) on delete cascade,
  encrypted_refresh_token text not null check (encrypted_refresh_token like 'v1:%'),
  scope text not null default 'https://www.googleapis.com/auth/meetings.space.created',
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_google_meet_oauth_updated_at
  before update on public.google_meet_oauth
  for each row execute function public.nt_set_updated_at();

-- ---------------------------------------------------------------------------
-- 14. google_meet_spaces
-- ---------------------------------------------------------------------------
create table if not exists public.google_meet_spaces (
  space_id text primary key,
  host_user_id text references public.users (id) on delete set null,
  meet_uri text not null,
  space_name text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_google_meet_spaces_host
  on public.google_meet_spaces (host_user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 15. audit_logs
-- ---------------------------------------------------------------------------
create table if not exists public.audit_logs (
  id bigserial primary key,
  actor_id text references public.users (id) on delete set null,
  action text not null,
  target_type text not null default '',
  target_id text not null default '',
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_created_at
  on public.audit_logs (created_at desc);
create index if not exists idx_audit_logs_actor
  on public.audit_logs (actor_id, created_at desc)
  where actor_id is not null;

-- ---------------------------------------------------------------------------
-- Row-Level Security: ENABLE ON ALL 15 TABLES, ZERO PUBLIC/ANON POLICIES
-- ---------------------------------------------------------------------------
alter table public.users enable row level security;
alter table public.user_sessions enable row level security;
alter table public.auth_tokens enable row level security;
alter table public.mentor_sessions enable row level security;
alter table public.session_reservations enable row level security;
alter table public.workspace_kv enable row level security;
alter table public.community_channels enable row level security;
alter table public.community_messages enable row level security;
alter table public.community_memberships enable row level security;
alter table public.community_moderation enable row level security;
alter table public.community_read_receipts enable row level security;
alter table public.community_mentions enable row level security;
alter table public.google_meet_oauth enable row level security;
alter table public.google_meet_spaces enable row level security;
alter table public.audit_logs enable row level security;

revoke all on all tables in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Atomic RPC 1: Reserve seat (replaces RESERVE_LUA)
-- ---------------------------------------------------------------------------
create or replace function public.nt_reserve_session(
  p_session_id text,
  p_user_id text,
  p_reservation_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_session public.mentor_sessions%rowtype;
  v_res public.session_reservations%rowtype;
begin
  select * into v_session
  from public.mentor_sessions
  where id = p_session_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  if exists (
    select 1 from public.session_reservations
    where session_id = p_session_id and user_id = p_user_id and status = 'active'
  ) then
    return jsonb_build_object('ok', false, 'code', 'duplicate');
  end if;

  if v_session.seats_taken >= v_session.seat_limit then
    return jsonb_build_object('ok', false, 'code', 'full');
  end if;

  insert into public.session_reservations (id, session_id, user_id, status)
  values (p_reservation_id, p_session_id, p_user_id, 'active')
  returning * into v_res;

  update public.mentor_sessions
  set seats_taken = seats_taken + 1
  where id = p_session_id;

  return jsonb_build_object('ok', true, 'code', 'ok', 'reservation_id', v_res.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 2: Cancel seat reservation (replaces CANCEL_LUA)
-- ---------------------------------------------------------------------------
create or replace function public.nt_cancel_reservation(
  p_session_id text,
  p_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer := 0;
begin
  perform 1 from public.mentor_sessions where id = p_session_id for update;

  delete from public.session_reservations
  where session_id = p_session_id and user_id = p_user_id;

  get diagnostics v_deleted = row_count;
  if v_deleted = 0 then
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  update public.mentor_sessions
  set seats_taken = greatest(0, seats_taken - 1)
  where id = p_session_id;

  return jsonb_build_object('ok', true, 'code', 'cancelled');
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 3: Single-use token / OTP consumption (replaces CONSUME_LUA)
-- ---------------------------------------------------------------------------
create or replace function public.nt_consume_auth_token(
  p_kind text,
  p_token_hash text,
  p_email text default null
)
returns public.auth_tokens
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.auth_tokens%rowtype;
begin
  update public.auth_tokens
  set consumed_at = now()
  where kind = p_kind
    and token_hash = p_token_hash
    and (p_email is null or email = p_email::citext)
    and consumed_at is null
    and expires_at > now()
  returning * into v_row;

  return v_row;
end;
$$;

-- ---------------------------------------------------------------------------
-- Atomic RPC 4: Idempotent Community message insert (prevents duplicates)
-- ---------------------------------------------------------------------------
create or replace function public.nt_insert_community_message(
  p_id text,
  p_channel_id text,
  p_author_id text,
  p_client_msg_id text,
  p_body text,
  p_reply_to_id text default null,
  p_attachment_meta jsonb default null
)
returns public.community_messages
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_msg public.community_messages%rowtype;
begin
  insert into public.community_messages (
    id, channel_id, author_id, client_msg_id, body, reply_to_id, attachment_meta
  )
  values (
    p_id, p_channel_id, p_author_id, nullif(p_client_msg_id, ''), p_body, p_reply_to_id, p_attachment_meta
  )
  on conflict (channel_id, author_id, client_msg_id) do nothing
  returning * into v_msg;

  if v_msg.id is not null then
    update public.community_channels
    set last_seq = greatest(last_seq, v_msg.seq)
    where id = p_channel_id;
    return v_msg;
  end if;

  select * into v_msg
  from public.community_messages
  where channel_id = p_channel_id
    and author_id = p_author_id
    and client_msg_id = nullif(p_client_msg_id, '');

  return v_msg;
end;
$$;

-- Restrict RPC execution strictly to server-side service_role
revoke all on function public.nt_reserve_session(text, text, text) from public, anon, authenticated;
revoke all on function public.nt_cancel_reservation(text, text) from public, anon, authenticated;
revoke all on function public.nt_consume_auth_token(text, text, text) from public, anon, authenticated;
revoke all on function public.nt_insert_community_message(text, text, text, text, text, text, jsonb) from public, anon, authenticated;

grant execute on function public.nt_reserve_session(text, text, text) to service_role;
grant execute on function public.nt_cancel_reservation(text, text) to service_role;
grant execute on function public.nt_consume_auth_token(text, text, text) to service_role;
grant execute on function public.nt_insert_community_message(text, text, text, text, text, text, jsonb) to service_role;
