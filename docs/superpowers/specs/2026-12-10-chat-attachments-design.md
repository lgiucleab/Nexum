# Chat attachments

Status: draft for owner approval (2026-12-10).

## Intent

The brief's chat module lists attachments. Today `@` mentions only insert a project file's path. Users want to hand a session a screenshot, a design mockup, notes in Markdown, or a PDF, including files from outside the project and images pasted from the clipboard.

## Goals

- Attach images (PNG, JPEG, GIF, WebP), Markdown (`.md`) and PDF to a chat message, for Claude and OpenCode sessions.
- Three ways in:
  - a paperclip button, which opens the system file picker;
  - pasting an image;
  - dropping files on the composer.
- Before sending, attachments show as chips above the text: a thumbnail for images, an icon and name for files, and × to remove.
- After sending, the message in the chat shows the same chips. Clicking an image opens it larger.
- **Decided by owner:** on send, every attachment is copied into Nexum's data folder (`<data>/attachments/<session id>/`). History keeps working if the original moves, and pasted images get a file.

## Non-goals

- Other file types (code, Word, spreadsheets). Project files already go through `@`.
- Gemini and Codex, which have no chat adapter yet.
- Syncing attachment bytes. Sync carries only names and types; other devices show "attached on another device".
- Editing or annotating images.

## Anti-goals

- Never read anything the user didn't attach, and never send attachments anywhere but the session's own CLI.
- No silent loss: a file that is too large, or of a type that isn't supported, is refused at attach time with the reason. It is not dropped at send time.

## Spike (2026-12-10)

OpenCode 1.19.6 over ACP, with the free model `opencode/big-pickle`:

- **Markdown**, sent as an embedded `resource` with `text`: works. The model read it.
- **Image** (`{type: "image", mimeType, data}`) and **PDF** (a `resource` with `blob` and `application/pdf`): accepted with no protocol error. This model answered that it can't read images or PDFs, so support depends on the model the user picks. Nexum sends the attachment and the model says if it can't read it.

Claude Code: stream-json user messages take content blocks: `image` (base64) and `document` (PDF as base64, or plain text). This hasn't been checked live yet. The plan includes an ignored live test on the default account, which uses a small amount of usage.

## Approaches

1. **Copy on send and pass file paths to the adapters (chosen).** The composer keeps picked paths and pasted bytes in memory. On send, the backend copies each one into the session's attachment folder, and `AgentSession::send_message(text, attachments)` (already in the trait, rejected today) gets those paths. Each adapter reads and encodes them for its CLI.
2. **Inline base64 from the frontend to the adapters.** No copy, but history would hold large blobs or nothing at all.
3. **Ask the CLI to read the path itself** ("look at /path/x.png"). This works for Claude's Read tool, but goes through a tool call and a permission prompt, and does nothing for OpenCode models without that tool.

## Design

### Backend

- New `attachments` module:
  - `save(data_dir, session_id, name, source) -> Attachment {name, mime, path, size}`, where `source` is a path to copy or bytes to write.
  - It checks the type (by extension and magic bytes) and the size, and gives each file a unique name.
  - When a session is deleted, its folder is removed.
- Limits (engineer's call, from Claude's API limits):

  | Type              | Limit |
  | ----------------- | ----- |
  | image             | 5 MB  |
  | PDF               | 32 MB |
  | `.md`             | 1 MB  |
  | files per message | 10    |

- `sessions_send` takes the attachments; the service saves them and passes their paths to `send_message`.
- `AgentEvent::UserMessage` gains `#[serde(default)] attachments: Vec<AttachmentRef {name, mime, path}>`, so the chat and history can show them. Sync sends `name` and `mime` and leaves out `path`.
- Encoding per adapter:
  - **Claude:** images become `image` blocks; PDFs become `document` blocks (base64); `.md` becomes a `document` block with `text`. The message's text block goes last.
  - **OpenCode:** images become `image` blocks; `.md` becomes `resource` with `text`; PDFs become `resource` with `blob`.
- Images are shown with Tauri's asset protocol, limited to `<data>/attachments/**`.

### Frontend

The composer gets a paperclip button before the account pill. Chips sit above the text box. Dropping or pasting adds chips. Errors appear inline under the chips: "PDF is larger than 32 MB", "Only images, .md and PDF can be attached".

```
┌────────────────────────────────────────────────────────────────┐
│ ┌──────┐ ┌──────┐ ┌───────────────┐ ┌──────────────┐           │
│ │ img  │ │ img  │ │ 📄 notes.md  ×│ │ 📕 spec.pdf ×│            │
│ │     ×│ │     ×│ └───────────────┘ └──────────────┘           │
│ └──────┘ └──────┘                                              │
│ Fix the layout so it matches the mockup                        │
│                                                                │
│ 📎  Work ▾  Sonnet ▾  Effort · default ▾  Ask before edits ▾  ↑ │
└────────────────────────────────────────────────────────────────┘
```

In the chat, a sent message shows its chips under the text, with image thumbnails at 96 px and file chips by name. An attachment synced from another device shows a muted chip, "attached on another device".

All new strings go in `en.json` and `es.json`.

### Tests

- Backend:
  - `attachments::save`: type, size and count checks, plus copy versus bytes.
  - Claude and OpenCode encoding against expected JSON.
  - The fake CLI's stdin log shows the blocks.
  - An ignored live Claude test: an image and a PDF, each answered with one word.
- Frontend:
  - the composer adds, removes and refuses attachments;
  - the transcript shows the chips.

## Left to the builder

- How pasted bytes reach the backend: a Tauri command taking `Vec<u8>`, or a temporary file.
- Whether drag and drop uses Tauri's window drag-drop event, which gives paths, or HTML5 drop, which gives `File` objects.
- Thumbnail size and the full-size viewer: reuse an existing dialog.
