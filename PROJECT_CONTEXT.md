# VibeChatting — Architecture & Project Context

> **For AI Assistants:** Read this file at the start of any new session/conversation to gain an immediate, complete understanding of the codebase structure, design system, UI rules, and state management.

---

## 1. Application Overview
**VibeChatting** is a desktop LLM frontend built with **Vanilla HTML/CSS/JavaScript (ES Modules, no bundler)** and packaged with **Tauri**. It provides a Liquid Glass / Spatial Double-Blur dark-theme UI with real-time token streaming, multi-agent AI features, World Info Lorebooks, RPG game engine, book co-writer, and a universal OOC assistant (*GenAI*) with modular OpenAI-compatible Native Tool Calling and Prompt-JSON tool support.

---

## 2. Directory & Component Map

### `src/`
- **`index.html`** — Single Page Application shell containing:
  - Left collapsible sidebar (`#sidebar.sidebar`)
  - Main chat area (`#main-content.main-content`) with absolute floating Liquid Glass header (`.chat-header`)
  - Right sliding panels (`#genai-sidebar`, `#ai-comments-sidebar`)
  - Spatial Double-Blur & standard modals (Settings, Connections, Personas, Character Creator, Advanced Settings, Lorebooks, GenAI Context Breakdown, GenAI Skills/Memories/Web Search, Novelty Ledger, Lightbox)
- **`main.js`** — Main entry point:
  - Initializes all modules, stores, window controls (Tauri), local sync, and settings.
  - Exposes modal helpers (`openWindow`, `closeWindow`, `showToast`, `showConfirm`, `showPrompt`).
  - Controls **Left Sidebar** collapse/expand (`toggleLeftSidebar()`, persistent via `localStorage`) and **User Persona Morphing Container** (`#user-name-morph-container`).

### `src/components/`
- **`chat.js`** — Core character chat engine:
  - Message rendering, real-time streaming parser, swipe actions, branch navigation, slash commands (`/btw`, etc.).
  - Avatar rendering, quick action tooltips, AI commenter, suggester, quick Lorebooks toggle menu & active lorebook indicators.
- **`character-panel.js`** — Character cards, SillyTavern JSON/PNG card import/export, alternate greetings, token counters.
- **`genai-panel.js`** — GenAI OOC assistant panel (Liquid Glass UI):
  - Floating header with morphing chat menu (`#genai-chat-menu-morph`), 4-pod Liquid Glass input dock (`#genai-input-dock`) with GPU FLIP transitions, Context Donut indicator (`#genai-context-indicator`).
  - Empty state with **Suggest ideas** (English OOC discussion/brainstorming starters built from recent character chats, using the active GenAI generation preset).
  - Fullscreen expansion (`#btn-genai-fullscreen`, `body.genai-fullscreen`) and slide-in lifecycle (`openGenAIPanel()`, `closeGenAIPanel()`).
  - Tool execution loop supporting both **Native Tool Calls** (`tools` JSON Schema + streaming `delta.tool_calls` + chronological `assistant(tool_calls) → tool → assistant` history) and **Prompt-JSON** mode.
- **`genai-fetched-data-mgr.js`** — Spatial Double-Blur monochrome **GenAI Context Breakdown** modal (`#modal-genai-fetched-data`).
- **`genai-memories-mgr.js`, `genai-smart-context-mgr.js`, `genai-skills-mgr.js`, `genai-skill-creator.js`, `genai-web-search-mgr.js`** — GenAI sub-managers and split-screen skill/character creators.
- **`advanced-settings.js`** — **Reference design modal (`#advanced-settings-modal`)**: System prompt presets, generation/sampler presets (with Thinking vs Non-Thinking sync), instruct/context templates, AI comments & dice prompts.
- **`lorebook-ui.js`** — Spatial Double-Blur Master-Detail **Lorebooks** manager (`#lorebook-editor-modal`): library sidebar, search/filters (`All / Enabled / Const`), per-chat `Active` toggle, `Favorite`, SillyTavern JSON import/export, live token estimates, and dedicated `Global Settings` tab.
- **`settings-panel.js`** — Main Settings & **Connections** tab (including `Connections → Advanced` options such as `Fix genai cache hit` and `Native tool calls`).
- **`novelty-ledger-viewer.js`, `memory-viewer.js`, `storage-panel.js`, `album-view.js`** — Utility viewers and storage management.
- **`group-chat-view.js`, `group-chat-panel.js`, `game-view.js`, `cowriter-view.js`, `cowriter-panel.js`** — Group chats, RPG game mode, and book co-writer workbench.

