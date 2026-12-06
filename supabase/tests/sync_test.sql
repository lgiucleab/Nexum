-- pgTAP tests for supabase/migrations/0002_sync.sql, run with `supabase test db`.
-- They mirror the scenario list of src-tauri/tests/sync_contract.rs (same
-- names), plus the privilege checks only Postgres can show: no direct writes,
-- no calls from anon, no call to the internal sync_lock, no sync table in the
-- Realtime publication. Every scenario uses
-- its own user (the `sub` claim), and the whole file rolls back.

begin;
create extension if not exists pgtap with schema extensions;
select plan(73);

set local role authenticated;

-- ------------------------------------------------- old_epoch_write_refused
select set_config('request.jwt.claims', '{"sub":"old_epoch","role":"authenticated"}', true);
select lives_ok($$select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}')$$,
  'old_epoch_write_refused: rotate to 1');
select lives_ok($$select public.sync_rotate(2, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":2}')$$,
  'old_epoch_write_refused: rotate to 2');
select is(
  public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000001","epoch":1,"updated_at":10,"deleted":false,"sealed":"b2xk"},
                     {"id":"10000000-0000-0000-0000-000000000002","epoch":2,"updated_at":10,"deleted":false,"sealed":"bmV3"},
                     {"id":"10000000-0000-0000-0000-000000000012","epoch":3,"updated_at":10,"deleted":false,"sealed":"ZnV0"}]') -> 'accepted',
  '["10000000-0000-0000-0000-000000000002"]'::jsonb,
  'old_epoch_write_refused: only the current-epoch record is accepted (not older, not newer)');
select is((select count(*)::int from public.records), 1, 'old_epoch_write_refused: one row stored');

-- ------------------------------------------------ deleted_id_cannot_return
select set_config('request.jwt.claims', '{"sub":"deleted","role":"authenticated"}', true);
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select is(
  public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000003","epoch":1,"updated_at":10,"deleted":true,"sealed":"bQ=="}]') -> 'accepted',
  '["10000000-0000-0000-0000-000000000003"]'::jsonb, 'deleted_id_cannot_return: marker accepted');
select is(
  public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000003","epoch":1,"updated_at":20,"deleted":false,"sealed":"cg=="}]') -> 'accepted',
  '[]'::jsonb, 'deleted_id_cannot_return: newer live write refused');
select ok((select deleted and updated_at = 10 from public.records),
  'deleted_id_cannot_return: the marker stays');

-- ------------------------------------------------ older_updated_at_is_noop
select set_config('request.jwt.claims', '{"sub":"older","role":"authenticated"}', true);
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000004","epoch":1,"updated_at":20,"deleted":false,"sealed":"bmV3ZXI="}]');
select is(
  public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000004","epoch":1,"updated_at":10,"deleted":false,"sealed":"b2xkZXI="}]') -> 'accepted',
  '[]'::jsonb, 'older_updated_at_is_noop: older write refused');
select is((select sealed from public.records), convert_to('newer', 'UTF8'),
  'older_updated_at_is_noop: newer body kept');

-- ------------------------------------------- same_updated_at_is_idempotent
select set_config('request.jwt.claims', '{"sub":"same","role":"authenticated"}', true);
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select is(
  public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000005","epoch":1,"updated_at":20,"deleted":false,"sealed":"cw=="}]') -> 'accepted',
  '["10000000-0000-0000-0000-000000000005"]'::jsonb, 'same_updated_at_is_idempotent: first push accepted');
select set_config('nexum.test_seq', (select seq::text from public.records), true);
select is(
  public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000005","epoch":1,"updated_at":20,"deleted":false,"sealed":"cw=="}]') -> 'accepted',
  '["10000000-0000-0000-0000-000000000005"]'::jsonb, 'same_updated_at_is_idempotent: repeat accepted');
select is((select seq::text from public.records), current_setting('nexum.test_seq'),
  'same_updated_at_is_idempotent: change number unchanged');

-- ----------------------------------------------- rotate_must_be_next_epoch
select set_config('request.jwt.claims', '{"sub":"rotate","role":"authenticated"}', true);
select throws_ok($$select public.sync_rotate(2, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":2}')$$,
  'PT409', null, 'rotate_must_be_next_epoch: skipping an epoch is a conflict');
select lives_ok($$select public.sync_rotate(1, '[{"device":"30000000-0000-0000-0000-000000000001","epoch":1}]',
  '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}')$$, 'rotate_must_be_next_epoch: next epoch works');
select throws_ok($$select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}')$$,
  'PT409', null, 'rotate_must_be_next_epoch: repeating an epoch is a conflict');
