-- Lioneye: approved members, membership checks, the sign-up hook and account binding.
-- First applied to the lioneye Supabase project on 2026-11-29 (removed 2026-12-07).
-- The hook is switched on in the dashboard: Authentication > Auth Hooks >
-- Before User Created > Postgres function public.hook_before_user_created.

create table public.members (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  account uuid unique references auth.users (id) on delete cascade,
  admin boolean not null default false,
  created_at timestamptz not null default now()
);
comment on table public.members is 'Approved Google accounts. Rows are added and changed by hand in the dashboard; account is bound after sign-up.';

alter table public.members enable row level security;
revoke all on public.members from anon, authenticated;

-- Membership checks, security definer so rules on members don't check members in a loop.
-- Signed-in users can call them on purpose: they only answer about the caller.
create function public.is_member() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.members where account = auth.uid());
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.members where account = auth.uid() and admin);
$$;

revoke execute on function public.is_member() from public, anon;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_member() to authenticated;
grant execute on function public.is_admin() to authenticated;

-- Admins can read the list; nobody writes it through the API.
grant select on public.members to authenticated;
create policy "Admins read members" on public.members
  for select to authenticated using (public.is_admin());

-- Before-user-created hook: only Google sign-ins with an email on the members list can
-- create an account (an email/password sign-up with a member's address is refused).
create function public.hook_before_user_created(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text := lower(event->'user'->>'email');
  v_provider text := event->'user'->'app_metadata'->>'provider';
begin
  if v_provider = 'google' and v_email is not null and exists (select 1 from public.members m where m.email = v_email) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'error', jsonb_build_object(
      'http_code', 403,
      'message', 'This Google account isn''t invited to Lioneye.'
    )
  );
end;
$$;

revoke execute on function public.hook_before_user_created(jsonb) from public, anon, authenticated;
grant usage on schema public to supabase_auth_admin;
grant execute on function public.hook_before_user_created(jsonb) to supabase_auth_admin;

-- After an account is created, bind its id to the members row with the same email, once
-- that email is confirmed (Google's are, at sign-up).
-- Written defensively: a failing trigger on auth.users blocks every sign-up.
create function public.bind_member() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  begin
    update public.members
      set account = new.id
      where email = lower(new.email) and account is null
        and new.email_confirmed_at is not null;
  exception when others then
    raise warning 'bind_member: %', sqlerrm;
  end;
  return new;
end;
$$;

revoke execute on function public.bind_member() from public, anon, authenticated;

create trigger bind_member_after_user_created
  after insert on auth.users
  for each row execute function public.bind_member();
