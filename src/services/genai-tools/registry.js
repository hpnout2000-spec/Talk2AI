/* ════════════════════════════════════════════════════════════════════
   GenAI Tool Registry — Unified Domain-Grouped Tool Architecture
   Inspired by OpenCode & Claude Code:
   - Single source of truth for schemas, prompt docs, permissions, execution & UI
   - Domain grouping (character, chat, lorebook, memory, group, game, app, ...)
   - Preamble policies (forbidden / required_short / optional / monolithic)
   - Automatic output truncation + actionable errors
   - 100% backwards-compatible with legacy `genai_action` names & history
   ════════════════════════════════════════════════════════════════════ */

import { escapeHtml } from '../../utils/helpers.js';

export const WRENCH_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" class="tool-wrench-icon"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>`;

export const DONE_TEXT_STYLE = 'background: none; -webkit-background-clip: initial; background-clip: initial; color: var(--text-tertiary); -webkit-text-fill-color: var(--text-tertiary); font-style: italic; font-size: var(--text-xs); margin: 0; padding: 0;';

/**
 * Render the standard inline done badge (preserving exact VibeChatting typography).
 */
export function buildDoneBadgeHtml(text, extraHtml = '') {
  return `<span class="genai-working-text" style="${DONE_TEXT_STYLE}">${WRENCH_SVG}${escapeHtml(text)}</span>${extraHtml}`;
}

/**
 * Render an optional collapsible details block (e.g., edit diff preview)
 * matching the exact muted/glass aesthetic of GenAI timeline items.
 */
export function buildDetailsHtml(summaryText, bodyHtml) {
  return `<details class="genai-tool-details" style="margin-top: 6px; font-size: 0.82em; color: var(--text-muted); width: 100%;">
    <summary style="cursor: pointer; opacity: 0.8; padding: 2px 0; outline: none; font-style: normal; user-select: none;">${escapeHtml(summaryText)}</summary>
    <div style="margin-top: 6px; padding: 6px 10px; border-left: 2px solid var(--border-light); background: rgba(255,255,255,0.03); border-radius: 0 var(--radius-sm) var(--radius-sm) 0; font-style: normal; max-height: 220px; overflow-y: auto; white-space: pre-wrap; word-break: break-word;">${bodyHtml}</div>
  </details>`;
}

/**
 * Legacy flat action name -> canonical { tool, action, paramMap? }
 * Keeps 100% compatibility with old saved histories and models that emit old names.
 */
