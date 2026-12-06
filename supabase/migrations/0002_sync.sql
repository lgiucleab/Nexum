-- Nexum end-to-end encrypted sync: tables, row-level security and the only
-- functions clients may write through.
--
-- The server is dumb storage. It sees record ids, epochs, client timestamps,
-- deletion flags, sizes and public keys; every record body is ciphertext. It
-- enforces only ordering rules (epochs, last-writer-wins, final deletion,
-- trust-list compare-and-swap, pairing states). Signatures, pairing codes and
-- decryption are checked by the clients, so this schema can't add a key or a
-- device on its own.
--
-- The user is always the `sub` claim of the caller's Clerk session token
-- (`auth.jwt()->>'sub'`), never a function argument. `authenticated` may only
-- SELECT its own rows. Every write goes through a SECURITY DEFINER function
-- with an empty search_path and fully qualified names. Errors that clients
-- act on use PostgREST status codes: SQLSTATE PT409 is HTTP 409 (conflict:
-- re-read and retry), PT410 is HTTP 410 (the user's data was wiped since the
-- client's generation), PT400 is HTTP 400 (malformed input).
--
-- Realtime: no sync table is in the `supabase_realtime` publication, because
-- Postgres Changes doesn't apply RLS to DELETE events and the old row carries
-- the primary key (user_id, id). Instead a trigger on `records` sends an empty
-- Broadcast message, event `pull`, on the private topic `sync:<user id>`, and a
-- policy on `realtime.messages` lets a user join only their own topic. The
-- sync client (Task 7) subscribes to that private topic and pulls when pinged.
--
-- The rules here are mirrored by src-tauri/src/sync/fake_server.rs and tested
-- by src-tauri/tests/sync_contract.rs and supabase/tests/sync_test.sql.

-- The phase 3 auth spike's table, if the spike was ever applied.
drop table if exists public.spike_notes;

-- ------------------------------------------------------------------ tables

-- Per-user counters. Kept by a wipe (generation + 1, epoch unchanged), so a
-- stale device's old-epoch writes stay refused after "Start again".
create table public.users_state (
  user_id text primary key,
  generation bigint not null default 0,
  current_epoch int not null default 0
);

-- Change numbers for `records.seq`, the pull cursor. Writes of one user are
-- serialized (advisory lock in sync_push), so that user's rows commit in seq
-- order and a pull can never skip a row that commits later with a lower seq.
create sequence public.records_seq;

-- Every synced row: a header the server can see and a sealed body.
create table public.records (
  user_id text not null,
  id uuid not null,
  epoch int not null,
  updated_at bigint not null,
  deleted boolean not null default false,
  sealed bytea not null,
  seq bigint not null default nextval('public.records_seq'),
  primary key (user_id, id)
);
create index records_pull on public.records (user_id, seq);

-- The signed device trust list (verified by clients; stored as sent).
create table public.trust (
  user_id text primary key,
  version bigint not null,
  list jsonb not null
);

-- Pairing requests from new devices.
create table public.devices (
  user_id text not null,
  id uuid not null default gen_random_uuid(),
  device_id uuid not null,
  device jsonb not null,
  commitment text not null,
  approver text,
  approver_nonce text,
  revealed_nonce text,
  state text not null default 'pending'
    check (state in ('pending', 'answered', 'revealed', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- Epoch keys wrapped to one device and signed (device nil = recovery).
create table public.device_keys (
  user_id text not null,
  device_id uuid not null,
  epoch int not null,
  handout jsonb not null,
  primary key (user_id, device_id, epoch)
);

-- The recovery key's public halves (also kept, signed, in the trust list).
create table public.recovery (
  user_id text primary key,
  public_key jsonb not null
);

-- --------------------------------------------- row-level security, grants

do $$
declare
  t text;
begin
  foreach t in array array['users_state', 'records', 'trust', 'devices', 'device_keys', 'recovery'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy own_rows on public.%I for select to authenticated '
      'using (user_id = (select auth.jwt() ->> ''sub''))', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
  end loop;
end $$;
revoke all on sequence public.records_seq from public, anon, authenticated;

-- Realtime "pull now" pings: private Broadcast only (see the header).
create policy nexum_sync_topic on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and realtime.topic() = 'sync:' || (select auth.jwt() ->> 'sub'));

-- Sends one empty `pull` message per user per transaction (a push of 200
-- records pings once). realtime.send writes to realtime.messages in this
-- transaction, so nothing goes out unless the write commits.
create function public.sync_ping() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  uid text := coalesce(new.user_id, old.user_id);
begin
  if current_setting('nexum.pinged', true) is distinct from uid then
    perform set_config('nexum.pinged', uid, true);
    perform realtime.send('{}'::jsonb, 'pull', 'sync:' || uid, true);
  end if;
  return null;
end $$;

create trigger records_ping after insert or update or delete on public.records
  for each row execute function public.sync_ping();

-- --------------------------------------------------------------- helpers

-- The caller's user id; refuses a token without `sub`.
create function public.sync_user() returns text
language plpgsql stable set search_path = '' as $$
declare
  uid text := auth.jwt() ->> 'sub';
begin
  if uid is null or uid = '' then
    raise sqlstate 'PT401' using message = 'no user in token';
  end if;
  return uid;
end $$;

-- Serializes one user's writes and makes sure their counters row exists.
-- Runs as its caller (always a SECURITY DEFINER function below).
create function public.sync_lock(uid text) returns void
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('nexum.sync:' || uid));
  insert into public.users_state (user_id) values (uid) on conflict do nothing;
end $$;

-- ----------------------------------------------------------------- records

-- Variables and parameters never share a name with a column they could be
-- confused with, and ON CONFLICT names the constraint, because PL/pgSQL
-- refuses ambiguous names.

-- Upserts up to 200 records. A `generation` other than the user's means the
-- data was wiped since the client last looked: PT410, nothing written (a stale
-- device must never re-upload). Per record: an epoch other than the current
-- one is refused; a live write to a deleted id is refused (deletion is final); an
-- older updated_at is refused; an equal one is accepted without a write.
-- Returns {now: server ms, accepted: [ids]}.
create function public.sync_push(generation bigint, records jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.sync_user();
  cur int;
  gen bigint;
  r jsonb;
  rid uuid;
  rep int;
  rup bigint;
  rdel boolean;
  prev public.records;
  accepted uuid[] := '{}';
begin
  if jsonb_typeof(sync_push.records) is distinct from 'array'
     or jsonb_array_length(sync_push.records) > 200 then
    raise sqlstate 'PT400' using message = 'push takes an array of at most 200 records';
  end if;
  perform public.sync_lock(uid);
  select s.current_epoch, s.generation into cur, gen from public.users_state s where s.user_id = uid;
  if gen <> sync_push.generation then
    raise sqlstate 'PT410' using message = format('synced data was wiped (generation %s)', gen);
  end if;
  for r in select value from jsonb_array_elements(sync_push.records) loop
    rid := (r ->> 'id')::uuid;
    rep := (r ->> 'epoch')::int;
    rup := (r ->> 'updated_at')::bigint;
    rdel := (r ->> 'deleted')::boolean;
    if rep <> cur then
      continue;
    end if;
    select * into prev from public.records t where t.user_id = uid and t.id = rid;
    if found then
      if (prev.deleted and not rdel) or rup < prev.updated_at then
        continue;
      end if;
      if rup > prev.updated_at then
        update public.records t
          set epoch = rep, updated_at = rup, deleted = rdel,
              sealed = decode(r ->> 'sealed', 'base64'),
              seq = nextval('public.records_seq')
          where t.user_id = uid and t.id = rid;
      end if;
    else
      insert into public.records (user_id, id, epoch, updated_at, deleted, sealed)
        values (uid, rid, rep, rup, rdel, decode(r ->> 'sealed', 'base64'));
    end if;
    accepted := accepted || rid;
  end loop;
  return jsonb_build_object(
    'now', (extract(epoch from now()) * 1000)::bigint,
    'accepted', to_jsonb(accepted));
end $$;

-- Records with seq > after, oldest first, at most min(lim, 500).
-- Returns {generation, records: [...], cursor: last seq or after}.
create function public.sync_pull(after bigint, lim int) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'generation', coalesce(
      (select s.generation from public.users_state s where s.user_id = public.sync_user()), 0),
    'records', coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'epoch', t.epoch, 'updated_at', t.updated_at, 'deleted', t.deleted,
      -- encode() wraps base64 every 76 characters; clients want one line.
      'sealed', translate(encode(t.sealed, 'base64'), E'\n', '')) order by t.seq), '[]'::jsonb),
    'cursor', coalesce(max(t.seq), sync_pull.after))
  from (
    select * from public.records r
    where r.user_id = public.sync_user() and r.seq > sync_pull.after
    order by r.seq
    limit least(greatest(sync_pull.lim, 0), 500)
  ) t