select throws_ok($$select public.sync_rotate(2, '[{"device":"30000000-0000-0000-0000-000000000001","epoch":1}]',
  '{"device":"00000000-0000-0000-0000-000000000000","epoch":2}')$$,
  'PT400', null, 'rotate_must_be_next_epoch: handouts must carry the epoch');
select is((public.sync_state() ->> 'current_epoch')::int, 1, 'rotate_must_be_next_epoch: epoch is 1');
select is(jsonb_array_length(public.sync_handouts('30000000-0000-0000-0000-000000000001')), 1,
  'rotate_must_be_next_epoch: device handout stored');
select is(public.sync_handouts('00000000-0000-0000-0000-000000000000') -> 0 ->> 'epoch', '1',
  'rotate_must_be_next_epoch: recovery handout stored');

-- --------------------------------------------------- wipe_bumps_generation
select set_config('request.jwt.claims', '{"sub":"wipe","role":"authenticated"}', true);
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select public.sync_trust_put(0, '{"entries":[],"version":2}');
select public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000006","epoch":1,"updated_at":1,"deleted":false,"sealed":"eA=="}]');
select public.sync_recovery_put('{"id":"00000000-0000-0000-0000-000000000000","kem":"aw==","sign":"cw=="}');
select public.sync_device_request('{"id":"20000000-0000-0000-0000-000000000006","kem":"aw==","sign":"cw=="}', 'Yw==');
select lives_ok($$select public.sync_wipe()$$, 'wipe_bumps_generation: wipe runs');
select is(public.sync_state(), '{"generation":1,"current_epoch":1}'::jsonb,
  'wipe_bumps_generation: generation + 1, epoch kept');
select is(public.sync_pull(0, 500), '{"generation":1,"records":[],"cursor":0}'::jsonb,
  'wipe_bumps_generation: no records, new generation');
select ok(public.sync_trust_get() is null, 'wipe_bumps_generation: trust list gone');
select ok(public.sync_recovery_get() is null, 'wipe_bumps_generation: recovery gone');
select is(public.sync_devices(), '[]'::jsonb, 'wipe_bumps_generation: requests gone');
select is(public.sync_handouts('00000000-0000-0000-0000-000000000000'), '[]'::jsonb,
  'wipe_bumps_generation: handouts gone');

-- ------------------------------------------------------- rows_are_per_user
select set_config('request.jwt.claims', '{"sub":"user_a","role":"authenticated"}', true);
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000007","epoch":1,"updated_at":5,"deleted":false,"sealed":"YQ=="}]');
select public.sync_trust_put(0, '{"entries":[],"version":2}');
select set_config('request.jwt.claims', '{"sub":"user_b","role":"authenticated"}', true);
select is((select count(*)::int from public.records), 0, 'rows_are_per_user: b sees none of a''s rows');
select is((select count(*)::int from public.users_state), 0, 'rows_are_per_user: b sees no counters yet');
select is(public.sync_pull(0, 500) -> 'records', '[]'::jsonb, 'rows_are_per_user: b pulls nothing');
select ok(public.sync_trust_get() is null, 'rows_are_per_user: b sees no trust list');
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select is(
  public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000007","epoch":1,"updated_at":9,"deleted":true,"sealed":"Yg=="}]') -> 'accepted',
  '["10000000-0000-0000-0000-000000000007"]'::jsonb, 'rows_are_per_user: same id is b''s own row');
select lives_ok($$select public.sync_wipe()$$, 'rows_are_per_user: b wipes');
select throws_ok($$insert into public.records (user_id, id, epoch, updated_at, sealed)
  values ('user_b', gen_random_uuid(), 1, 1, '\x00')$$, '42501', null, 'rows_are_per_user: no direct insert');
select throws_ok($$update public.records set deleted = true$$, '42501', null, 'rows_are_per_user: no direct update');
select throws_ok($$delete from public.users_state$$, '42501', null, 'rows_are_per_user: no direct delete');
select throws_ok($$select public.sync_lock('user_a')$$, '42501', null, 'rows_are_per_user: sync_lock is internal');
select set_config('request.jwt.claims', '{"sub":"user_a","role":"authenticated"}', true);
select is(public.sync_pull(0, 500) -> 'records' -> 0 ->> 'sealed', 'YQ==', 'rows_are_per_user: a''s row untouched');
select is(public.sync_trust_get() ->> 'version', '2', 'rows_are_per_user: a''s trust list untouched');
reset role;
set local role anon;
select throws_ok($$select public.sync_state()$$, '42501', null, 'rows_are_per_user: anon may not call');
select throws_ok($$select count(*) from public.records$$, '42501', null, 'rows_are_per_user: anon reads nothing');
reset role;
set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$select public.sync_wipe()$$, 'PT401', null, 'rows_are_per_user: a token without sub is refused');