export const LEGACY_ACTION_MAP = {
  // Character
  get_all_characters: { tool: 'character', action: 'search' },
  get_character: { tool: 'character', action: 'get' },
  get_character_card: { tool: 'character', action: 'get' },
  get_character_info: { tool: 'character', action: 'get' },
  save_character: { tool: 'character', action: '_legacy_save' },

  // Chat
  get_chat_history: { tool: 'chat', action: '_legacy_history' },
  gethistory: { tool: 'chat', action: 'read', defaults: { session_id: 'current', full: true } },
  get_chat_context: { tool: 'chat', action: 'read', defaults: { session_id: 'current', full: true } },
  get_ai_comments: { tool: 'chat', action: 'comments' },
  send_chat_message: { tool: 'chat', action: 'send' },
  create_new_chat: { tool: 'chat', action: 'create' },
  create_chat: { tool: 'chat', action: 'create' },
  switch_chat: { tool: 'chat', action: 'switch' },
  rename_chat: { tool: 'chat', action: 'rename' },
  check_vibe_goal: { tool: 'chat', action: 'check_goal' },

  // Memory
  recall_memories: { tool: 'memory', action: 'recall' },
  save_to_smart_context: { tool: 'memory', action: 'save_context' },
  add_memory: { tool: 'memory', action: 'add_fact' },
  delete_memory: { tool: 'memory', action: 'delete_fact' },
  list_memories: { tool: 'memory', action: 'list_facts' },

  // Group
  get_group_chats: { tool: 'group', action: 'list' },
  create_group: { tool: 'group', action: 'create' },
  add_member_to_group: { tool: 'group', action: 'add_member' },
  remove_member_from_group: { tool: 'group', action: 'remove_member' },
  switch_group_chat: { tool: 'group', action: 'switch' },
  get_group_chat_history: { tool: 'group', action: 'read' },

  // Game
  get_games: { tool: 'game', action: 'list' },
  create_game: { tool: 'game', action: 'create' },
  switch_game: { tool: 'game', action: 'switch' },
  get_game_state: { tool: 'game', action: 'state' },
  send_game_action: { tool: 'game', action: 'act' },
  rename_game: { tool: 'game', action: 'rename' },

  // App & Skills
  set_setting: { tool: 'app', action: 'set_setting' },
  get_skills: { tool: 'app', action: 'list_skills' },
  read_skill: { tool: 'app', action: 'read_skill' },
  set_skill_active: { tool: 'app', action: 'toggle_skill' },
  generate_name: { tool: 'app', action: 'generate_name' },

  // Image / Media
  generate_image: { tool: 'image', action: 'generate' },
  ImageRed: { tool: 'image', action: 'edit' },
  analyze_image: { tool: 'image', action: 'edit' },
  viewimage: { tool: 'image', action: 'view' },

  // Web
  web_search: { tool: 'web', action: 'search' },
  web_fetch: { tool: 'web', action: 'fetch' },

  // Gelbooru
  gelbooru_search_posts: { tool: 'gelbooru', action: 'search' },
  gelbooru_get_post: { tool: 'gelbooru', action: 'post' },
  gelbooru_get_image: { tool: 'gelbooru', action: 'image' },
  gelbooru_search_tags: { tool: 'gelbooru', action: 'tags' },
  gelbooru_get_comments: { tool: 'gelbooru', action: 'comments' },
  gelbooru_get_random_post: { tool: 'gelbooru', action: 'random' },

  // nHentai
  nhentai_search_galleries: { tool: 'nhentai', action: 'search' },
  nhentai_get_gallery: { tool: 'nhentai', action: 'gallery' },
  nhentai_debug_gallery: { tool: 'nhentai', action: 'debug_gallery' },
  nhentai_get_cover: { tool: 'nhentai', action: 'cover' },
  nhentai_get_page: { tool: 'nhentai', action: 'page' },
  nhentai_search_tags: { tool: 'nhentai', action: 'search_tags' },
  nhentai_get_tags_by_ids: { tool: 'nhentai', action: 'tags_by_ids' },
  nhentai_get_tags_by_type: { tool: 'nhentai', action: 'tags_by_type' },
  nhentai_get_tag_by_slug: { tool: 'nhentai', action: 'tag_by_slug' },
  nhentai_get_popular_galleries: { tool: 'nhentai', action: 'popular' },
  nhentai_get_random_gallery: { tool: 'nhentai', action: 'random' },
  nhentai_get_related_galleries: { tool: 'nhentai', action: 'related' },
  nhentai_get_download_link: { tool: 'nhentai', action: 'download' },

  // Character Creator
  add_char_fact: { tool: 'creator', action: 'add_fact' },
  remove_char_fact: { tool: 'creator', action: 'remove_fact' },
  set_char_final_text: { tool: 'creator', action: 'set_text' },
  show_char_tab: { tool: 'creator', action: 'show_tab' },

  // Skill Creator
  edit_skill_line: { tool: 'skill_editor', action: 'edit_line' },
  add_skill_lines: { tool: 'skill_editor', action: 'add_lines' },
  set_skill_name: { tool: 'skill_editor', action: 'set_name' },
  set_skill_document: { tool: 'skill_editor', action: 'set_document' },
  replace_skill_range: { tool: 'skill_editor', action: 'replace_range' },
  delete_skill_lines: { tool: 'skill_editor', action: 'delete_lines' },

  // Control
  silent: { tool: 'control', action: 'silent' },
};

/**
 * Normalize ANY tool invocation (grouped `{tool, action}`, dotted `"character.search"`,
 * native OpenAI `{name, arguments}`, or legacy `{genai_action}`) into a canonical object.
 */