### `src/services/`
- **`api.js`** — LLM API client supporting Kobold.cpp, llama.cpp (`--jinja`), OpenAI, OpenRouter, Claude, Ollama with SSE streaming, `delta.tool_calls` reassembly, graceful fallback if a backend rejects `tools`, and preset sampler resolution (`active_generation_preset_id` vs `active_genai_generation_preset_id` for `isGenAI: true`).
- **`genai-tools/`** — Modular GenAI tool registry (`index.js`, `registry.js`, `character-tool.js`, `chat-tool.js`, `lorebook-tool.js`, `memory-tool.js`, `group-game-tools.js`, `app-media-skill-tools.js`):
  - Single source of truth generating both Prompt-JSON docs and OpenAI `tools` JSON Schemas (`buildOpenAITools`), compact native prompt policy (`buildNativePromptPolicy`), and local-model tool name prefix sanitization (`sanitizeNativeToolName`).
  - `lorebook-tool.js` provides full 14-action CRUD parity (books, single/batch entries, all trigger/timing fields, chat activation, global settings, live `lorebooks-updated` UI sync).
- **`lorebook-store.js`** — Persistent World Info store (IndexedDB + Tauri + local sync), per-session active lorebook map, global activation settings, and keyword/logic/group-scoring scanner.
- **`chat-store.js`, `character-store.js`, `settings-store.js`, `genai-memory-store.js`, `group-chat-store.js`, `game-store.js`, `cowriter-store.js`** — Persistent state stores.
- **`memory-service.js`, `novelty-ledger-service.js`, `translation-service.js`, `local-sync-service.js`, `comfyui-service.js`** — Domain services.

### `src/styles/`
- **`index.css`** — Design system tokens (colors, spacing, typography, radii), `#app` layout (`padding: 12px; gap: 12px;`), global buttons (`.btn-primary`, `.btn-secondary`, `.btn-icon`, `.btn-icon-text`, `.toggle-switch`), base modal rules.
- **`advanced-settings.css`** — **Design Reference** for Spatial Double-Blur modals (`#advanced-settings-modal`), `.sampler-card` / `.sampler-control-row` / `.sampler-badge` modular dashboard grammar, and monochrome/calm dark controls.
- **`lorebooks.css`** — Spatial Double-Blur styles for `#lorebook-editor-modal` (Master-Detail workbench & Global Settings).
- **`genai.css`** — Liquid Glass GenAI sidebar, floating header, morphing menu, 4-pod input dock, context donut, empty state, Spatial Double-Blur Context Breakdown modal, and fullscreen mode (`body.genai-fullscreen`).
- **`chat.css`** — Main chat UI, floating Liquid Glass header, User Persona Morph container, sticky bottom input area, right sidebar transitions.
- **`characters.css`** — Left sidebar fixed-width sliding transitions (`.sidebar`, `body.sidebar-collapsed`).
- **`animations.css`** — Keyframes, modal open/close animations, and non-disruptive window stacking (`.ui-stacked`).
- **`settings.css`, `groups.css`, `game.css`, `album.css`** — Module-specific stylesheets.

### `src/utils/`
- **`ui-manager.js`** — Window stacking manager (`open`, `close`, `closeTop`, `closeAll`): manages z-index, blocks background interaction, and hides occluded lower modals without pushing/shrinking the background.
- **`helpers.js`, `dice.js`, `jailbreak.js`, `lightbox.js`, `slash-commands.js`, `slash-command-menu.js`** — Shared utilities.

---

## 3. Key Design Patterns & UI Rules