-- ------------------------------------------- trust_put_is_compare_and_swap
select set_config('request.jwt.claims', '{"sub":"trust","role":"authenticated"}', true);
select lives_ok($$select public.sync_trust_put(0, '{"entries":[],"version":2}')$$,
  'trust_put_is_compare_and_swap: first put');
select throws_ok($$select public.sync_trust_put(0, '{"entries":[],"version":2}')$$, 'PT409', null,
  'trust_put_is_compare_and_swap: stale version is a conflict');
select throws_ok($$select public.sync_trust_put(2, '{"entries":[],"version":2}')$$, 'PT400', null,
  'trust_put_is_compare_and_swap: the list must grow');
select lives_ok($$select public.sync_trust_put(2, '{"entries":[],"version":3}')$$,
  'trust_put_is_compare_and_swap: append');
select is(public.sync_trust_get() ->> 'version', '3', 'trust_put_is_compare_and_swap: stored');

-- ----------------------------------------------------- device_pairing_flow
select set_config('request.jwt.claims', '{"sub":"pairing","role":"authenticated"}', true);
select set_config('nexum.test_req', public.sync_device_request(
  '{"id":"20000000-0000-0000-0000-000000000009","kem":"aw==","sign":"cw=="}', 'Y29tbWl0') #>> '{}', true);
select is(public.sync_devices() -> 0 ->> 'state', 'pending', 'device_pairing_flow: pending');
select throws_ok($$select public.sync_device_approve(current_setting('nexum.test_req')::uuid,
  '[{"device":"20000000-0000-0000-0000-000000000009","epoch":1}]')$$, 'PT409', null,
  'device_pairing_flow: approve before reveal is a conflict');
select lives_ok($$select public.sync_device_answer(current_setting('nexum.test_req')::uuid, 'YXBw', 'bjE=')$$,
  'device_pairing_flow: answer');
select lives_ok($$select public.sync_device_reveal(current_setting('nexum.test_req')::uuid, 'bjI=')$$,
  'device_pairing_flow: reveal');
select is(((public.sync_devices() -> 0) - 'created_at') - 'id',
  '{"device":{"id":"20000000-0000-0000-0000-000000000009","kem":"aw==","sign":"cw=="},"commitment":"Y29tbWl0",
    "approver":"YXBw","approver_nonce":"bjE=","revealed_nonce":"bjI=","state":"revealed"}'::jsonb,
  'device_pairing_flow: revealed request');
select throws_ok($$select public.sync_device_approve(current_setting('nexum.test_req')::uuid,
  '[{"device":"20000000-0000-0000-0000-0000000000ff","epoch":1}]')$$, 'PT400', null,
  'device_pairing_flow: handouts must be for the requesting device');
select lives_ok($$select public.sync_device_approve(current_setting('nexum.test_req')::uuid,
  '[{"device":"20000000-0000-0000-0000-000000000009","epoch":1}]')$$, 'device_pairing_flow: approve');
select lives_ok($$select public.sync_device_approve(current_setting('nexum.test_req')::uuid,
  '[{"device":"20000000-0000-0000-0000-000000000009","epoch":1}]')$$, 'device_pairing_flow: approve again is a no-op');
select is(jsonb_array_length(public.sync_handouts('20000000-0000-0000-0000-000000000009')), 1,
  'device_pairing_flow: handout stored');
select throws_ok($$select public.sync_device_reject(current_setting('nexum.test_req')::uuid)$$, 'PT409', null,
  'device_pairing_flow: an approved request cannot be rejected');
select lives_ok($$select public.sync_device_remove('20000000-0000-0000-0000-000000000009')$$,
  'device_pairing_flow: remove');
select is(public.sync_devices(), '[]'::jsonb, 'device_pairing_flow: request gone');

-- ------------------------------------------------------- pull_pages_by_seq
select set_config('request.jwt.claims', '{"sub":"pages","role":"authenticated"}', true);
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select public.sync_push(0, (select jsonb_agg(jsonb_build_object(
  'id', gen_random_uuid(), 'epoch', 1, 'updated_at', i, 'deleted', false,
  -- 100 bytes: longer than one 76-character base64 line.
  'sealed', translate(encode(convert_to(repeat('x', 100), 'UTF8'), 'base64'), E'\n', '')))
  from generate_series(1, 3) i));