export function normalizeToolCall(raw) {
  if (!raw || typeof raw !== 'object') return null;

  // Already normalized? Ensure canonical fields exist
  const copy = { ...raw };

  // Case 1: New grouped format { tool: "character", action: "search", ... }
  if (typeof copy.tool === 'string' && copy.tool.trim()) {
    let toolName = copy.tool.trim();
    let actionName = typeof copy.action === 'string' ? copy.action.trim() : '';

    // Support dotted format in `tool`: { tool: "character.search" }
    if (toolName.includes('.') && !actionName) {
      const [t, ...rest] = toolName.split('.');
      toolName = t.trim();
      actionName = rest.join('.').trim();
    }

    // Check if someone wrote a legacy name inside `tool`, e.g. { tool: "get_all_characters" }
    if (!actionName && LEGACY_ACTION_MAP[toolName]) {
      const mapped = LEGACY_ACTION_MAP[toolName];
      toolName = mapped.tool;
      actionName = mapped.action;
      if (mapped.defaults) {
        Object.entries(mapped.defaults).forEach(([k, v]) => {
          if (copy[k] === undefined) copy[k] = v;
        });
      }
    }

    // Special case for game.act where `action` collides with RPG choice text if model wrote `choice` or `action_text`
    const canonicalId = actionName ? `${toolName}.${actionName}` : toolName;
    return {
      ...copy,
      tool: toolName,
      action: actionName,
      genai_action: canonicalId,
    };
  }

  // Case 2: `genai_action` or `name` (legacy or dotted)
  const rawName = (copy.genai_action || copy.name || '').trim();
  if (!rawName) return null;

  // Dotted format inside genai_action: { genai_action: "character.search" }
  if (rawName.includes('.')) {
    const [toolName, ...rest] = rawName.split('.');
    const actionName = rest.join('.').trim();
    return {
      ...copy,
      tool: toolName.trim(),
      action: actionName,
      genai_action: `${toolName.trim()}.${actionName}`,
    };
  }

  // Legacy flat name
  const mapped = LEGACY_ACTION_MAP[rawName];
  if (mapped) {
    const result = {
      ...copy,
      ...(mapped.defaults || {}),
      tool: mapped.tool,
      action: mapped.action,
      genai_action: `${mapped.tool}.${mapped.action}`,
      _legacy_name: rawName,
    };
    // Preserve RPG `action` text parameter when mapping legacy `send_game_action`
    if (rawName === 'send_game_action' && typeof copy.action === 'string') {
      result.choice = copy.choice || copy.action;
      result.action = 'act';
    }
    return result;
  }

  // Unknown direct name — keep as tool with empty action so executor gives helpful error
  return {
    ...copy,
    tool: rawName,
    action: typeof copy.action === 'string' ? copy.action : '',
    genai_action: copy.action ? `${rawName}.${copy.action}` : rawName,
  };
}

/**
 * Truncate excessively large tool outputs (OpenCode pattern) so context stays healthy.
 */
export function truncateToolResult(result, maxChars = 16000) {
  if (!result || typeof result !== 'object') return result;
  if (result._type === 'image' || result._type === 'vision_image') return result;

  let serialized;
  try {
    serialized = JSON.stringify(result);
  } catch {
    return result;
  }
  if (serialized.length <= maxChars) return result;

  // Clone and trim large string or array fields cleanly
  const trimmed = { ...result };
  for (const [k, v] of Object.entries(trimmed)) {
    if (k === 'base64' || k === '_base64') continue;
    if (typeof v === 'string' && v.length > maxChars * 0.65) {
      const cap = Math.floor(maxChars * 0.65);
      trimmed[k] = v.slice(0, cap) + `\n... [truncated ${v.length - cap} chars. Narrow your query or use offset/limit/fields.]`;
      trimmed._truncated = true;
    } else if (Array.isArray(v) && JSON.stringify(v).length > maxChars * 0.65) {
      const half = Math.max(5, Math.floor(v.length / 2));
      trimmed[k] = v.slice(0, half);
      trimmed._truncated = true;
      trimmed._truncated_note = `Array "${k}" trimmed from ${v.length} to ${half} items. Use limit/offset or a more specific query.`;
    }
  }
  return trimmed;
}

