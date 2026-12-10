# Mobile control: design

Status: draft for the owner's OK. The owner said "just dive in" (2026-12-10), so the calls below are Claude's, marked as such.

## Intent

Reach the sessions running in Nexum on the computer from a phone: see which ones are working or waiting, read the chat as it streams, answer permission requests, and send a message. Nexum and the CLIs keep running on the desktop; the phone is a remote screen and keyboard for them.

## Goals

- Pair a phone with one desktop by scanning a QR code. No app store install.
- On the phone: the list of open sessions with their state (working, waiting for you, idle), the chat of one session live, its permission requests with Allow / Deny, and a composer to send a message.
- Works on iOS and Android browsers; can be added to the home screen.
- English and Spanish, like the rest of Nexum.

## Non-goals (first version)

- Starting new sessions, switching accounts, the IDE, terminals, attachments, the limits screen. The phone controls what is already open.
- Controlling a desktop that is off or asleep. The desktop must be running Nexum and online.
- Push notifications. Later, if the owner wants them.
- Payment gating. DESIGN.md lists the mobile relay as a paid feature; it ships ungated and is gated when billing exists.

## Anti-goals

- The phone or the server ever seeing a CLI credential, token or config folder.
- The server seeing any plaintext: session titles, messages and commands are all ciphertext to it.
- A phone controlling the desktop without the owner turning it on there first.

## Approaches considered (Claude's call)

1. **A web app served by the sync Worker, paired by QR, relayed live through a Durable Object** (chosen). The QR carries a fresh 256-bit key in the URL fragment, which browsers never send to a server. Desktop and phone both connect to a small relay object; every message is AES-256-GCM sealed with that key. Nothing is stored on the server. Smallest phone code: WebCrypto alone covers AES-GCM.
2. **The phone joins the sync trust list as a full device** (pairing code, ML-KEM + ML-DSA in the browser, synced history). Reuses the trust model, but needs the whole post-quantum stack ported to JavaScript and only delivers history, not live control. Much larger for the core job.
3. **A native iOS/Android app.** App store accounts, review and two more codebases for what a browser page can do.

Why approach 1 meets the encryption rule (DESIGN §5: hybrid post-quantum key exchange, AEAD, servers see only ciphertext): no key is exchanged over the network at all. The key travels camera-to-screen, and AES-256 is not weakened by quantum computers. The server only sees ciphertext and a channel id derived from the key.

## How it works

- **Turning it on (desktop).** Settings gets a "Phone" item. Turning on phone control needs the Nexum account (the same sign-in sync uses), so only signed-in users can open relay channels. Nexum makes a random key `K`, derives `channel = HKDF(K, "nexum/v1/relay-channel")`, registers the channel with the Worker under the user's access token, and shows a QR for `https://<worker>/m#<K>`.
- **Pairing (phone).** The phone opens the page, reads `K` from the fragment, keeps it in the browser's storage and removes it from the address bar. It derives the same channel id and connects.
- **Relay.** A `Relay` Durable Object per channel accepts one desktop socket (with the user's token) and phone sockets (with the channel id), and forwards frames between them. Hibernating WebSockets, no storage of frames. The Worker refuses a phone socket for a channel no desktop registered.
- **Frames.** JSON, sealed with AES-256-GCM under `K` (random 96-bit nonce, AAD `"nexum/v1/relay" || channel || direction`). Each frame carries a counter; the receiver drops anything not newer than the last one it saw from that sender, so a replayed frame does nothing.
- **Protocol.** Phone → desktop: `hello`, `sessions`, `history {id}`, `send {id, text}`, `answer {id, requestId, decision}`. Desktop → phone: `sessions [...]` (title, project, client, account color, state), `history {id, events}` (last 200 events), and each new `event {id, event}` for the session the phone has open. The desktop runs `send` and `answer` through the same code paths as its own composer and permission card.
- **Revoking.** "Forget phone" deletes the channel on the Worker and the key on the desktop; the phone's next connect fails and it shows "Pair again". Turning phone control off does the same.
- **Phone app.** A second Vite entry in this repo (`mobile.html`) that reuses the chat transcript, Markdown, permission card and i18n files, built into the Worker's static assets at `/m`. A web app manifest makes it installable.

## What the owner decided

- Mobile control is the next phase (2026-12-10).
- "Just dive in": architecture and scope are Claude's calls, listed above.

## Left to the builder

- Reconnect and backoff details (the existing `realtime.rs` pattern).
- Exact frame size caps (history pages, long tool output trimmed on the phone).