$$;

-- -------------------------------------------------------------- epochs, state

-- Starts `epoch` (must be current_epoch + 1) and stores its handouts plus the
-- recovery handout (device nil). All must carry this epoch.
create function public.sync_rotate(epoch int, handouts jsonb, recovery jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.sync_user();
  cur int;
begin
  perform public.sync_lock(uid);
  select s.current_epoch into cur from public.users_state s where s.user_id = uid;
  if sync_rotate.epoch is distinct from cur + 1 then
    raise sqlstate 'PT409' using message = format('epoch %s is not %s + 1', sync_rotate.epoch, cur);
  end if;
  if jsonb_typeof(sync_rotate.handouts) is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(sync_rotate.handouts) h
                where (h.value ->> 'epoch')::int is distinct from sync_rotate.epoch
                   or (h.value ->> 'device')::uuid = '00000000-0000-0000-0000-000000000000')
     or (select count(*) <> count(distinct h.value ->> 'device')
         from jsonb_array_elements(sync_rotate.handouts) h)
     or (sync_rotate.recovery ->> 'epoch')::int is distinct from sync_rotate.epoch
     or (sync_rotate.recovery ->> 'device')::uuid is distinct from '00000000-0000-0000-0000-000000000000' then
    raise sqlstate 'PT400' using message = 'handouts must match the epoch, one per device';
  end if;
  insert into public.device_keys (user_id, device_id, epoch, handout)
    select uid, (h.value ->> 'device')::uuid, sync_rotate.epoch, h.value
    from jsonb_array_elements(sync_rotate.handouts || jsonb_build_array(sync_rotate.recovery)) h
    on conflict on constraint device_keys_pkey do update set handout = excluded.handout;
  update public.users_state s set current_epoch = sync_rotate.epoch where s.user_id = uid;