class GenAIToolRegistry {
  constructor() {
    this.tools = new Map();
  }

  register(def) {
    if (!def || !def.name) throw new Error('Tool definition requires a name');
    this.tools.set(def.name, def);
    return def;
  }

  get(name) {
    return this.tools.get(name) || null;
  }

  getAll() {
    return Array.from(this.tools.values());
  }

  getEnabledTools(ctx = {}) {
    return this.getAll().filter(t => {
      if (typeof t.isEnabled === 'function') {
        return !!t.isEnabled(ctx);
      }
      return true;
    });
  }

  getActionMeta(callOrRaw) {
    const call = normalizeToolCall(callOrRaw);
    if (!call) return null;
    const def = this.get(call.tool);
    if (!def) return null;
    const actMeta = def.actions?.[call.action] || null;
    return { def, actMeta, call };
  }

  // ── Classification helpers (work for BOTH new grouped & legacy saved history) ──

  isCognitiveCall(raw) {
    const call = normalizeToolCall(raw);
    if (!call) return false;
    return call.tool === 'memory' && (call.action === 'recall' || call.action === 'save_context');
  }

  getCognitiveState(raw) {
    const call = normalizeToolCall(raw);
    if (!call || call.tool !== 'memory') return null;
    if (call.action === 'recall') return 'recalling';
    if (call.action === 'save_context') return 'remembering';
    return null;
  }

  isWebCall(raw) {
    const call = normalizeToolCall(raw);
    if (!call) return false;
    return call.tool === 'web' && (call.action === 'search' || call.action === 'fetch');
  }

  getWebSubAction(raw) {
    const call = normalizeToolCall(raw);
    if (!call || call.tool !== 'web') return null;
    if (call.action === 'search') return 'web_search';
    if (call.action === 'fetch') return 'web_fetch';
    return null;
  }

  isContextCall(raw) {
    const call = normalizeToolCall(raw);
    if (!call) return false;
    return call.tool === 'chat' && call.action === 'read' && (call.full || call._legacy_name === 'gethistory' || call._legacy_name === 'get_chat_context');
  }

  isMonolithicCall(raw) {
    const call = normalizeToolCall(raw);
    if (!call) return false;
    return call.tool === 'creator' || call.tool === 'skill_editor';
  }

  isSilentCall(raw) {
    const call = normalizeToolCall(raw);
    return !!call && call.tool === 'control' && call.action === 'silent';
  }

  isMemoryListCall(raw) {
    const call = normalizeToolCall(raw);
    return !!call && call.tool === 'memory' && call.action === 'list_facts';
  }

  isImageRedCall(raw) {
    const call = normalizeToolCall(raw);
    return !!call && call.tool === 'image' && call.action === 'edit';
  }

  isViewImageCall(raw) {
    const call = normalizeToolCall(raw);
    return !!call && call.tool === 'image' && call.action === 'view';
  }

  isFasterAction(raw) {
    const call = normalizeToolCall(raw);
    if (!call) return false;
    const meta = this.getActionMeta(call);
    if (meta?.actMeta?.fasterAction) return true;
    // Legacy fallback
    return (
      (call.tool === 'image' && call.action === 'generate') ||
      (call.tool === 'memory' && call.action === 'add_fact') ||
      (call.tool === 'character' && (call.action === 'create' || call.action === 'edit' || call.action === '_legacy_save')) ||
      (call.tool === 'creator')
    );
  }

  requiresApproval(raw, settings = {}) {
    const call = normalizeToolCall(raw);
    if (!call) return false;
    if (this.isWebCall(call)) {
      return !settings.web_search_auto_approve;
    }
    const meta = this.getActionMeta(call);
    return meta?.actMeta?.permission === 'ask';
  }

  getApprovalDescription(raw) {
    const call = normalizeToolCall(raw);
    if (!call) return 'выполнить действие';
    const meta = this.getActionMeta(call);
    if (meta?.def?.formatApproval) {
      return meta.def.formatApproval(call);
    }
    return `выполнить действие <strong style="color:var(--primary)">"${escapeHtml(call.genai_action)}"</strong>`;
  }

