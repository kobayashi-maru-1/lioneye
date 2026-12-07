-- Lioneye: each member's private live channel.
-- First applied to the lioneye Supabase project on 2026-11-30 (removed 2026-12-07).
-- Realtime's "Allow public access" is turned off in the dashboard (Realtime > Settings),
-- so only private channels exist and these rules decide who joins.
--
-- A channel's topic is "user:<account id>". Only that account joins it, and only while
-- it's a member: it receives and sends broadcasts and reads and tracks presence there.
-- Realtime checks these when a connection joins and keeps the answer until the sign-in
-- token expires (10 minutes).

create policy "Own live channel: receive" on realtime.messages
  for select to authenticated
  using (
    realtime.topic() = 'user:' || (select auth.uid())::text
    and realtime.messages.extension in ('broadcast', 'presence')
    and (select public.is_member())
  );

create policy "Own live channel: send" on realtime.messages
  for insert to authenticated
  with check (
    realtime.topic() = 'user:' || (select auth.uid())::text
    and realtime.messages.extension in ('broadcast', 'presence')
    and (select public.is_member())
  );
