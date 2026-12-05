-- MR NOBODY TRADER — Supabase PostgreSQL Schema (Realtime & RLS Ready)

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  handle text unique not null,
  email text not null,
  role text not null default 'member' check (role in ('member', 'admin')),
  tier text not null default 'Free' check (tier in ('Free', 'Premium', 'VIP')),
  status text not null default 'active' check (status in ('active', 'suspended', 'muted')),
  preferred_language text default 'English / Tamil',
  created_at timestamptz default now()
);

create table if not exists public.chat_rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique not null,
  description text,
  category text not null,
  is_locked boolean default false,
  created_at timestamptz default now()
);

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid references public.chat_rooms(id) on delete cascade not null,
  sender_id uuid references public.profiles(id) on delete cascade not null,
  content text not null,
  pinned boolean default false,
  flagged boolean default false,
  created_at timestamptz default now()
);

create table if not exists public.live_sessions (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  instructor text not null,
  category text not null,
  status text not null default 'UPCOMING',
  scheduled_at timestamptz not null,
  duration_minutes int not null default 60,
  required_tier text not null default 'Premium',
  stream_playback_url text,
  created_at timestamptz default now()
);

create table if not exists public.simulated_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade not null,
  config_id text not null,
  account_size numeric not null,
  status text not null default 'IN_PROGRESS',
  created_at timestamptz default now()
);

create table if not exists public.simulated_trades (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid references public.simulated_challenges(id) on delete cascade not null,
  user_id uuid references public.profiles(id) on delete cascade not null,
  pair text not null,
  direction text not null check (direction in ('BUY', 'SELL')),
  lot_size numeric not null,
  entry_price numeric not null,
  stop_loss numeric not null,
  take_profit numeric not null,
  risk_percent numeric not null,
  pnl numeric not null,
  rr_ratio numeric not null,
  setup_tag text,
  session text,
  notes text,
  traded_at timestamptz default now()
);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete cascade not null,
  provider text not null check (provider in ('razorpay', 'stripe')),
  provider_subscription_id text,
  tier text not null check (tier in ('Free', 'Premium', 'VIP')),
  status text not null default 'active',
  current_period_end timestamptz
);

-- Enable Realtime for Community Chat
alter publication supabase_realtime add table public.chat_messages;