  /**
   * Execute a normalized or raw tool call through the registry.
   */
  async execute(rawCall, ctx = {}) {
    const call = normalizeToolCall(rawCall);
    if (!call || !call.tool) {
      return { error: 'Tool call is missing "tool" name. Format: {"tool":"<group>","action":"<operation>",...}' };
    }

    if (call.tool === 'control' && call.action === 'silent') {
      return { silent: true };
    }

    const def = this.get(call.tool);
    if (!def) {
      const enabledNames = this.getEnabledTools(ctx).map(t => t.name).join(', ');
      return {
        error: `Unknown tool group "${call.tool}". Available tool groups right now: [${enabledNames}]. Retry with a valid tool group.`
      };
    }

    if (def.actions && Object.keys(def.actions).length > 0 && !call.action) {
      const validActions = Object.keys(def.actions).filter(a => !a.startsWith('_')).join(', ');
      return {
        error: `Tool "${call.tool}" requires an "action" parameter. Valid actions for "${call.tool}": [${validActions}].`
      };
    }

    try {
      const rawResult = await def.execute(call, ctx);
      return truncateToolResult(rawResult);
    } catch (err) {
      console.error(`[GenAI Tool] "${call.genai_action}" failed:`, err);
      return { error: err?.message || String(err) };
    }
  }

  /**
   * Human-readable status text while a tool is running.
   */
  formatWorkingText(rawCall) {
    const call = normalizeToolCall(rawCall);
    if (!call) return 'Working...';
    const def = this.get(call.tool);
    if (def?.formatWorking) {
      const text = def.formatWorking(call);
      if (text) return text;
    }
    const label = def?.label || call.tool;
    return call.action ? `${label} · ${call.action}...` : `${label} · Working...`;
  }

  /**
   * Inner HTML for a completed tool badge (placed inside `.genai-inline-tool.genai-tool-done`).
   */
  formatResultBadge(rawCall, result) {
    const call = normalizeToolCall(rawCall);
    if (result && result.error) {
      return buildDoneBadgeHtml(`Error · ${result.error}`);
    }
    if (!call) {
      return buildDoneBadgeHtml('Action completed');
    }
    const def = this.get(call.tool);
    if (def?.formatBadge) {
      const html = def.formatBadge(call, result);
      if (html !== null && html !== undefined) return html;
    }
    const label = def?.label || call.tool;
    return buildDoneBadgeHtml(`${label} · ${call.action || 'completed'}`);
  }

  /**
   * Continuation reminder / steering hint after a tool finishes (when needed).
   */
  getContinuationHint(rawCall, result) {
    const call = normalizeToolCall(rawCall);
    if (!call) return '';
    const def = this.get(call.tool);
    if (def?.getContinuationHint) {
      return def.getContinuationHint(call, result) || '';
    }
    return '';
  }

