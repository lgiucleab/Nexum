# Nexum redesign: design

Date: 2026-12-10. Status: ready for the owner's approval.
Approved mockup: `.superpowers/mockups/phase18-v6.html` (not committed; the slider in it is the real lumesec component, bundled from `.superpowers/mockups/slider-src/`). Sync result pages: `.superpowers/mockups/phase18-v4.html`, "sync sign-in" tab.

## Intent

The owner wants Nexum to look like a modern, quiet coding tool, in the spirit of OpenCode (opencode.ai): near-black, monospace, almost no colour, with one violet accent and a light cyberpunk flavour. Every screen should work from a phone-sized window up to a desktop. Along the way the unfinished parts get finished: a real Settings page, a user photo, and the sign-in pages and forms restyled. Effort becomes a draggable slider (the owner's chosen lumesec component), and its last stop, Ultracode, turns a chat into an agent team with automatic hand-over.

## Goals

1. One visual system for the whole desktop app, the phone control page and the sync sign-in pages: monochrome, monospace, violet accent, dark and light themes.
2. Each AI provider shows its real logo in its own brand colours; an account's colour is a ring around the logo, never a recolouring of it.
3. The message box and model menu work like the owner's screenshots (details below), with the lumesec effort slider as the effort submenu.
4. Ultracode: dropping the slider there in any Claude chat offers to turn that chat into an agent team with automatic hand-over.
5. A full Settings page with nine sections, and a user photo.
6. Cyberpunk result pages for the sync sign-in (approved / refused).
7. Responsive: phone, tablet and desktop widths for the desktop window and the phone page.

## Non-goals

- No new features beyond those named here: forms are restyled, not extended.
- No native mobile apps.
- No voice input (the mic in the owner's screenshot is left out).
- No usage-credit or "3.5× usage" badges: the CLIs don't report them to Nexum.
- No cyberpunk animation on the IDE, terminal or diff views beyond the light touches below.

## Anti-goals

- A loud neon interface. The owner rejected mockup v1 for that.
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
   - Every screen keeps its behaviour and tests; only look and layout change.
2. **Rebuild the UI from scratch.** Rejected: it throws away tested behaviour for no gain the owner asked for.
3. **New CSS only, same components.** Rejected: the owner asked for shadcn and Magic UI. The hand-made menus and dialogs are also where the inconsistencies live.

## Decisions

### Look

- **Type:** JetBrains Mono for all text, bundled with `@fontsource/jetbrains-mono` (the CSP allows only local fonts). Inter and `@fontsource/inter` are dropped.
- **Theme tokens:** shadcn names in `src/index.css`:
  - `background`, `foreground`, `card`, `popover`, `muted`, `muted-foreground`, `border`, `input`, `ring`;
  - `primary` is the violet accent;
  - `destructive`, plus the existing green and red semantic colours.

  Every current token (`bg`, `panel`, `panel2`, `line`, `text`, `dim`, `faint`, `amber`…) is mapped onto them, and every use in the code moves to the new names in the same change.
- **Accent:** violet, everywhere amber is used today (primary actions, active toggles, "needs you", running, focus rings).
  - Values are lumesec's: `#8654fb` dark and `#6219f3` light.
  - The glint (`#ffffff` dark, `#c9bdff` light) is used only by the slider.
- **Themes:** system, dark and light, picked in Settings, as today (dark is the look shown in the mockups).
- **Light cyberpunk touches:**
  - a faint scanline overlay on the window;
  - cut corners on primary buttons;
  - small violet corner brackets on cards that ask for the owner (permission, hand-over, effort);
  - screen headings decode from random symbols when a screen opens, using Magic UI's HyperText.
- **Magic UI:** HyperText only, so far. It brings in the `motion` package. More pieces are added only when one fits a screen.
- **shadcn setup:**
  - `components.json` and the `@/` path alias (tsconfig and Vite);
  - `tw-animate-css`;
  - components under `src/components/ui/`: button, input, textarea, switch, tabs, select, popover, dropdown-menu, dialog, tooltip, avatar, separator, scroll-area;
  - the three existing ones (`dialog`, `dropdown-menu`, `tooltip`) are replaced and their callers updated.

### Provider logos

- **Where they live:** the logo SVGs go in `src/assets/logos/`.
- **ClientBadge:** `src/components/ClientBadge.tsx` renders the logo in its brand colours. Around it, `AccountRing` keeps its job as the usage gauge, drawn in the account's colour.
- **Brand colours:**
  - Claude: `#D97757`.
  - Codex: its app icon, a blue–violet gradient on white.
  - Gemini: its four-colour gradient.
  - OpenCode: black and white by brand, so it is black on light and white on dark. No colour is added.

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
  - "Default" (the CLI's own choice) first, then one per model alias the CLI accepts, as today;
  - the chosen one has a violet ✓, the others show their number shortcut (1–4);
  - pressing the number while the menu is open picks it.
- **The Effort row:** below a separator, **Effort `<level>` ›**. Pointing at it or clicking it opens the lumesec slider in a pane to the right of the menu.
- **On a phone-width window:** the slider pane opens above the menu instead.
- **More models ›** lists the models the CLI reports beyond the aliases. It is hidden when there are none, which today is always for Claude (its adapter reports none).
- **Other CLIs:** OpenCode chats get the same menu with their CLI-reported models and no Effort row, as today. Codex and Gemini chats keep what they have today, restyled.

### Effort slider

- **Component:** the lumesec EffortSlider, copied to `src/components/ui/effort-slider.tsx`, with its helpers in `src/lib/lumesec/`.
- **Changes from upstream:**
  - its built-in English and German strings are replaced by i18n keys (en, es);
  - its colours read the theme tokens.
- **Stops:** Low, Medium, High, Extra, Max, Ultracode. "Recommended" sits under Medium.
- **What reaches the CLI:**
  - low, medium, high, xhigh and max are sent as `--effort <level>`;
  - Ultracode sends `--effort max`.
- **No "default" stop:** new Claude chats start at Medium, sent explicitly. Chats and team agents stored with no effort (`null`) show as Medium and get `--effort medium` from their next start. No data migration.
- **The button text updates while dragging.** The value is saved on release, as today's `onOptions({ effort })`.

### Ultracode

- **In a team agent's chat:**
  - the slider shows Ultracode whenever the team's automatic hand-over is on, and the agent's own effort otherwise;
  - dropping on Ultracode turns hand-over on for the whole team and sets that agent's effort to max;
  - moving off Ultracode turns hand-over off for the whole team and sets that agent's effort to the new level;
  - this needs a new command, `team_set_auto(team_id, auto)`, since today a team's `auto` can only be set when it is created.
- **In an ordinary Claude chat:** dropping the slider on Ultracode opens the New team dialog, pre-filled:
  - a new Planner in the team's new worktree, whose brief is this chat's conversation so far (the stored user messages and replies, oldest dropped first if it is long); the original chat stays as it is;
  - this chat's account for all three roles;
  - automatic hand-over on;
  - 3 review rounds.
- **Start creates the team.** Cancel puts the slider back on Max.
- **Folder that isn't a git repository:** the dialog opens with Start disabled and the existing "teams need git" message, since teams need a worktree.

### Settings page

- **Opening it:** a full page that replaces the gear dropdown. The user photo at the bottom of the rail opens it on Profile.
- **Layout:** a section list on the left, content on the right. On a phone-width window the list becomes its own screen.
- **Sections and what each holds today or newly:**

  | Section | Contents |
  |---|---|
  | **Profile** | Photo, display name from sync or set locally, sync account email |
  | **Appearance** | Theme dark / light / system |
  | **Language** | English / Español |
  | **Accounts** | The accounts list with colour, rename and remove (existing dialogs), Shared config, and "Open setup" |
  | **Sync and devices** | `SyncSettings`, `Devices` |
  | **Phone** | The `PhoneDialog` content |
  | **Notifications** | Existing notification settings |
  | **Updates** | Existing update check |
  | **About** | Version, licence, credits including lumesec and Lobe Icons |

### User photo

- **Default:** the GitHub or Google picture from the sync sign-in, never from any CLI.
  - The desktop's sign-in adds the `profile` scope (today `openid email offline_access`, `sync/auth.rs`) and reads `name` and `picture` from the ID token.
  - Someone already signed in gets the photo after their next sign-in; Settings → Profile shows a "Sign in again to get your photo" link meanwhile.
  - Rust downloads the picture once after sign-in and stores it in the app data folder. The page CSP (`img-src 'self' blob: data:`) is not widened.
- **Own photo:** the owner can replace it with an image file in Settings → Profile. It is resized to 256 px and stored in Nexum's app data folder, and it is not synced.
- **Fallback:** initials when there is neither.

### Sign-in pages and result pages

- **Worker pages:** `loginPage` and `consentPage` in `worker/src/pages.ts` are restyled with the same tokens, inline CSS and no outside fonts. A monospace system stack is the fallback.
- **Result pages:** the loopback page in `src-tauri/src/sync/auth.rs` becomes the result page. Today it answers the browser at once with one fixed page. It will hold the browser's request open until the code exchange in `sync/commands.rs` finishes (at most 30 s), so "approved" means the sign-in really worked:
  - **Approved:** "NEXUM GRID APPROVES YOUR ENTRY".
  - **Refused, or an error came back:** "THE FIREWALL STOPPED YOU FROM ENTERING".
  - **Animation:** scanlines, a short glitch, the heading decoding from symbols, and a typed log. All of it is inline, with no scripts from outside.
  - **Text:** the frontend passes both translated texts, the way `close_text` is passed today. Spanish text goes in `es.json`.
  - **Reduced motion:** the final state shows at once.

### Forms

Every dialog and form is restyled with the shadcn components, with no new fields: account add / sign-in / shared config, sync setup / join / recover / approve / merge, new team, phone pairing, queue, review, merge.

### Responsive

- **Desktop window breakpoints:**

  | Width | Layout |
  |---|---|
  | Under 640 px | The rail hides; the sidebar becomes a drawer opened by a menu button; panes stack |
  | 640 px to 1024 px | Narrower sidebar |
  | Above 1024 px | Today's layout |

- **Phone control page:** `src/mobile` is restyled with the same tokens and checked at 375 px and 768 px.

## Testing

- **Vitest:**
  - the model menu (pick by click and by number; the Effort row opens the slider);
  - the effort mapping (each stop → the `--effort` value; Ultracode → max);
  - Ultracode in an ordinary chat opens the pre-filled dialog, and Cancel returns to Max;
  - Ultracode in a team chat toggles auto hand-over;
  - the model display names;
  - the Settings sections render;
  - the photo fallback order.
- **Rust:** the loopback result page carries the approved or refused text, and has no outside URLs.
- **Worker:** the existing page tests are updated.
- **ESLint:** `react/jsx-no-literals` keeps every new string in i18n.

## Left to the builder

- Exact spacing, sizes and breakpoints within the mockup's look.
- How tokens are migrated mechanically (codemod or by hand), as long as no old token name remains.
- Where Magic UI HyperText is applied, within "screen headings".

## Decided after the builder check

- Ultracode in an ordinary chat starts a new Planner in the team's worktree, briefed with the chat's conversation (owner, 2026-12-11).