end $$;

-- {generation, current_epoch}; zeros before the first write.
create function public.sync_state() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'generation', coalesce(max(s.generation), 0),
    'current_epoch', coalesce(max(s.current_epoch), 0))
  from public.users_state s where s.user_id = public.sync_user()
$$;

-- Deletes every row of the user in every table and bumps the generation.
create function public.sync_wipe() returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.sync_user();
begin
  perform public.sync_lock(uid);
  delete from public.records t where t.user_id = uid;
  delete from public.trust t where t.user_id = uid;
  delete from public.devices t where t.user_id = uid;
  delete from public.device_keys t where t.user_id = uid;
  delete from public.recovery t where t.user_id = uid;
  update public.users_state s set generation = s.generation + 1 where s.user_id = uid;
end $$;

-- -------------------------------------------------------------- trust list

-- The stored trust list, or null.
create function public.sync_trust_get() returns jsonb
language sql stable set search_path = '' as $$
  select t.list from public.trust t where t.user_id = public.sync_user()
$$;

-- Compare-and-swap: stores `list` only if the stored version (0 when none)
-- equals expected_version and the list grows. A lost race is PT409.
create function public.sync_trust_put(expected_version bigint, list jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.sync_user();
  cur bigint;
  newv bigint := (sync_trust_put.list ->> 'version')::bigint;
begin
  perform public.sync_lock(uid);
  select coalesce(max(t.version), 0) into cur from public.trust t where t.user_id = uid;
  if cur <> sync_trust_put.expected_version then
    raise sqlstate 'PT409' using message = format('trust list is at version %s', cur);
  end if;
  if newv is null or newv <= cur then
    raise sqlstate 'PT400' using message = 'trust list must grow';
  end if;
  insert into public.trust (user_id, version, list) values (uid, newv, sync_trust_put.list)
    on conflict on constraint trust_pkey do update set version = excluded.version, list = excluded.list;
end $$;

-- ----------------------------------------------------------------- pairing

-- Posts a pairing request (device = DevicePublic JSON, commitment base64).
-- Returns the request id.
create function public.sync_device_request(device jsonb, commitment text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.sync_user();
  rid uuid;
begin
  insert into public.devices (user_id, device_id, device, commitment)
    values (uid, (sync_device_request.device ->> 'id')::uuid,
            sync_device_request.device, sync_device_request.commitment)
    returning id into rid;
  return to_jsonb(rid);
end $$;

-- An existing device answers a pending request with its signing key and nonce.
create function public.sync_device_answer(request uuid, approver text, nonce text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.devices d
    set approver = sync_device_answer.approver, approver_nonce = sync_device_answer.nonce,
        state = 'answered'
    where d.user_id = public.sync_user() and d.id = sync_device_answer.request
      and d.state = 'pending';
  if not found then
    raise sqlstate 'PT409' using message = 'pairing request is missing or not pending';
  end if;
end $$;

-- The new device reveals its nonce on an answered request.
create function public.sync_device_reveal(request uuid, nonce text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.devices d
    set revealed_nonce = sync_device_reveal.nonce, state = 'revealed'
    where d.user_id = public.sync_user() and d.id = sync_device_reveal.request
      and d.state = 'answered';
  if not found then
    raise sqlstate 'PT409' using message = 'pairing request is missing or not answered';
  end if;
end $$;

-- Approves a revealed request and stores the new device's handouts (all must
-- be for that device). Approving an approved request is a no-op.
create function public.sync_device_approve(request uuid, handouts jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.sync_user();
  req public.devices;
begin
  select * into req from public.devices d
    where d.user_id = uid and d.id = sync_device_approve.request for update;
  if not found then
    raise sqlstate 'PT409' using message = 'no such pairing request';
  end if;
  if req.state = 'approved' then
    return;
  end if;
  if req.state <> 'revealed' then
    raise sqlstate 'PT409' using message = format('pairing request is %s', req.state);
  end if;
  if jsonb_typeof(sync_device_approve.handouts) is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(sync_device_approve.handouts) h
                where (h.value ->> 'device')::uuid is distinct from req.device_id)
     or (select count(*) <> count(distinct h.value ->> 'epoch')
         from jsonb_array_elements(sync_device_approve.handouts) h) then
    raise sqlstate 'PT400' using message = 'handouts must be for the requesting device, one per epoch';
  end if;
  insert into public.device_keys (user_id, device_id, epoch, handout)
    select uid, req.device_id, (h.value ->> 'epoch')::int, h.value
    from jsonb_array_elements(sync_device_approve.handouts) h
    on conflict on constraint device_keys_pkey do update set handout = excluded.handout;
  update public.devices d set state = 'approved' where d.user_id = uid and d.id = req.id;
end $$;

-- Rejects a request that isn't approved.
create function public.sync_device_reject(request uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.devices d set state = 'rejected'
    where d.user_id = public.sync_user() and d.id = sync_device_reject.request
      and d.state <> 'approved';
  if not found then
    raise sqlstate 'PT409' using message = 'pairing request is approved or missing';
  end if;
end $$;

-- Drops a device's requests and handouts (the signed trust list does the rest).
create function public.sync_device_remove(device uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  uid text := public.sync_user();
begin
  if sync_device_remove.device = '00000000-0000-0000-0000-000000000000' then
    raise sqlstate 'PT400' using message = 'the recovery entry cannot be removed';
  end if;
  delete from public.devices d where d.user_id = uid and d.device_id = sync_device_remove.device;
  delete from public.device_keys k where k.user_id = uid and k.device_id = sync_device_remove.device;
end $$;

-- Every pairing request of the user, oldest first.
create function public.sync_devices() returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', d.id, 'device', d.device, 'commitment', d.commitment,
    'approver', d.approver, 'approver_nonce', d.approver_nonce,
    'revealed_nonce', d.revealed_nonce, 'state', d.state,
    'created_at', (extract(epoch from d.created_at) * 1000)::bigint)
    order by d.created_at, d.id), '[]'::jsonb)
  from public.devices d where d.user_id = public.sync_user()
$$;

-- Handouts for one device (nil = recovery), by epoch.
create function public.sync_handouts(device uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(k.handout order by k.epoch), '[]'::jsonb)
  from public.device_keys k
  where k.user_id = public.sync_user() and k.device_id = sync_handouts.device
$$;

-- ---------------------------------------------------------------- recovery

-- The recovery publics, or null.
create function public.sync_recovery_get() returns jsonb
language sql stable set search_path = '' as $$
  select r.public_key from public.recovery r where r.user_id = public.sync_user()
$$;

-- Stores the recovery publics (their id must be the nil uuid).
create function public.sync_recovery_put(public_key jsonb) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if (sync_recovery_put.public_key ->> 'id')::uuid is distinct from '00000000-0000-0000-0000-000000000000' then
    raise sqlstate 'PT400' using message = 'recovery id must be nil';
  end if;
  insert into public.recovery (user_id, public_key)
    values (public.sync_user(), sync_recovery_put.public_key)
    on conflict on constraint recovery_pkey do update set public_key = excluded.public_key;
end $$;

-- ------------------------------------------------------ function privileges

-- Only signed-in users may call the functions (Postgres grants EXECUTE to
-- PUBLIC by default, and Supabase also to anon). sync_lock (takes a user id
-- argument) and the trigger function sync_ping are internal: nobody calls them.
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'sync\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    if f not in ('public.sync_lock(text)'::regprocedure, 'public.sync_ping()'::regprocedure) then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end $$;