  /**
   * Build compact, domain-grouped Prompt-JSON tool documentation for the system prompt.
   * Dynamically includes ONLY tools enabled for the current mode/skills/settings.
   */
  buildPromptDocumentation(ctx = {}) {
    const enabled = this.getEnabledTools(ctx);
    const { isCharacterCreationMode, isSkillCreatorMode, settings = {} } = ctx;
    const lines = [];

    if (isCharacterCreationMode) {
      lines.push('## Available Tools (Monolithic Mode)');
      lines.push('Call tools using one-line JSON: `{"tool":"<group>","action":"<op>",...params}`.');
      lines.push('IMPORTANT: In this editor mode, write monolithically — emit your JSON tool calls on their own lines and IMMEDIATELY continue writing your conversational text and further tool calls in the same response. Do NOT stop after a JSON block.');
    } else {
      lines.push('## Available Domain Tools');
      lines.push('Call tools using a single-line JSON object on its own line: `{"tool":"<group>","action":"<operation>",...params}`.');
      lines.push('After emitting a tool JSON line, STOP generating immediately — the system will execute it and invoke you again with the result.');

      lines.push('\n### Tool Preamble Policy (CRITICAL — Follow strictly per tool type):');
      lines.push('- **SILENT / ZERO PREAMBLE (`memory.recall`, `memory.save_context`)**: Output the JSON IMMEDIATELY as the very first character with ZERO words, intro, or status text before it.');
      lines.push('- **MANDATORY SHORT STATUS (1–5 words BEFORE JSON)**: For search, read, edit, switch, web, image, lorebook, group, game, and app tools, ALWAYS write a natural 1–5 word status note in the user\'s language right before the JSON explaining what you are about to do (e.g., "Searching characters...", "Updating Lena\'s description...", "Reading chat history...", "Searching the web..."). This short note auto-collapses into the UI timeline once done.');
      lines.push('- **OPTIONAL PREAMBLE (`memory.add_fact`, `memory.delete_fact`, `memory.list_facts`)**: Brief note optional.');
      if (isSkillCreatorMode) {
        lines.push('- **SKILL STUDIO (`skill_editor` — MONOLITHIC)**: You may emit one or more `skill_editor` JSON lines and IMMEDIATELY continue writing your reply in the same response without stopping. For any other tool (`chat`, `character`, `app`, `lorebook`, etc.), still STOP after the JSON line to receive the result.');
      }
      if (settings.genai_faster_actions) {
        lines.push('- **FASTER ACTIONS ACTIVE**: For `image.generate`, `memory.add_fact`, `character.create`, `character.edit`, write your COMPLETE final response to the user FIRST and put the JSON tool call on the very last line (there will be no continuation turn).');
      }
    }

    lines.push('');

    for (const def of enabled) {
      if (def.name === 'control') continue;
      lines.push(`### \`${def.name}\` — ${def.description}`);
      const actions = def.actions || {};
      for (const [actName, meta] of Object.entries(actions)) {
        if (actName.startsWith('_')) continue;
        if (typeof meta.isEnabled === 'function' && !meta.isEnabled(ctx)) continue;

        const paramList = Object.entries(meta.params || {})
          .map(([pName, pSpec]) => {
            const req = pSpec.required ? '' : '?';
            const typeStr = pSpec.enum ? pSpec.enum.map(v => `"${v}"`).join('|') : (pSpec.type || 'string');
            const desc = pSpec.description ? ` (${pSpec.description})` : '';
            return `${pName}${req}: ${typeStr}${desc}`;
          })
          .join('; ');

        const preambleTag = meta.preamble === 'forbidden'
          ? ' [NO PREAMBLE]'
          : meta.permission === 'ask'
            ? ' [USER APPROVAL]'
            : '';

        lines.push(`- **${actName}**${preambleTag}: ${meta.summary}`);
        if (paramList) {
          lines.push(`  Params: ${paramList}`);
        }
        if (meta.example) {
          const ex = typeof meta.example === 'function' ? meta.example(ctx) : meta.example;
          if (ex) lines.push(`  Ex: ${JSON.stringify(ex)}`);
        }
      }
      if (def.extraPromptRules) {
        const extra = typeof def.extraPromptRules === 'function' ? def.extraPromptRules(ctx) : def.extraPromptRules;
        if (extra) lines.push(extra);
      }
      lines.push('');
    }

    return lines.join('\n');
  }

