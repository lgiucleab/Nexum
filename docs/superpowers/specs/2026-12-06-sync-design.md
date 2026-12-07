# Phase 3: end-to-end encrypted sync

> Superseded in part on 2026-12-07: the server (Supabase) and sign-in (Clerk) parts are replaced by a Cloudflare Worker with Better Auth, see `2026-12-07-cloudflare-sync-design.md`. Encryption, keys and devices are unchanged.

Status: design, reviewed by a builder check; owner decisions recorded below. Parent spec: `docs/DESIGN.md` §6 ("Network traffic", "Cross-device sync", "Nexum account", "Sync-ready storage"), decided by the owner on 2026-12-06.

## Intent

The owner wants their Nexum chats on every machine they use (macOS, Windows, Linux), without Supabase, Clerk or anyone but their own devices ever being able to read them, and with a secure way to get everything back if every device is lost.

## Goals

- **Nexum account:** sign in to Nexum (not to the CLIs) with Clerk. It only proves who the user is.
- **What syncs (owner approved):**
  - projects: name only; the folder is per device,
  - sessions and their full message history,
  - accounts: client, name and color only,
  - saved commands,
  - one layout per project. Engineer's call: panes pointing at something not on this device (a terminal, a session from elsewhere) show as an empty pane; remote sessions in panes open read-only,
  - deletions, as encrypted "deleted" markers.
- **What never syncs:**
  - CLI credentials and CLI config folders (rule 2),
  - an account's `config_dir`, a session's `worktree_path`, `cli_session_id` and live `status`,
  - usage snapshots, permission rules and queue items. Permission rules are left out by the engineer's call: an "always allow" granted on one machine must not silently apply on another.
