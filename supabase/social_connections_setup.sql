-- Apply this once to an existing Supabase project before deploying social feeds.
-- OAuth credentials remain inaccessible to browser-authenticated users.

alter table public.feeds add column if not exists platform text;
alter table public.feeds add column if not exists provider text;

create table if not exists public.social_connections (
  user_id uuid not null references auth.users on delete cascade,
  provider text not null check (provider in ('instagram', 'tiktok', 'pinterest')),
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  profile jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, provider)
);

alter table public.social_connections enable row level security;
revoke all on public.social_connections from anon, authenticated;
grant all on public.social_connections to service_role;