  /**
   * Compact system-prompt behavioral policy used when OpenAI Native Tool Calling
   * is active (OpenCode pattern: schemas are sent via API `tools`, so we avoid
   * duplicating raw JSON syntax docs and save hundreds of context tokens).
   */
  buildNativePromptPolicy(ctx = {}) {
    const enabled = this.getEnabledTools(ctx).filter(t => t.name !== 'control');
    const { settings = {} } = ctx;
    const lines = [
      '## Native Tool Calling Policy',
      'You have access to native function tools declared via the API tool schema.',
      '- Call tools ONLY through the native tool-calling mechanism (NEVER print raw JSON tool blocks or markdown ```json tool objects in your reply text).',
      '- You may invoke multiple independent read/search tools in parallel in a single turn when helpful.',
      '- After receiving tool results, synthesize a natural answer for the user without repeating raw JSON.',
      '- **SILENT / ZERO PREAMBLE (`memory` with `recall` / `save_context`)**: Call directly with no introductory text.',
      '- **BRIEF STATUS (optional 1–5 words)**: For search, read, edit, web, image, lorebook, group, game, or app tools, you may optionally include a brief 1–5 word status note in the user\'s language before calling the tool.',
    ];
    if (settings.genai_faster_actions) {
      lines.push('- **FASTER ACTIONS ACTIVE**: For `image.generate`, `memory.add_fact`, `character.create`, `character.edit`, include your complete final response to the user alongside the tool call (there will be no follow-up turn).');
    }
    if (ctx.isSkillCreatorMode) {
      lines.push('- **SKILL STUDIO ACTIVE (`skill_editor`)**: You can directly draft, rewrite, or surgically edit the open skill document via the native `skill_editor` tool alongside your normal tools.');
    }
    if (enabled.length > 0) {
      lines.push(`- Enabled tool groups: ${enabled.map(t => `\`${t.name}\``).join(', ')}.`);
    }
    return lines.join('\n');
  }

  /**
   * Sanitize a tool function name returned by native tool_calls
   * (handles OpenCode-documented local-model prefixes like `functions.character`,
   * `tool.web`, `assistant.chat`, or dotted `character.search`).
   */
  sanitizeNativeToolName(rawName) {
    if (!rawName || typeof rawName !== 'string') return { tool: '', action: '' };
    let cleaned = rawName.trim();
    cleaned = cleaned.replace(/^(?:functions|function|tools|tool|assistant|default_api|call)[.:/]+/i, '');
    if (cleaned.includes('.')) {
      const [t, ...rest] = cleaned.split('.');
      return { tool: t.trim(), action: rest.join('.').trim() };
    }
    return { tool: cleaned, action: '' };
  }

  /**
   * Build OpenAI-compatible `tools` JSON Schema array for Native Tool Calling
   * (KoboldCpp/llama.cpp --jinja, OpenRouter, OpenAI, Ollama, Claude, etc.).
   */
  buildOpenAITools(ctx = {}) {
    const enabled = this.getEnabledTools(ctx);
    const out = [];

    for (const def of enabled) {
      if (def.name === 'control') continue;
      const actions = def.actions || {};
      const activeActionEntries = Object.entries(actions).filter(([k, m]) => {
        if (k.startsWith('_')) return false;
        if (typeof m.isEnabled === 'function' && !m.isEnabled(ctx)) return false;
        return true;
      });
      if (activeActionEntries.length === 0) continue;

      const actionDescriptions = activeActionEntries.map(([k, m]) => {
        const reqParams = Object.entries(m.params || {})
          .filter(([, p]) => p.required)
          .map(([pName]) => pName);
        const reqNote = reqParams.length > 0 ? ` (requires: ${reqParams.join(', ')})` : '';
        return `${k}: ${m.summary}${reqNote}`;
      }).join(' | ');

      const properties = {
        action: {
          type: 'string',
          enum: activeActionEntries.map(([k]) => k),
          description: actionDescriptions
        }
      };

      for (const [, meta] of activeActionEntries) {
        for (const [pName, pSpec] of Object.entries(meta.params || {})) {
          if (pName === 'action') continue;
          if (!properties[pName]) {
            const resolvedType = pSpec.jsonType || (
              pSpec.type === 'number' ? 'number'
                : pSpec.type === 'boolean' ? 'boolean'
                  : pSpec.type === 'array' ? 'array'
                    : pSpec.type === 'object' ? 'object'
                      : 'string'
            );
            const prop = {
              type: resolvedType,
              description: pSpec.description || ''
            };
            if (pSpec.enum) prop.enum = pSpec.enum;
            if (resolvedType === 'array') {
              prop.items = pSpec.items || { type: 'string' };
            }
            properties[pName] = prop;
          }
        }
      }

      const extraRules = typeof def.extraPromptRules === 'function' ? def.extraPromptRules(ctx) : (def.extraPromptRules || '');
      const fullDescription = [def.description, extraRules].filter(Boolean).join('\n').trim();

      out.push({
        type: 'function',
        function: {
          name: def.name,
          description: fullDescription,
          parameters: {
            type: 'object',
            properties,
            required: ['action']
          }
        }
      });
    }

    return out;
  }
}

export const toolRegistry = new GenAIToolRegistry();
