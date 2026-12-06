-- Spike for phase 3 sync: one table whose rows only their owner can see.
-- The owner is the `sub` claim of the caller's token (the Clerk user id).
create table public.spike_notes (
  id uuid primary key default gen_random_uuid(),
  owner_id text not null default (auth.jwt() ->> 'sub'),
  body text not null default '',
  created_at timestamptz not null default now()
);

alter table public.spike_notes enable row level security;

create policy "owner only" on public.spike_notes
  for all
  using (owner_id = (auth.jwt() ->> 'sub'))
  with check (owner_id = (auth.jwt() ->> 'sub'));
