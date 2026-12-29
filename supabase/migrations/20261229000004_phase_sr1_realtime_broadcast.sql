-- NobodyTrader Phase SR1: Supabase Realtime Private Broadcast Policies (Hardened)
--
-- IMPORTANT:
-- - Does NOT modify any of the 15 existing application tables, rows, or RLS policies.
-- - Does NOT grant any access to anon or public roles.
-- - Clients are strictly SUBSCRIBE-ONLY (SELECT) on private Broadcast channels listed
--   inside the server-signed NobodyTrader JWT claims:
--     * nt_channels       -> allowed subscribe topics ("nt:comm:<channelId>")
--     * nt_write_channels -> allowed typing topics ("nt:comm:typing:<channelId>")
-- - NO client INSERT policy is granted: ALL events (messages, edits, deletions,
--   reactions, replies, presence, AND typing indicators) are published strictly
--   server-side using service_role after NobodyTrader session authentication,
--   preventing any user identity spoofing.

alter table realtime.messages enable row level security;

drop policy if exists nt_rt_typing_insert on realtime.messages;
drop policy if exists nt_rt_broadcast_select on realtime.messages;

create policy nt_rt_broadcast_select
on realtime.messages
for select
to authenticated
using (
  extension = 'broadcast'
  and (
    (coalesce(auth.jwt()->'nt_channels', '[]'::jsonb) ? realtime.topic())
    or
    (coalesce(auth.jwt()->'nt_write_channels', '[]'::jsonb) ? realtime.topic())
  )
);
