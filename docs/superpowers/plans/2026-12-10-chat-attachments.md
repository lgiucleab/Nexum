# Chat Attachments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Attach images, `.md` and PDF to chat messages for Claude and OpenCode, copied into Nexum's data folder on send.

**Architecture:**

- A backend `attachments` module validates the files and copies them (or writes pasted bytes) into `<data>/attachments/<session id>/`.
- `sessions_send` takes the attachments. The service saves them, stores them on the `UserMessage` event, and passes the copies' paths to `AgentSession::send_message`.
- Each adapter encodes the files for its CLI.
- The frontend keeps pending attachments in the composer, shows chips, and reads images back through a command limited to the attachments folder, displaying them as blob URLs.

**Tech Stack:** Rust (serde_json, base64), Tauri commands and the dialog plugin, React + Zustand, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-chat-attachments-design.md`

## Global Constraints

- Types: images `png`, `jpg`/`jpeg`, `gif`, `webp`; `md`; `pdf`. Limits: image 5 MB, PDF 32 MB, `.md` 1 MB, at most 10 per message. A refusal names its reason. Nothing is dropped silently.
- Reading an attachment back is allowed only inside `<data>/attachments/`, checked after canonicalising the path.
- Sync never carries an attachment's bytes or its local path, only `name` and `mime`.
- Every UI string goes in `en.json` and `es.json`. A header comment and doc comments everywhere. Paths go through `std::path`.

## Review Focus

1. A pasted image or a file over the limit: refused with its reason, and the text stays in the composer (Task 3 test `refuses_too_big_and_wrong_type`).
2. A path outside the attachments folder passed to the read command (`../`, a symlink): refused (Task 1 test `read_refuses_paths_outside_the_folder`).
3. A synced message from another device: its chip shows "attached on another device", with no broken image (Task 3 test).
4. Two files with the same name in one message: both kept, the second renamed (Task 1 test `same_name_twice_keeps_both`).
5. A send that fails after the files were copied: the user message isn't stored with dangling copies. Save before storing; on error, remove the copies (Task 1 test `failed_send_leaves_no_copies`).

---

### Task 1: Save attachments and send them through the session service

**Files:**

- Create: `src-tauri/src/attachments.rs`
- Modify: `src-tauri/src/lib.rs` (module, commands), `src-tauri/src/events.rs` (`UserMessage.attachments`), `src-tauri/src/sessions/service.rs` (`send` takes attachments), `src-tauri/src/commands.rs` (`sessions_send` takes attachments; new `attachments_read`), `src-tauri/src/sync/records.rs` (strip `path` on export), `src/lib/api.ts`

**Interfaces:**

- Produces:
  - `pub enum AttachmentSource { Path(PathBuf), Bytes { name: String, bytes: Vec<u8> } }`, deserialised from the frontend as `{path}` or `{name, bytes}`.
  - `#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)] pub struct AttachmentRef { pub name: String, pub mime: String, #[serde(default, skip_serializing_if = "Option::is_none")] pub path: Option<PathBuf> }`
  - `pub fn save(dir: &Path, sources: &[AttachmentSource]) -> Result<Vec<AttachmentRef>, AttachmentError>`. It checks everything before copying anything. On a later failure it removes what it wrote.
  - `pub fn mime_of(name: &str) -> Option<&'static str>`
  - `pub fn read(data_dir: &Path, path: &Path) -> Result<Vec<u8>, AttachmentError>`
  - `AttachmentError` codes: `attachment.type`, `attachment.too_big`, `attachment.too_many`, `attachment.outside`.
  - `AgentEvent::UserMessage { text, #[serde(default)] attachments: Vec<AttachmentRef> }`
  - `SessionService::send(id, text, attachments: Vec<AttachmentSource>, sink)`. It saves into `<data_dir>/attachments/<session id>/` and passes the `path`s to `send_message` (the first spawn's `start` path included).

- [ ] **Step 1: Write the failing tests** in `attachments.rs`:
  - `saves_paths_and_bytes_with_their_mime`
  - `refuses_wrong_type_too_big_and_too_many` (error codes as above)
  - `same_name_twice_keeps_both` (the second becomes `name-2.ext`)
  - `failed_send_leaves_no_copies` (the 2nd source is too big, so the folder is empty afterwards)
  - `read_refuses_paths_outside_the_folder` (`..`, plus a symlink pointing out on Unix)

  Service test in `tests/session_service.rs`: `send_with_attachments_stores_and_forwards_them`. The stored `user_message` has the attachments, and the fake CLI's stdin log has an image block.

  Sync test: an exported `user_message` payload has no `path`.

- [ ] **Step 2:** `cargo test attachments` and `cargo test --test session_service send_with`. Expected: FAIL.
- [ ] **Step 3:** Implement. The service decides the folder; `save` stays pure over `dir`.
- [ ] **Step 4:** `cargo test && cargo clippy --all-targets -- -D warnings`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(attachments): save chat attachments and send them with the message`.

### Task 2: Encode attachments in each adapter

**Files:**

- Modify: `src-tauri/src/adapters/claude.rs` (`encode_user_message(text, attachments)`), `src-tauri/src/adapters/opencode.rs` (prompt blocks)
- Create: `src-tauri/tests/spike_claude_attachments.rs` (`#[ignore]`)

**Interfaces:**

- Consumes: Task 1's `mime_of`; `send_message(text, &[PathBuf])`.
- Produces:
  - **Claude:** `content: [blocks..., {type:"text", text}]`.
    - image: `{type:"image", source:{type:"base64", media_type, data}}`
    - PDF: `{type:"document", source:{type:"base64", media_type:"application/pdf", data}}`
    - md: `{type:"document", source:{type:"text", media_type:"text/plain", data:<text>}, title:<name>}`
  - **OpenCode:** `prompt: [blocks..., {type:"text", text}]`.
    - image: `{type:"image", mimeType, data}`
    - md: `{type:"resource", resource:{uri:"file://<name>", mimeType:"text/markdown", text}}`
    - PDF: `{type:"resource", resource:{uri, mimeType:"application/pdf", blob}}`

- [ ] **Step 1: Write the failing tests:**
  - `claude` unit test `user_message_with_image_pdf_and_md_blocks`, checking the exact JSON with a 3-byte image.
  - `opencode_adapter` test `attachments_become_prompt_blocks`: the fake CLI's stdin log has `"type":"image"`, `"type":"resource"` and `"mimeType":"application/pdf"`.
  - A plain message with no attachments keeps today's string content (the existing tests stay green).
- [ ] **Step 2:** Run them. Expected: FAIL (the adapters reject attachments).
- [ ] **Step 3:** Implement. Remove both `Unsupported("attachments")` rejections.
- [ ] **Step 4:** `cargo test`; then `cargo test --test spike_claude_attachments -- --ignored` (live, default account). Expected: the replies name the image's colour and the PDF's word.
- [ ] **Step 5:** Commit `feat(adapters): send attachments to Claude and OpenCode`.

### Task 3: Composer and transcript

**Files:**

- Create: `src/features/chat/Attachments.tsx` (`AttachmentChips`, `useAttachmentImage`)
- Modify: `src/features/chat/Composer.tsx` (paperclip, paste, drop, chips, errors), `src/features/chat/ChatView.tsx` and `src/stores/app.ts` (`send` carries attachments), `src/features/chat/ChatTranscript.tsx` (chips under user messages), `src/lib/api.ts`, `src/i18n/en.json`, `src/i18n/es.json`, `src-tauri/tauri.conf.json` (CSP `img-src 'self' blob: data:`)
- Test: `src/features/chat/Composer.test.tsx`, `src/features/chat/ChatTranscript.test.tsx`, `src/stores/app.test.ts`

**Interfaces:**

- Consumes: `api.sessionsSend(id, text, attachments: ({path: string} | {name: string, bytes: number[]})[], onEvent)`, `api.attachmentsRead(path): Promise<number[]>`.
- Produces:
  - `ComposerProps.onSend(text, attachments)`; the composer clears its chips only when the send succeeds.
  - Client-side checks mirror the backend's limits, so a refusal shows at attach time.
  - Strings:

    | Key                     | English                                    | Spanish                                       |
    | ----------------------- | ------------------------------------------ | --------------------------------------------- |
    | `chat.attach.button`    | "Attach files"                             | "Adjuntar archivos"                           |
    | `chat.attach.remove`    | "Remove {{name}}"                          | "Quitar {{name}}"                             |
    | `chat.attach.type`      | "Only images, .md and PDF can be attached" | "Solo se pueden adjuntar imágenes, .md y PDF" |
    | `chat.attach.tooBig`    | "{{name}} is larger than {{limit}}"        | "{{name}} pesa más de {{limit}}"              |
    | `chat.attach.tooMany`   | "Up to 10 files per message"               | "Hasta 10 archivos por mensaje"               |
    | `chat.attach.elsewhere` | "attached on another device"               | "adjuntado en otro dispositivo"               |

  - The error codes `attachment.*` are added to `errors.*`.

- [ ] **Step 1: Write the failing tests:**
  - Composer:
    - pasting an image file adds a chip, and × removes it;
    - a 6 MB PNG shows the tooBig message;
    - a `.docx` shows the type message;
    - sending passes the attachments and clears them;
    - a failed send keeps them.
  - Transcript: a user message with an attachment that has a path shows its name or image; one without a path shows "attached on another device".
  - Store: `send` passes the attachments to `api.sessionsSend`.
- [ ] **Step 2:** `bunx vitest run src/features/chat src/stores`. Expected: FAIL.
- [ ] **Step 3:** Implement. The paperclip opens `@tauri-apps/plugin-dialog`'s `open({multiple:true, filters})`. Drop uses Tauri's `onDragDropEvent` (paths) when the pointer is over the composer.
- [ ] **Step 4:** `bun run build && bun run lint && bun run test`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(chat): attach images, Markdown and PDF in the composer`.