select is(jsonb_array_length(public.sync_pull(0, 2) -> 'records'), 2, 'pull_pages_by_seq: first page');
select is(jsonb_array_length(public.sync_pull((public.sync_pull(0, 2) ->> 'cursor')::bigint, 2) -> 'records'), 1,
  'pull_pages_by_seq: second page');
select ok(position(E'\n' in (public.sync_pull(0, 1) -> 'records' -> 0 ->> 'sealed')) = 0,
  'pull_pages_by_seq: sealed comes back on one line');
select throws_ok($$select public.sync_push(0, (select jsonb_agg(jsonb_build_object(
  'id', gen_random_uuid(), 'epoch', 1, 'updated_at', 1, 'deleted', false, 'sealed', 'eA=='))
  from generate_series(1, 201)))$$, 'PT400', null, 'pull_pages_by_seq: push over 200 is refused');

-- ---------------------------- push_after_wipe_with_old_generation_is_refused
select set_config('request.jwt.claims', '{"sub":"stale","role":"authenticated"}', true);
select public.sync_rotate(1, '[]', '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}');
select public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000010","epoch":1,"updated_at":1,"deleted":true,"sealed":"bQ=="}]');
select public.sync_wipe();
select throws_ok($$select public.sync_push(0, '[{"id":"10000000-0000-0000-0000-000000000010","epoch":1,"updated_at":2,"deleted":false,"sealed":"cw=="}]')$$,
  'PT410', null, 'push_after_wipe_with_old_generation_is_refused: old generation is refused');
select is((select count(*)::int from public.records), 0,
  'push_after_wipe_with_old_generation_is_refused: nothing written');
select is(
  public.sync_push(1, '[{"id":"10000000-0000-0000-0000-000000000010","epoch":1,"updated_at":3,"deleted":false,"sealed":"Zg=="}]') -> 'accepted',
  '["10000000-0000-0000-0000-000000000010"]'::jsonb,
  'push_after_wipe_with_old_generation_is_refused: current generation works');

-- --------------------------------------------- missing_request_is_conflict
select set_config('request.jwt.claims', '{"sub":"missing","role":"authenticated"}', true);
select throws_ok($$select public.sync_device_answer('40000000-0000-0000-0000-000000000001', 'YQ==', 'bg==')$$,
  'PT409', null, 'missing_request_is_conflict: answer');
select throws_ok($$select public.sync_device_reveal('40000000-0000-0000-0000-000000000001', 'bg==')$$,
  'PT409', null, 'missing_request_is_conflict: reveal');
select throws_ok($$select public.sync_device_reject('40000000-0000-0000-0000-000000000001')$$,
  'PT409', null, 'missing_request_is_conflict: reject');
select throws_ok($$select public.sync_device_approve('40000000-0000-0000-0000-000000000001', '[]')$$,
  'PT409', null, 'missing_request_is_conflict: approve');

-- ------------------------------------------ duplicate_handouts_are_invalid
select set_config('request.jwt.claims', '{"sub":"dupes","role":"authenticated"}', true);
select throws_ok($$select public.sync_rotate(1,
  '[{"device":"30000000-0000-0000-0000-000000000002","epoch":1},{"device":"30000000-0000-0000-0000-000000000002","epoch":1}]',
  '{"device":"00000000-0000-0000-0000-000000000000","epoch":1}')$$,
  'PT400', null, 'duplicate_handouts_are_invalid: rotate refuses a repeated device');
select is((public.sync_state() ->> 'current_epoch')::int, 0, 'duplicate_handouts_are_invalid: epoch unchanged');
select set_config('nexum.test_req', public.sync_device_request(
  '{"id":"20000000-0000-0000-0000-000000000010","kem":"aw==","sign":"cw=="}', 'Yw==') #>> '{}', true);
select public.sync_device_answer(current_setting('nexum.test_req')::uuid, 'YQ==', 'bjE=');
select public.sync_device_reveal(current_setting('nexum.test_req')::uuid, 'bjI=');
select throws_ok($$select public.sync_device_approve(current_setting('nexum.test_req')::uuid,
  '[{"device":"20000000-0000-0000-0000-000000000010","epoch":1},{"device":"20000000-0000-0000-0000-000000000010","epoch":1}]')$$,
  'PT400', null, 'duplicate_handouts_are_invalid: approve refuses a repeated epoch');

-- ----------------------------------------------------------------- realtime
select is((select count(*)::int from pg_publication_tables
           where pubname = 'supabase_realtime' and schemaname = 'public'
             and tablename in ('records', 'trust', 'devices', 'device_keys', 'recovery', 'users_state')),
  0, 'realtime: no sync table is in the publication (pings are private broadcasts)');

select * from finish();
rollback;