- **First join of a device that already has data (owner's decision: offer to merge):**
  - Everything uploads.
  - A one-time screen lists likely matches: projects with the same name, accounts with the same provider and name.
  - Ticked pairs merge into one record, and their sessions, messages, commands and layout move under it. The other record gets a deletion marker. Unticked items stay separate.
  - The id rewrite runs in one local transaction before those records are pushed, so a failure leaves the local data as it was.
- **Projects on another device:** a synced project whose folder isn't set on this device shows "Not on this device · Choose folder…". The choice is saved locally.
- **Accounts on another device:** a synced account with no local login shows "Sign in on this device". Signing in creates the local isolated folder, as adding an account does today.
- **Conflicts (owner approved):**
  - Messages are append-only and never conflict.
  - Every other record is last-writer-wins by the record's own `updated_at`.
- **Timing (owner approved):**
  - Push right after each local change.
  - Pull on start, on window focus and when Supabase Realtime says something changed.
  - Offline changes wait in a local queue and go out later.
- **Continuing a synced chat (owner approved):**
  - A session that came from another device opens read-only, with its full history.
  - "Continue here" starts a new CLI session on an account of this device. Its first message carries a summary made by a one-shot run of that CLI (like "Write with <CLI>" in 1d).
  - The button says the summary uses that account's usage.
- **Recovery (owner's decision: A, a recovery key):**
  - On first setup Nexum shows a recovery key once, to print or keep in a password manager.
  - On a fresh device: sign in with Clerk, type the recovery key, and everything decrypts.
  - Losing the key and every device loses the synced data, by design. The setup screen says so plainly.
- **New devices:**
  - A new device asks to join.
  - An existing device shows the request with a short verification code. The user checks that the code matches the one on the new device, then approves.
  - The sync key moves only through the hybrid ML-KEM-768 + X25519 exchange.
- **Removing a device (owner approved):** Settings → Devices lists the devices. Removing one rotates the sync key, so it can't read anything new. What it already downloaded stays on it.
- **Turning sync off:**
  - Sign out stops syncing and keeps all local data.
  - "Delete synced data" removes everything of this user from Supabase, after a confirmation.

## Non-goals

- **Billing (owner's decision):** sync is free in this phase. One check gates it: a `sync` flag in the user's Clerk public metadata, absent = allowed. The check runs in the app only (engineer's call): with sync free there is nothing to bypass. The billing phase adds the claim to the token and to the RLS policies, with no client change. Billing gets its own phase later.
- Syncing CLI transcripts or resuming a CLI conversation across devices (`--resume` needs the CLI's local files).
- Sharing between different Nexum users.
- A web or mobile client.
- Syncing files of the projects themselves.

## Anti-goals

- Any synced byte that Supabase, Clerk or the network can read: content, project names, account names, message kinds.
- A recovery or pairing path that lets the server insert its own key without the user noticing.
- Keys in the webview: crypto and network run in the Rust backend.
- A synced record that breaks a device on an older Nexum version: unknown record kinds and fields are kept and skipped, not fatal.

## Constraints

- All three OSes, from the first commit of the phase (rule 4).
- English and Spanish for every new string (rule 5).
- The owner creates the Clerk and Supabase projects. Their public identifiers live in the app's build config:
  - Clerk publishable key and frontend API domain,
  - Supabase URL and anon key.

  These are public by design, not secrets. Nothing secret ships in the binary.

- TLS uses the post-quantum hybrid key exchange where the stack supports it: reqwest with rustls on aws-lc-rs, as in phase 2.

## Approaches (owner's decision: 1)

1. **Encrypted records with a change cursor (chosen).**
   - One Supabase table holds every synced row as ciphertext, with a server-assigned change number.
   - Devices push changed records and pull everything after their last change number. Realtime only says "pull now".
   - Storage stays the size of the data. It maps directly onto append-only messages and last-writer-wins records.
2. **Encrypted change log.** Rejected: the log grows forever unless compacted, compaction under E2E means devices rewrite snapshots (most of option 1's work), and a new device replays all history.
3. **Encrypted database snapshots.** Rejected: two machines in use the same day overwrite each other, every change uploads everything, and merging means decrypting and diffing whole databases.

## Design

### Keys

- **Sync key, per epoch:** a random 256-bit key that encrypts records.
  - Epoch 1 is created on first setup. Each device removal creates the next epoch.
  - The previous epochs' keys travel inside an encrypted "keyring" record under the newest key, so a device that receives only the newest key can read old records.
- **Device key pairs:** each device makes two hybrid key pairs on first sign-in.
  - An encryption pair (ML-KEM-768 + X25519).
  - A signing pair (ML-DSA-65 + Ed25519; a signature is valid only when both halves verify). Engineer's call: encryption hides a key but doesn't prove who sent it.
  - The private halves stay in the OS secret store (the store already used for the database key). The public halves are uploaded with the device row.
- **Signed trust list (engineer's call):** every device keeps a local list of trusted device signing keys.
  - The first device trusts itself.
  - A device joins the list only through a pairing the user confirmed, or a recovery.
  - Every key handout, every new epoch and every device removal is signed by a trusted device. A device rejects anything not signed by a key on its list. So the server can't slip in its own sync key or device.
  - The list itself is synced as a signed record, so devices converge on it.
- **Recovery key:** 32 random bytes, shown as words or a grouped code (the builder picks the encoding; it needs a checksum so typos are caught).
  - It is the **seed** of a hybrid encryption pair and a hybrid signing pair, both derived deterministically. The public halves are stored in Supabase and kept, signed, in the trust list. The private halves exist only while the user types the key.
  - Because devices hold the public halves, they can wrap a new epoch's key for recovery without knowing the recovery key.
  - On recovery the device derives the pairs from the typed key. It checks the derived public halves against the stored ones (a mismatch means a wrong key or a tampered server). It then signs itself into the trust list with the recovery signing key, so the other devices accept it.
- **Wrapping a key for a key pair:** both KEMs encapsulate.
  - The two shared secrets are combined with HKDF-SHA-256, bound to both ciphertexts, both public keys and a context string. The result is an AEAD key that encrypts the sync key.
  - The exact combiner follows a published hybrid construction (X-Wing style). The builder names the reference in the code.
- **Records:** AEAD (AES-256-GCM, or XChaCha20-Poly1305 if the chosen library offers it) with a random nonce per write. The associated data binds the record id and epoch, so a ciphertext can't be moved to another row.

### Pairing and verification

1. The new device signs in with Clerk and uploads its public keys as a pending device.
2. An existing device gets the request (Realtime or the next pull) and answers with its own signing public key.
3. Both devices show the same verification code: a hash over the new device's public keys and the approving device's signing key (for example six words or 8 digits). The approving device's dialog says "A new device wants to join". It shows no name, because the new device can't encrypt one yet.
4. The user compares the codes on both screens, approves on the existing device and confirms on the new one.
5. The existing device signs the new device into the trust list, and wraps and signs every epoch key it holds for it. The new device accepts the handout only from the signing key it confirmed.

If the server swapped either key, the codes differ, and both dialogs say not to approve in that case. Recovery needs no comparison: the user types the secret.

### Supabase

- **Auth:** Supabase third-party auth with Clerk. Requests carry a Clerk session token with `role: authenticated`, and RLS restricts every table to `auth.jwt()->>'sub'`.
- **Tables:**
  - `records`: `id uuid`, `user_id`, `epoch int`, `seq bigint` (from a sequence on every insert or update), `updated_at bigint` (client clock; needed for last-writer-wins), `deleted bool`, `body bytea` (the ciphertext; it holds the record's kind and fields).
  - `devices`: `id`, `user_id`, `public_key`, `state` (pending, active, removed), `created_at`, `name_enc` (encrypted after approval).
  - `device_keys`: device id, epoch, wrapped key.
  - `recovery`: user id, recovery public key, and one wrapped key per epoch.
- **Writes:** go through Postgres functions only. Clients get no direct INSERT, UPDATE or DELETE on the tables. The upsert function:
  - applies a write only when the incoming `updated_at` is newer, so an old offline write never beats a newer one;
  - refuses writes under any epoch older than the user's current one. A removed device lacks the new key, so it can no longer write, change or delete anything (engineer's call). Removing a device also revokes its Clerk session;
  - treats a deletion as final: once an id is deleted, later non-deleted writes to it are refused, so an offline rename can't bring a deleted session back.
- **Deletions (engineer's call):** the deleting device writes a deletion marker for the record and every child (a session's messages, a project's sessions, commands and layout). A marker replaces the ciphertext with a tiny encrypted body, so deleted content leaves the server. Markers stay, so late devices learn about them. A device skips records whose parent is gone, such as messages for a deleted session.
- **Accounts deleted on another device:** the local account is hidden, but kept while local sessions still use it, so local history never breaks a foreign key.
- **Wipe generation (engineer's call):** "Delete synced data" removes every row and bumps a per-user `generation`. A device that sees a new generation stops syncing and shows "Synced data was deleted from another device", with Sign out or Start again (set up a new recovery key and upload this device's data). It never re-uploads silently.
- **Metadata the server can see** (stated in the docs, accepted): record ids, count, sizes, change times and epochs; device count and their public keys; when the user is online.

### Local side

- **Migrations:**
  - `projects.path` becomes nullable, per device. SQLite needs a table rebuild migration.
  - Synced tables get `updated_at` and a deleted marker.
  - A sync outbox table and a sync-state table hold the cursor, device id and current epoch.
- **One sync service in Rust:** it reads the outbox, encrypts, pushes, pulls by cursor and applies remote records in one transaction per page.
  - It applies messages by `(session_id, seq)`. On conflict the remote copy is skipped and logged.
  - It treats a deleted marker as a local delete, which cascades as the schema already does.
- **Realtime:** a WebSocket subscription to `records` changes for this user, used only as a "pull now" signal. If it fails, sync still works by start/focus pulls and a slow poll.
- **Clerk session token:** kept in the OS secret store and refreshed before expiry.

### Screens (mockups before building, per CLAUDE.md)

- **Settings → Sync:**
  - signed out: Sign in;
  - signed in: account email, last sync, device list, "Show recovery key setup again" (only right after setup), Sign out, Delete synced data.
- **First-time setup:** shows the recovery key, with "I saved it" (the user types the last group back to confirm) before sync starts.
- **"Join from another device or use a recovery key":** shown when the account already has data and this device has no key.
- **Approve-device dialog** on existing devices.
- **Sidebar badges:** "Not on this device" for projects; "From <device>" read-only plus "Continue here" in synced sessions.

### Sign-in flow

There is no Clerk SDK for Tauri. The system browser handles sign-in (PKCE), and the app receives the result through a loopback redirect (`http://127.0.0.1:<port>/callback`, RFC 8252) or a `nexum://` deep link.

**Open point resolved by the plan's first task (a spike):** confirm which Clerk flow yields a token Supabase's Clerk integration accepts (a session token with the `role` claim, or an OAuth access token), and keep that flow. If none works directly, the fallback is a minimal Supabase Edge Function that verifies the Clerk token and returns a short-lived Supabase JWT. It is the only server code, and it never sees keys or content.

## Libraries (owner's decision)

- **aws-lc-rs** (already shipped for TLS): ML-KEM-768, X25519, Ed25519, AES-256-GCM, HKDF-SHA-256, random bytes.
- **RustCrypto `ml-dsa`:** ML-DSA-65.
- **RustCrypto `ml-kem`:** only if aws-lc-rs doesn't expose deterministic ML-KEM key generation from a seed, which the recovery key needs. The plan's first task checks this.
- **`tokio-tungstenite`:** the Realtime socket.
- **Sign-in return:** a loopback redirect on `127.0.0.1`, so no deep-link plugin.
- Any further new dependency needs the owner's OK.

## Left to the builder

- Encodings: recovery key words or code, the verification code format.
- Page sizes, the poll interval, retry and backoff.
- How the outbox is filled: hooks in the existing store writes, not triggers.
- The record body format (versioned JSON or CBOR inside the AEAD).
- How the summary prompt for "Continue here" is worded.
- Test fakes: a fake Supabase (in-process HTTP) and a fake Clerk token issuer for integration tests. Live tests are `#[ignore]` spikes.
