-- NobodyTrader Phase SR1: Supabase Realtime Private Broadcast Policies
--
-- IMPORTANT:
-- - Does NOT modify any of the 15 existing application tables, rows, or RLS policies.
-- - Does NOT grant any access to anon or public roles.
-- - Grants authenticated role access strictly to PRIVATE Broadcast channels listed
--   inside the server-signed NobodyTrader JWT claims:
--     * nt_channels       -> allowed subscribe topics ("nt:comm:<channelId>")
--     * nt_write_channels -> allowed typing topics ("nt:comm:typing:<channelId>")
-- - Clients can NEVER broadcast directly to message channels ("nt:comm:<channelId>").
--   All messages, edits, deletions, reactions, replies, and presence events are
--   published strictly server-side using service_role AFTER durable persistence.

alter table realtime.messages enable row level security;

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

drop policy if exists nt_rt_typing_insert on realtime.messages;
create policy nt_rt_typing_insert
on realtime.messages
for insert
to authenticated
with check (
  extension = 'broadcast'
  and realtime.topic() like 'nt:comm:typing:%'
  and (coalesce(auth.jwt()->'nt_write_channels', '[]'::jsonb) ? realtime.topic())
);