1. **Spatial Double-Blur Modular Modals (Reference: Advanced Settings & Connections):**
   - **Reference aesthetic:** Clean, restrained, monochrome-forward dark glass — **no rainbow badges, no neon gradients, no visual clutter ("AI slop")**.
   - **Two-layer glass architecture:**
     - **Outer shell (`.modal-content`):** Must have `background: transparent`, **NO `backdrop-filter`**, **NO `filter`**, and **NO `opacity ... forwards` animation** on the modal or shell itself (in Chromium, `opacity forwards` creates a Backdrop Root that breaks inner `backdrop-filter`).
     - **Layer 1 (`::before` pseudo-element on shell):** `inset: 0; border-radius: 28px; background: rgba(14, 15, 20, 0.28); backdrop-filter: blur(12px) saturate(1.25); border: 1px solid rgba(255, 255, 255, 0.14);`.
     - **Layer 2 (detached floating modules above `::before`):** Title pill (`height: 42px; border-radius: 999px`), circular close button (`42×42px`), detached left nav card (`border-radius: 20px`), and detached main workspace card (`border-radius: 20px`) with `background: rgba(22, 24, 31, 0.46); backdrop-filter: blur(42px) saturate(1.35); border: 1px solid rgba(255, 255, 255, 0.11);`.
     - **Backdrop:** Soft unblurred dim (`rgba(0, 0, 0, 0.22–0.24)`) so live chat content stays visible through both glass layers.
   - **Applied to:** Advanced Settings (`#advanced-settings-modal`), Settings & subviews (`#settings-panel`, `#modal-settings-game`, `#cowriter-settings-modal`, `#game-settings-modal`), GenAI Context Breakdown (`#modal-genai-fetched-data`), Lorebooks (`#lorebook-editor-modal`), Character Gallery (`#character-gallery-modal`), Novelty Ledger (`#novelty-ledger-modal`). All new or redesigned full-size modals should follow this pattern.

2. **Modal Stacking — No Background Push-Back / Blur:**
   - **Deprecated behavior:** Pushing/scaling/blurring `.sidebar`, `.main-content`, and `.right-sidebar` backward when opening modals is **removed** (adopted from Advanced Settings).
   - Background panels stay **sharp and stationary** whenever any modal opens; `.ui-stacked` only disables background pointer/selection events, while stacked background modals behind another modal fade out cleanly (`.modal.ui-stacked`).

3. **Floating Liquid Glass Header (Top of Chat):**
   - Header is `position: absolute; top: 0; left: 0; right: 0; pointer-events: none;` with soft dark vignette gradient.
   - Left: Circular 44px toggle (`#btn-toggle-sidebar`) + Character Capsule (`.current-character-info`).
   - Right: User Persona Morph Container (`#user-name-morph-container`) + Circular 44px GenAI button (`#btn-toggle-genai-header`).
   - Messages scroll smoothly underneath the floating capsules (`padding-top: 72px`).

4. **Panel Animations (Apple Spring Curve — No Width Squishing):**
   - Both `.sidebar` (`min-width: 280px`) and `.right-sidebar` (`min-width: 320px`) keep fixed widths during slide transitions so text/controls never wrap awkwardly.
   - Timing: `0.42s cubic-bezier(0.16, 1, 0.3, 1)` without artificial bounce keyframes.
   - Avoid `.hidden` (`display: none`) on sliding sidebars so GPU transition history is preserved from frame 0.
   - **Chromium `backdrop-filter` white-flash pitfall:** Never nest `.cloud-progressive-blur` inside scrollable containers or elements animated with `fadeInUp` / opacity transitions; use matching CSS glass borders/highlights instead.

5. **User Persona Morph Container:**
   - Unified container morphing smoothly between 44px pill (`border-radius: 22px`) and 196px card (`border-radius: 20px`) via `--morph-collapsed-width` and `cubic-bezier(0.25, 1, 0.35, 1)`.

---

## 4. Helpful Tips & Constraints
- **No build step:** Pure ES Modules — verify JS changes with `node --check <file>` rather than `npm run build`.
- **UI language:** Currently English-only across all UI copy and GenAI generated UI items (such as `Suggest ideas`).
- Always preserve global button classes (`.btn-icon-text`, `.btn-secondary`, `.btn-primary`, `.toggle-switch`) in `index.css`.
- Keep `#app` at `padding: 12px; gap: 12px;` for symmetrical outer margins.
- Any GenAI background feature (like `Suggest ideas`) that calls `api.chatCompletion` / `api.streamChat` should pass `isGenAI: true` and avoid hardcoding sampler overrides (`temperature`, `max_tokens`, etc.) so the user's active GenAI generation preset is always respected.
