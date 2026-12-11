# Nexum redesign: design

Date: 2026-12-10, revised 2026-12-11 for the Linear style and the v7 changes. Status: approved by the owner ("proceed with Linear style").
Approved mockup: `.superpowers/mockups/phase18-linear.html` (not committed; generated from `phase18-v7.html`; the slider in it is the real lumesec component, bundled from `.superpowers/mockups/slider-src/`).

## Intent

The owner wants Nexum to look like a modern, quiet product tool in the spirit of Linear (linear.app): near-black surfaces, Inter for the interface, soft shadows and rounded corners, almost no colour except one violet accent. Every screen should work from a phone-sized window up to a desktop. Along the way the unfinished parts get finished: a real Settings page, a user photo, and the sign-in pages and forms restyled. Effort becomes a draggable slider (the owner's chosen lumesec component) whose stops follow the chat's model, and whose last stop, Ultracode, turns a chat into an agent team with automatic hand-over. The model menu also switches a chat to another account, and the window gets a layout dropdown and a collapsible sessions sidebar.

## Goals

1. One visual system for the whole desktop app, the phone control page and the sync sign-in pages: Linear-like, violet accent, dark and light themes.
2. Each AI provider shows its real logo in its own brand colours; an account's colour is a ring around the logo, never a recolouring of it.
3. The message box and model menu work like the owner's screenshots (details below), with the lumesec effort slider as the effort submenu.
4. The slider's stops follow the chat's CLI and model; Ultracode is always the last stop.
5. Ultracode: dropping the slider there offers to turn that chat into an agent team with automatic hand-over.
6. "More models ›" switches the chat to another account by handing it off.
7. A layout dropdown in the title bar and a collapsible sessions sidebar.
8. A full Settings page with nine sections, each with an icon, and a user photo.
9. Linear-style result pages for the sync sign-in (approved / refused).
10. Responsive: phone, tablet and desktop widths for the desktop window and the phone page.

## Non-goals

- No new features beyond those named here: forms are restyled, not extended.
- No Codex or Gemini chat. Chats stay on Claude Code and OpenCode; Codex and Gemini chat is the next project (owner, 2026-12-11).
- No native mobile apps.
- No voice input (the mic in the owner's screenshot is left out).
- No usage-credit or "3.5× usage" badges: the CLIs don't report them to Nexum.

## Anti-goals

- A loud neon or cyberpunk interface. The owner rejected mockup v1 for that and chose Linear over the cyberpunk-touch v6/v7.
- A logo shown in another colour than its brand's.
- One drag silently starting sessions that use the owner's limits (Ultracode always asks first).
- Losing any behaviour the current screens have, or any test.

## Constraints

All of CLAUDE.md, in particular:

- No provider APIs or keys.
- Never touch CLI credentials.
- macOS, Windows and Linux.
- Every string in `en.json` and `es.json`.
- Repository text in English.
- Header and doc comments.
- bun.
- Conventional Commits.

Also:

- **lumesec** (`elements.lumesec.ai`, MIT) is copied in with its copyright notice kept.
- **Logos:**
  - Claude, the Codex app icon and Gemini come from Lobe Icons (`@lobehub/icons-static-svg`, MIT).
  - OpenCode's mark comes from opencode.ai.
  - The GitHub and Google marks on the sign-in page come from their official brand pages, or from Simple Icons (CC0).
  - Every SVG is checked for scripts and outside links before it is added.
- **Motion:** every animation honours `prefers-reduced-motion`.

## Approaches

1. **Restyle in place (chosen).**
   - Move the theme to shadcn's standard variables.
   - Replace hand-made building blocks with shadcn components.
   - Add Magic UI pieces and the lumesec slider where they fit.
   - Every screen keeps its behaviour and tests; only look and layout change, plus the named additions.
2. **Rebuild the UI from scratch.** Rejected: it throws away tested behaviour for no gain the owner asked for.
3. **New CSS only, same components.** Rejected: the owner asked for shadcn and Magic UI. The hand-made menus and dialogs are also where the inconsistencies live.

Style: the owner compared the OpenCode-like mockup (v7, monospace, light cyberpunk touches) with the Linear one and chose Linear.

## Decisions

### Look

- **Type:** Inter (`@fontsource/inter`, already installed) for the interface; JetBrains Mono (`@fontsource/jetbrains-mono`, already installed) for code, paths, branch names and the terminal. The CSP allows only local fonts.
- **Wording:** sentence case for interface text ("Choose photo", "Sync and devices"); product names keep their own capitals (GitHub, Nexum, OpenCode).
- **Theme tokens:** shadcn names in `src/index.css`:
  - `background`, `foreground`, `card`, `popover`, `muted`, `muted-foreground`, `border`, `input`, `ring`;
  - `primary` is the violet accent;
  - `destructive`, plus the existing green and red semantic colours.

  Every current token (`bg`, `panel`, `panel2`, `line`, `text`, `dim`, `faint`, `amber`…) is mapped onto them, and every use in the code moves to the new names in the same change.

- **Values (from the mockup):**

  | Token               | Dark                    | Light     |
  | ------------------- | ----------------------- | --------- |
  | background          | `#08090a`               | `#f7f8f8` |
  | card / popover      | `#0f1011`               | `#ffffff` |
  | muted               | `#161718`               | `#f1f2f4` |
  | border              | `rgba(255,255,255,.06)` | `#e6e6e9` |
  | input               | `rgba(255,255,255,.10)` | `#dcdde1` |
  | foreground          | `#f7f8f8`               | `#1b1c1f` |
  | muted-foreground    | `#8a8f98`               | `#6b6f76` |
  | faint (extra token) | `#62666d`               | `#9b9ea4` |
  | primary             | `#8654fb`               | `#6219f3` |

- **Accent:** violet, everywhere amber is used today (primary actions, active toggles, "needs you", running, focus rings). The glint (`#ffffff` dark, `#c9bdff` light) is used only by the slider.
- **Shape:** soft shadows on menus, popovers and dialogs; 8–12 px corner radius; no scanlines, cut corners or corner brackets.
- **Themes:** system, dark and light, picked in Settings, as today.
- **Magic UI:** BlurFade for screens and dialogs coming in (a short fade and lift). It brings in the `motion` package. More pieces are added only when one fits a screen.
- **Icons:** `lucide-react` (shadcn's icon set) for interface icons, replacing hand-made ones as screens are restyled.
- **shadcn setup:**
  - `components.json` and the `@/` path alias (tsconfig and Vite);
  - `tw-animate-css`;
  - components under `src/components/ui/`: button, input, textarea, switch, tabs, select, popover, dropdown-menu, dialog, tooltip, avatar, separator, scroll-area;
  - the three existing ones (`dialog`, `dropdown-menu`, `tooltip`) are replaced and their callers updated.

### Provider logos

- **Where they live:** the logo SVGs go in `src/assets/logos/`.
- **ClientBadge:** `src/components/ClientBadge.tsx` renders the logo in its brand colours. Around it, `AccountRing` keeps its job as the usage gauge, drawn in the account's colour. Rail account buttons are round.
- **Brand colours:**
  - Claude: `#D97757`.
  - Codex: its app icon, a blue–violet gradient on white.
  - Gemini: its four-colour gradient.
  - OpenCode: black and white by brand, so it is black on light and white on dark. No colour is added.

### Window: layout dropdown and sessions sidebar

- **Layout dropdown:** the title bar's "1 2 3 2×2" buttons (`src/features/panes/LayoutSwitch.tsx`) become one button showing the current layout with its icon ("2 panes ▾"). It opens a menu (fade and scale from the top right, about 150 ms) with 1 pane, 2 panes, 3 panes and 2 × 2 grid, each with a small icon; the current one has a ✓. Behaviour is unchanged.
- **Collapsible sessions sidebar:**
  - a panel button at the top of the sidebar, or ⌘B (Ctrl+B on Windows and Linux), slides it shut (width animation, about 250 ms);
  - while shut, the same panel button shows at the left of the chat header to bring it back;
  - the state is remembered on the device;
  - the sidebar sits on the `card` colour, the accounts rail on `background`, so the two never read as one;
  - on a phone-width window the sidebar is a drawer instead (see Responsive) and the collapse button is hidden.
- **Sidebar spacing:** row statuses ("Needs you", "2h") keep a margin from the edge, and the search box's ⌘K hint stays inside it.

### Message box (owner's screenshot 1)

- **The bar:** one rounded bar holds attach (`+`) on the left, the text box with "Type / for commands", and send or stop on the right.
- **The row below, right-aligned:**
  - one button reading `<Model> <Effort>`, e.g. "Opus 5.5 Medium", with the effort in the dim colour;
  - the permission mode, e.g. "Ask before edits";
  - a small ring for context use, today's `chat.context` percentage, with the number in its tooltip.
- **Other pills:** the account pill for new chats, the worktree pill and Send later keep their place on that row, left of the model button.
- **Capitals:** model names always start with a capital letter. Where the CLI reported the model id (`claude-opus-5-5`), it shows as "Opus 5.5"; otherwise as the alias, capitalised ("Opus").

### Model menu (owner's screenshot 2)

- **Opening it:** clicking the model button opens a menu.
- **Model rows:**
  - "Default" (the CLI's own choice) first, then one per model the chat's CLI offers, as today (Claude's aliases; OpenCode's CLI-reported models);
  - the chosen one has a violet ✓, the others show their number shortcut (1–9);
  - pressing the number while the menu is open picks it.
- **The Effort row:** below a separator, **Effort `<level>` ›**. Pointing at it or clicking it opens the lumesec slider in a pane to the right of the menu.
- **More models ›:** opens a second pane, "Switch account or provider", listing the owner's accounts grouped by provider, each with its logo in its account-colour ring; the chat's own account is marked "This chat".
  - Picking a Claude or OpenCode account hands the chat off to it (the existing Hand off: that account's CLI writes a summary and a new chat starts there, keeping the worktree). A short notice says so.
  - Accounts known to be signed out are greyed, as in today's Hand off menu.
  - Codex and Gemini accounts are listed greyed with "Chat coming soon".
  - It replaces the Hand off button in the chat header.
- **On a phone-width window:** both panes open above the menu instead of beside it.

### Effort slider

- **Component:** the lumesec EffortSlider, copied to `src/components/ui/effort-slider.tsx`, with its helpers in `src/lib/lumesec/`.
- **Changes from upstream:**
  - it takes its stops as a `levels` prop (`{ id, label }[]`) instead of a fixed list;
  - its built-in English and German strings are replaced by i18n keys (en, es);
  - its colours read the theme tokens;
  - the level name gets room on its right so the "pop" on arriving at the last stop is never clipped.
- **Stops per CLI** (computed in `src/features/chat/effort.ts`; Ultracode always last):

  | CLI            | Stops                                                                                                     | Recommended                           | Sent to the CLI                                                    |
  | -------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------ |
  | Claude         | Low, Medium, High, Extra, Max, Ultracode                                                                  | Medium                                | `--effort low/medium/high/xhigh/max`; Ultracode → `--effort max`   |
  | OpenCode       | Standard, Ultracode                                                                                       | Standard                              | nothing (OpenCode has no effort option Nexum uses yet)             |
  | Codex (later)  | the model's `supported_reasoning_levels` from `codex debug models`, its own `ultra` folded into Ultracode | the model's `default_reasoning_level` | `-c model_reasoning_effort=<level>`; Ultracode → its highest level |
  | Gemini (later) | Standard, Ultracode                                                                                       | Standard                              | nothing (Gemini CLI has no effort flag)                            |

  The Codex and Gemini rows are built and tested in `effort.ts` now and used when their chats arrive.

- **OpenCode variants:** the owner asked for the variants the CLI lists. Nexum can't read them yet (`opencode models` fails on the dev machine, so there is no recording to test against); until then OpenCode uses Standard → Ultracode. Builder's call, to revisit when a recording exists.
- **No "default" stop:** new Claude chats start at Medium, sent explicitly. Chats and team agents stored with no effort (`null`) show as Medium and get `--effort medium` from their next start. No data migration.
- **The button text updates while dragging.** The value is saved on release, as today's `onOptions({ effort })`.

### Ultracode

Ultracode means: that model's highest effort, plus agent-team features.

- **In a team agent's chat:**
  - the slider shows Ultracode whenever the team's automatic hand-over is on, and the agent's own effort otherwise;
  - dropping on Ultracode turns hand-over on for the whole team and sets that agent's effort to its highest level;
  - moving off Ultracode turns hand-over off for the whole team and sets that agent's effort to the new level;
  - this needs a new command, `team_set_auto(team_id, auto)`, since today a team's `auto` can only be set when it is created.
- **In an ordinary chat:** dropping the slider on Ultracode opens the New team dialog, pre-filled:
  - a new Planner in the team's new worktree, whose brief is this chat's conversation so far (the stored user messages and replies, oldest dropped first if it is long); the original chat stays as it is;
  - this chat's account for all three roles;
  - automatic hand-over on;
  - 3 review rounds.
- **Start creates the team.** Cancel puts the slider back on the stop the chat had before the drag and writes nothing (a running reply is never stopped).
- **Folder that isn't a git repository:** the dialog opens with Start disabled and the existing "teams need git" message, since teams need a worktree.

### Settings page

- **Opening it:** a full page that replaces the gear dropdown. The user photo at the bottom of the rail opens it on Profile.
- **Layout:** a section list on the left, each section with a lucide icon (the active one in violet), content on the right. On a phone-width window the list becomes its own screen.
- **Sections:**

  | Section              | Icon       | Contents                                                                                             |
  | -------------------- | ---------- | ---------------------------------------------------------------------------------------------------- |
  | **Profile**          | user       | Photo, display name from sync or set locally, sync account email                                     |
  | **Appearance**       | sun        | Theme dark / light / system                                                                          |
  | **Language**         | globe      | English / Español                                                                                    |
  | **Accounts**         | users      | The accounts list with colour, rename and remove (existing dialogs), Shared config, and "Open setup" |
  | **Sync and devices** | refresh-cw | `SyncSettings`, `Devices`                                                                            |
  | **Phone**            | smartphone | The `PhoneDialog` content                                                                            |
  | **Notifications**    | bell       | Existing notification settings                                                                       |
  | **Updates**          | download   | Existing update check                                                                                |
  | **About**            | info       | Version, licence, credits including lumesec and Lobe Icons                                           |

### User photo

- **Default:** the GitHub or Google picture from the sync sign-in, never from any CLI.
  - The desktop's sign-in adds the `profile` scope (today `openid email offline_access`, `sync/auth.rs`) and reads `name` and `picture` from the userinfo endpoint.
  - Someone already signed in gets the photo after their next sign-in; Settings → Profile shows a "Sign in again to get your photo" link meanwhile.
  - Rust downloads the picture once after sign-in and stores it in the app data folder. The page CSP (`img-src 'self' blob: data:`) is not widened.
- **Own photo:** the owner can replace it with an image file in Settings → Profile. It is resized to 256 px and stored in Nexum's app data folder, and it is not synced.
- **Fallback:** initials when there is neither.

### Sign-in pages and result pages

- **Worker pages:** `loginPage` and `consentPage` in `worker/src/pages.ts` are restyled with the same tokens, inline CSS and no outside fonts. The system UI font stack stands in for Inter.
- **Result pages:** the loopback page in `src-tauri/src/sync/auth.rs` becomes the result page. Today it answers the browser at once with one fixed page. It will hold the browser's request open until the code exchange in `sync/commands.rs` finishes (at most 30 s), so "approved" means the sign-in really worked:
  - **Approved:** a check mark that draws itself, "You're signed in to Nexum", and a line saying the tab can be closed.
  - **Refused, or an error came back:** a cross, "Sign-in didn't go through", and a line saying to go back to Nexum and try again.
  - **Animation:** a short fade and lift, and the mark drawing itself. Inline CSS only, no scripts.
  - **Text:** the frontend passes both translated texts, the way `close_text` is passed today. Spanish text goes in `es.json`.
  - **Reduced motion:** the final state shows at once.

### Forms

Every dialog and form is restyled with the shadcn components, with no new fields: account add / sign-in / shared config, sync setup / join / recover / approve / merge, new team, phone pairing, queue, review, merge.

### Responsive

- **Desktop window breakpoints:**

  | Width             | Layout                                                                            |
  | ----------------- | --------------------------------------------------------------------------------- |
  | Under 640 px      | The rail hides; the sidebar becomes a drawer opened by a menu button; panes stack |
  | 640 px to 1024 px | Narrower sidebar                                                                  |
  | Above 1024 px     | Today's layout                                                                    |

- **Phone control page:** `src/mobile` is restyled with the same tokens and checked at 375 px and 768 px.

## Testing

- **Vitest:**
  - the model menu (pick by click and by number; the Effort row opens the slider; More models lists accounts by provider, marks this chat, greys Codex and Gemini, and picking one calls `handOff`);
  - the effort stops per CLI and model, and each stop → the CLI value (Claude, OpenCode, and the Codex and Gemini rows);
  - Ultracode in an ordinary chat opens the pre-filled dialog, and Cancel returns to the chat's previous stop without writing anything;
  - Ultracode in a team chat toggles auto hand-over;
  - the model display names;
  - the layout dropdown picks a layout; the sidebar collapses with its button and with ⌘B / Ctrl+B, and stays collapsed after a reload;
  - the Settings sections render with their icons;
  - the photo fallback order.
- **Rust:** the loopback result page carries the approved or refused text, and has no outside URLs.
- **Worker:** the existing page tests are updated.
- **ESLint:** `react/jsx-no-literals` keeps every new string in i18n.

## Left to the builder

- Exact spacing, sizes and breakpoints within the mockup's look.
- How tokens are migrated mechanically (codemod or by hand), as long as no old token name remains.
- Where Magic UI BlurFade is applied, within "screens and dialogs coming in".

## Decided after the builder check

- Ultracode in an ordinary chat starts a new Planner in the team's worktree, briefed with the chat's conversation (owner, 2026-12-11).
- Linear style, built subagent-driven (owner, 2026-12-11).
- Codex and Gemini chat is a later project; in More models they are greyed with "Chat coming soon" (owner, 2026-12-11).
