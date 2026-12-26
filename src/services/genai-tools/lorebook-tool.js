/* ════════════════════════════════════════════════════════════════════
   GenAI Domain Tool: `lorebook`
   Full CRUD & activation control for Lorebooks (World Info):
   books, entries (single + batch), all trigger/timing fields,
   chat session activation, and global activation settings.
   ════════════════════════════════════════════════════════════════════ */

import { lorebookStore } from '../lorebook-store.js';
import { chatStore } from '../chat-store.js';
import { escapeHtml } from '../../utils/helpers.js';
import { buildDoneBadgeHtml, buildDetailsHtml } from './registry.js';

const VALID_POSITIONS = ['Before Char', 'After Char', 'Top', 'Bottom'];
const VALID_LOGICS = ['AND ANY', 'AND ALL', 'NOT ANY', 'NOT ALL'];
const VALID_STRATEGIES_GLOBAL = ['Character Lore First', 'Sorted Evenly', 'Global Lore First'];

function resolveLorebook(idOrName) {
  const all = lorebookStore.getAll();
  if (!idOrName) return null;
  const byId = all.find(l => String(l.id) === String(idOrName));
  if (byId) return byId;
  const lower = String(idOrName).trim().toLowerCase();
  return all.find(l => (l.name || '').trim().toLowerCase() === lower) || null;
}

function getActiveSessionId() {
  try {
    return chatStore.getCurrentSession()?.id || 'default';
  } catch {
    return 'default';
  }
}

function notifyLorebookUIChanged() {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lorebooks-updated'));
      if (window.renderChatLorebooksList) window.renderChatLorebooksList();
      if (window.syncLorebookIndicators) window.syncLorebookIndicators();
    }
  } catch { /* ignore in non-DOM envs */ }
}

function normalizeStringArray(val) {
  if (Array.isArray(val)) return val.map(v => String(v).trim()).filter(Boolean);
  if (typeof val === 'string') return val.split(',').map(v => v.trim()).filter(Boolean);
  return [];
}

function normalizePosition(val, fallback = 'Before Char') {
  if (!val) return fallback;
  const s = String(val).trim().toLowerCase();
  if (s === 'before char' || s === 'before_char' || s === '0') return 'Before Char';
  if (s === 'after char' || s === 'after_char' || s === '1') return 'After Char';
  if (s === 'top' || s === 'an_top' || s === '2') return 'Top';
  if (s === 'bottom' || s === 'an_bottom' || s === '3') return 'Bottom';
  return VALID_POSITIONS.includes(val) ? val : fallback;
}

function normalizeLogic(val, fallback = 'AND ANY') {
  if (!val) return fallback;
  const s = String(val).trim().toUpperCase().replace(/_/g, ' ');
  return VALID_LOGICS.includes(s) ? s : fallback;
}

function normalizeNullableBool(val) {
  if (val === null || val === undefined || val === '' || val === 'global') return null;
  if (typeof val === 'boolean') return val;
  if (String(val).toLowerCase() === 'true') return true;
  if (String(val).toLowerCase() === 'false') return false;
  return null;
}

function buildEntryFromPayload(raw = {}, idxOffset = 0) {
  const base = lorebookStore.createEntry();
  const keys = normalizeStringArray(raw.keys ?? raw.key);
  const filter = normalizeStringArray(raw.filter ?? raw.secondary_keys);
  const isConstant = raw.constant !== undefined
    ? Boolean(raw.constant)
    : String(raw.strategy || '').toLowerCase() === 'constant';

  return {
    ...base,
    id: `${Date.now()}_${idxOffset}_${Math.floor(Math.random() * 1000)}`,
    memo: String(raw.memo ?? raw.title ?? raw.name ?? keys[0] ?? 'New Entry').trim(),
    keys,
    filter,
    logic: normalizeLogic(raw.logic, base.logic),
    content: String(raw.content ?? ''),
    enabled: raw.enabled !== false,
    constant: isConstant,
    strategy: isConstant ? 'constant' : 'selective',
    position: normalizePosition(raw.position, base.position),
    depth: raw.depth !== undefined && raw.depth !== null ? Math.max(0, Number(raw.depth)) : base.depth,
    order: raw.order !== undefined && raw.order !== null ? Number(raw.order) : base.order,
    triggerPercent: raw.triggerPercent !== undefined && raw.triggerPercent !== null
      ? Math.max(0, Math.min(100, Number(raw.triggerPercent)))
      : (raw.trigger_percent !== undefined ? Math.max(0, Math.min(100, Number(raw.trigger_percent))) : base.triggerPercent),
    inclusionGroup: String(raw.inclusionGroup ?? raw.inclusion_group ?? raw.group ?? '').trim(),
    groupWeight: raw.groupWeight !== undefined ? Number(raw.groupWeight) : (raw.group_weight !== undefined ? Number(raw.group_weight) : base.groupWeight),
    sticky: raw.sticky !== undefined ? Math.max(0, Number(raw.sticky)) : base.sticky,
    cooldown: raw.cooldown !== undefined ? Math.max(0, Number(raw.cooldown)) : base.cooldown,
    delay: raw.delay !== undefined ? Math.max(0, Number(raw.delay)) : base.delay,
    scanDepth: raw.scanDepth !== undefined && raw.scanDepth !== null && raw.scanDepth !== '' ? Math.max(0, Number(raw.scanDepth)) : null,
    caseSensitive: normalizeNullableBool(raw.caseSensitive ?? raw.case_sensitive),
    wholeWords: normalizeNullableBool(raw.wholeWords ?? raw.whole_words),
    groupScoring: normalizeNullableBool(raw.groupScoring ?? raw.group_scoring),
    priority: raw.priority !== undefined ? Number(raw.priority) : base.priority,
  };
}

function applyEntryPatch(entry, patch = {}, mode = 'set', oldText = '', newText = '') {
  const next = { ...entry };
  const changedFields = [];

  for (const [rawKey, rawVal] of Object.entries(patch)) {
    if (rawVal === undefined) continue;
    const key = rawKey === 'trigger_percent' ? 'triggerPercent'
      : rawKey === 'inclusion_group' ? 'inclusionGroup'
      : rawKey === 'group_weight' ? 'groupWeight'
      : rawKey === 'case_sensitive' ? 'caseSensitive'
      : rawKey === 'whole_words' ? 'wholeWords'
      : rawKey === 'scan_depth' ? 'scanDepth'
      : rawKey === 'group_scoring' ? 'groupScoring'
      : rawKey === 'secondary_keys' ? 'filter'
      : rawKey === 'title' ? 'memo'
      : rawKey;

    if (key === 'enabled') {
      next.enabled = Boolean(rawVal);
      changedFields.push('enabled');
    } else if (key === 'constant') {
      next.constant = Boolean(rawVal);
      next.strategy = next.constant ? 'constant' : 'selective';
      changedFields.push('constant');
    } else if (key === 'strategy') {
      const isConst = String(rawVal).toLowerCase() === 'constant';
      next.strategy = isConst ? 'constant' : 'selective';
      next.constant = isConst;
      changedFields.push('strategy');
    } else if (key === 'keys' || key === 'filter') {
      const incoming = normalizeStringArray(rawVal);
      next[key] = mode === 'append' ? [...new Set([...(next[key] || []), ...incoming])] : incoming;
      changedFields.push(key);
    } else if (key === 'content' || key === 'memo') {
      const cur = String(next[key] || '');
      if (mode === 'replace') {
        if (!oldText || !cur.includes(oldText)) {
          return { error: `old_text not found in entry "${entry.memo || entry.id}" (${key}). Read the entry first with lorebook.get_entry.` };
        }
        next[key] = cur.replace(oldText, String(newText ?? rawVal ?? ''));
      } else if (mode === 'append') {
        const add = String(rawVal ?? newText ?? '').trim();
        next[key] = cur ? `${cur}\n${add}` : add;
      } else {
        next[key] = String(rawVal ?? newText ?? '');
      }
      changedFields.push(key);
    } else if (key === 'position') {
      next.position = normalizePosition(rawVal, next.position);
      changedFields.push('position');
    } else if (key === 'logic') {
      next.logic = normalizeLogic(rawVal, next.logic);
      changedFields.push('logic');
    } else if (key === 'triggerPercent') {
      next.triggerPercent = Math.max(0, Math.min(100, Number(rawVal)));
      changedFields.push('triggerPercent');
    } else if (['order', 'depth', 'groupWeight', 'sticky', 'cooldown', 'delay', 'priority'].includes(key)) {
      const num = Number(rawVal);
      if (!Number.isNaN(num)) {
        next[key] = ['depth', 'sticky', 'cooldown', 'delay'].includes(key) ? Math.max(0, num) : num;
        changedFields.push(key);
      }
    } else if (key === 'inclusionGroup') {
      next.inclusionGroup = String(rawVal || '').trim();
      changedFields.push('inclusionGroup');
    } else if (key === 'scanDepth') {
      next.scanDepth = (rawVal === null || rawVal === '') ? null : Math.max(0, Number(rawVal));
      changedFields.push('scanDepth');
    } else if (['caseSensitive', 'wholeWords', 'groupScoring'].includes(key)) {
      next[key] = normalizeNullableBool(rawVal);
      changedFields.push(key);
    } else {
      return { error: `Unsupported entry field "${rawKey}".` };
    }
  }

  return { entry: next, changedFields };
}

function serializeEntryFull(book, entry) {
  const isConst = entry.strategy === 'constant' || !!entry.constant;
  return {
    lorebook_id: book.id,
    lorebook_name: book.name,
    entry_id: entry.id,
    memo: entry.memo || '',
    keys: entry.keys || [],
    filter: entry.filter || [],
    logic: entry.logic || 'AND ANY',
    content: entry.content || '',
    enabled: entry.enabled !== false,
    constant: isConst,
    strategy: isConst ? 'constant' : 'selective',
    position: entry.position || 'Before Char',
    order: Number(entry.order ?? 100),
    triggerPercent: Number(entry.triggerPercent ?? 100),
    depth: Number(entry.depth ?? 4),
    inclusionGroup: entry.inclusionGroup || '',
    groupWeight: Number(entry.groupWeight ?? 100),
    sticky: Number(entry.sticky ?? 0),
    cooldown: Number(entry.cooldown ?? 0),
    delay: Number(entry.delay ?? 0),
    scanDepth: entry.scanDepth ?? null,
    caseSensitive: entry.caseSensitive ?? null,
    wholeWords: entry.wholeWords ?? null,
  };
}

export const lorebookTool = {
  name: 'lorebook',
  label: 'Lorebook',
  description: 'Full control over Lorebooks (World Info): list, inspect whole books, search, create books (empty or pre-populated with entries), edit book metadata, delete books, create single or batch entries with all trigger/timing/grouping fields, surgically edit entries, delete entries, toggle active lorebooks for the current chat, and view/update global activation settings.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && !ctx.isSkillCreatorMode,
  actions: {
    list: {
      summary: 'List all lorebooks with entry counts, favorite status, and whether each is active in the current chat.',
      preamble: 'required_short',
      params: {},
      example: { tool: 'lorebook', action: 'list' }
    },
    get_book: {
      summary: 'Inspect a lorebook and list all of its entries (pass include_content=true to include full lore text).',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID or exact name.' },
        include_content: { type: 'boolean', description: 'If true, include full content of each entry (default false, returns snippet).' }
      },
      example: { tool: 'lorebook', action: 'get_book', lorebook_id: 'Aethelgard World Info', include_content: false }
    },
    search: {
      summary: 'Search lorebook entries by keywords, title/memo, or content across all lorebooks or a specific one.',
      preamble: 'required_short',
      params: {
        query: { type: 'string', required: true, description: 'Search terms (location, character, faction, keyword).' },
        lorebook_id: { type: 'string', description: 'Optional lorebook ID or name to restrict search.' },
        limit: { type: 'number', description: 'Max matches (default 10, max 25).' }
      },
      example: { tool: 'lorebook', action: 'search', query: 'Silver Citadel' }
    },
    get_entry: {
      summary: 'Read the full text and all trigger/timing metadata of a specific lorebook entry.',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID or name.' },
        entry_id: { type: 'string', required: true, description: 'Entry ID.' }
      },
      example: { tool: 'lorebook', action: 'get_entry', lorebook_id: 'lb_1', entry_id: '17000001' }
    },
    create_book: {
      summary: 'Create a new lorebook (optionally pre-populated with entries, marked favorite, and/or activated in the current chat).',
      preamble: 'required_short',
      params: {
        name: { type: 'string', required: true, description: 'Lorebook name.' },
        description: { type: 'string', description: 'Optional book description.' },
        favorite: { type: 'boolean', description: 'Pin book to chat quick Lorebooks menu.' },
        activate_in_chat: { type: 'boolean', description: 'If true, immediately activate this lorebook in the current chat session.' },
        entries: {
          type: 'array',
          items: { type: 'object' },
          description: 'Optional initial array of entry objects ({ memo, keys, content, constant, strategy, logic, filter, position, order, triggerPercent, inclusionGroup, groupWeight, sticky, cooldown, delay, depth }).'
        }
      },
      example: { tool: 'lorebook', action: 'create_book', name: 'Aethelgard World Info', description: 'Cities, guilds, and magic rules.', favorite: true, activate_in_chat: true }
    },
    edit_book: {
      summary: 'Update a lorebook\'s metadata (name, description, favorite).',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID or current name.' },
        name: { type: 'string', description: 'New lorebook name.' },
        description: { type: 'string', description: 'New lorebook description.' },
        favorite: { type: 'boolean', description: 'Favorite flag.' }
      },
      example: { tool: 'lorebook', action: 'edit_book', lorebook_id: 'lb_1', name: 'Aethelgard Revised', favorite: true }
    },
    delete_book: {
      summary: 'Delete an entire lorebook and all its entries (requires user approval).',
      preamble: 'required_short',
      permission: 'ask',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID or name.' }
      },
      example: { tool: 'lorebook', action: 'delete_book', lorebook_id: 'lb_1' }
    },
    create_entry: {
      summary: 'Add a new entry to an existing lorebook with full trigger, positioning, and timing options.',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Target lorebook ID or name.' },
        keys: { type: 'array', items: { type: 'string' }, description: 'Primary trigger keywords (required unless constant=true).' },
        content: { type: 'string', required: true, description: 'Lore text injected when triggered.' },
        memo: { type: 'string', description: 'Short entry title/label.' },
        enabled: { type: 'boolean', description: 'Default true.' },
        constant: { type: 'boolean', description: 'True if always injected regardless of keywords.' },
        strategy: { type: 'string', enum: ['selective', 'constant'], description: 'Activation strategy.' },
        logic: { type: 'string', enum: VALID_LOGICS, description: 'Keyword matching logic (default "AND ANY").' },
        filter: { type: 'array', items: { type: 'string' }, description: 'Optional secondary filter keywords.' },
        position: { type: 'string', enum: VALID_POSITIONS, description: 'Injection position (default "Before Char").' },
        order: { type: 'number', description: 'Insertion order (default 100).' },
        triggerPercent: { type: 'number', description: 'Trigger probability 0-100 (default 100).' },
        depth: { type: 'number', description: 'Injection depth (default 4).' },
        inclusionGroup: { type: 'string', description: 'Mutual-exclusion group name.' },
        groupWeight: { type: 'number', description: 'Weight inside inclusionGroup (default 100).' },
        sticky: { type: 'number', description: 'Turns entry stays active after triggering.' },
        cooldown: { type: 'number', description: 'Turns before entry can trigger again.' },
        delay: { type: 'number', description: 'Minimum turns before entry can trigger.' }
      },
      example: { tool: 'lorebook', action: 'create_entry', lorebook_id: 'lb_1', memo: 'Silver Citadel', keys: ['Silver Citadel', 'Citadel'], content: 'Ancient floating fortress...', position: 'Before Char', order: 100 }
    },
    batch_create_entries: {
      summary: 'Add multiple entries to a lorebook in a single call.',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Target lorebook ID or name.' },
        entries: {
          type: 'array',
          items: { type: 'object' },
          required: true,
          description: 'Array of entry objects ({ memo, keys, content, constant, logic, filter, position, order, triggerPercent, inclusionGroup, groupWeight, sticky, cooldown, delay, depth }).'
        }
      },
      example: { tool: 'lorebook', action: 'batch_create_entries', lorebook_id: 'lb_1', entries: [{ memo: 'Magic System', keys: ['mana', 'spell'], content: 'Magic draws from ley lines.' }] }
    },
    edit_entry: {
      summary: 'Edit one field (using field/mode/value/old_text/new_text) or multiple fields at once (using updates object) on a lorebook entry.',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID or name.' },
        entry_id: { type: 'string', required: true, description: 'Entry ID.' },
        field: {
          type: 'string',
          enum: ['content', 'keys', 'filter', 'memo', 'enabled', 'constant', 'strategy', 'logic', 'position', 'order', 'triggerPercent', 'depth', 'inclusionGroup', 'groupWeight', 'sticky', 'cooldown', 'delay', 'scanDepth', 'caseSensitive', 'wholeWords'],
          description: 'Single field to update (omit if using updates object).'
        },
        mode: { type: 'string', enum: ['set', 'append', 'replace'], description: 'Default "set". Use "replace" with old_text/new_text for partial text edits.' },
        value: { type: 'string', description: 'New value when using `field` (string, number, boolean, or comma-separated/array for keys/filter).' },
        old_text: { type: 'string', description: 'Snippet to replace when mode="replace".' },
        new_text: { type: 'string', description: 'Replacement text when mode="replace".' },
        updates: { type: 'object', description: 'Optional map of multiple entry fields to update in one call (e.g. { memo, keys, content, position, order, constant }).' }
      },
      example: { tool: 'lorebook', action: 'edit_entry', lorebook_id: 'lb_1', entry_id: '17000001', field: 'content', mode: 'append', value: 'Ruled by the Council of Seven.' }
    },
    delete_entry: {
      summary: 'Delete an entry from a lorebook (requires user approval).',
      preamble: 'required_short',
      permission: 'ask',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID or name.' },
        entry_id: { type: 'string', required: true, description: 'Entry ID.' }
      },
      example: { tool: 'lorebook', action: 'delete_entry', lorebook_id: 'lb_1', entry_id: '17000001' }
    },
    toggle_active: {
      summary: 'Enable or disable a lorebook for the currently open chat session.',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID or name.' },
        active: { type: 'boolean', required: true, description: 'True to activate in current chat, false to deactivate.' }
      },
      example: { tool: 'lorebook', action: 'toggle_active', lorebook_id: 'Aethelgard World Info', active: true }
    },
    get_settings: {
      summary: 'Read global World Info/Lorebook activation settings (scanDepth, budgetCap, recursiveScan, etc.).',
      preamble: 'required_short',
      params: {},
      example: { tool: 'lorebook', action: 'get_settings' }
    },
    update_settings: {
      summary: 'Update one or more global World Info/Lorebook activation settings.',
      preamble: 'required_short',
      params: {
        updates: {
          type: 'object',
          required: true,
          description: 'Settings patch: { scanDepth, contextPercent, budgetCap, minActivations, maxDepth, maxRecursionSteps, insertionStrategy, includeNames, recursiveScan, caseSensitive, matchWholeWords, useGroupScoring, alertOnOverflow }.'
        }
      },
      example: { tool: 'lorebook', action: 'update_settings', updates: { scanDepth: 30, budgetCap: 1200, recursiveScan: true } }
    }
  },

  formatApproval(call) {
    if (call.action === 'delete_book') {
      const book = resolveLorebook(call.lorebook_id);
      const name = book ? book.name : (call.lorebook_id || '');
      return `удалить весь лорбук <strong style="color:var(--primary)">${escapeHtml(name)}</strong> со всеми записями`;
    }
    return `удалить запись лорбука <strong style="color:var(--primary)">#${escapeHtml(call.entry_id || '')}</strong>`;
  },

  async execute(call) {
    const act = call.action;

    if (act === 'list') {
      const books = lorebookStore.getAll();
      let activeMap = {};
      try {
        activeMap = await lorebookStore.getActiveLorebooksForSession(getActiveSessionId());
      } catch { /* ignore */ }
      return {
        count: books.length,
        lorebooks: books.map(b => ({
          id: b.id,
          name: b.name,
          description: b.description || '',
          entry_count: (b.entries || []).length,
          favorite: !!b.favorite,
          active_in_chat: !!activeMap[b.id]
        }))
      };
    }

    if (act === 'get_book') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found. Call lorebook.list first.` };
      let activeMap = {};
      try {
        activeMap = await lorebookStore.getActiveLorebooksForSession(getActiveSessionId());
      } catch { /* ignore */ }
      const includeContent = !!call.include_content;
      return {
        id: book.id,
        name: book.name,
        description: book.description || '',
        favorite: !!book.favorite,
        active_in_chat: !!activeMap[book.id],
        entry_count: (book.entries || []).length,
        entries: (book.entries || []).map(e => {
          const isConst = e.strategy === 'constant' || !!e.constant;
          const base = {
            entry_id: e.id,
            memo: e.memo || '',
            keys: e.keys || [],
            filter: e.filter || [],
            logic: e.logic || 'AND ANY',
            enabled: e.enabled !== false,
            constant: isConst,
            position: e.position || 'Before Char',
            order: Number(e.order ?? 100),
            triggerPercent: Number(e.triggerPercent ?? 100),
          };
          if (includeContent) {
            base.content = e.content || '';
          } else {
            const raw = String(e.content || '');
            base.snippet = raw.slice(0, 140) + (raw.length > 140 ? '...' : '');
          }
          return base;
        })
      };
    }

    if (act === 'search') {
      const q = String(call.query || '').trim().toLowerCase();
      const limit = Math.min(Math.max(parseInt(call.limit, 10) || 10, 1), 25);
      const terms = q ? q.split(/\s+/).filter(Boolean) : [];
      const books = call.lorebook_id
        ? [resolveLorebook(call.lorebook_id)].filter(Boolean)
        : lorebookStore.getAll();

      if (call.lorebook_id && books.length === 0) {
        return { error: `Lorebook "${call.lorebook_id}" not found. Call lorebook.list first.` };
      }

      const matches = [];
      for (const b of books) {
        for (const e of (b.entries || [])) {
          const keysStr = (e.keys || []).join(', ');
          const hay = `${e.memo || ''} ${keysStr} ${e.content || ''}`.toLowerCase();
          if (terms.length === 0 || terms.some(t => hay.includes(t))) {
            const score = terms.reduce((acc, t) => {
              let s = 0;
              if ((e.memo || '').toLowerCase().includes(t)) s += 10;
              if (keysStr.toLowerCase().includes(t)) s += 8;
              if ((e.content || '').toLowerCase().includes(t)) s += 4;
              return acc + s;
            }, 1);
            matches.push({
              score,
              lorebook_id: b.id,
              lorebook_name: b.name,
              entry_id: e.id,
              memo: e.memo || '',
              keys: e.keys || [],
              enabled: e.enabled !== false,
              constant: e.strategy === 'constant' || !!e.constant,
              snippet: String(e.content || '').slice(0, 160) + (String(e.content || '').length > 160 ? '...' : '')
            });
          }
        }
      }

      matches.sort((a, b) => b.score - a.score);
      const slice = matches.slice(0, limit).map(({ score, ...rest }) => rest);
      return {
        query: call.query || null,
        matched_count: matches.length,
        entries: slice
      };
    }

    if (act === 'get_entry') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found. Call lorebook.list first.` };
      const entry = (book.entries || []).find(e => String(e.id) === String(call.entry_id));
      if (!entry) return { error: `Entry "${call.entry_id}" not found in lorebook "${book.name}".` };
      return serializeEntryFull(book, entry);
    }

    if (act === 'create_book') {
      if (!call.name || !String(call.name).trim()) return { error: 'Missing lorebook "name".' };
      const initialEntries = Array.isArray(call.entries)
        ? call.entries.map((raw, i) => buildEntryFromPayload(raw, i))
        : [];
      const saved = await lorebookStore.save({
        name: String(call.name).trim(),
        description: String(call.description || ''),
        favorite: !!call.favorite,
        entries: initialEntries
      });
      if (call.activate_in_chat) {
        try {
          await lorebookStore.setActiveLorebookForSession(getActiveSessionId(), saved.id, true);
        } catch { /* ignore */ }
      }
      notifyLorebookUIChanged();
      return {
        success: true,
        id: saved.id,
        name: saved.name,
        description: saved.description,
        favorite: saved.favorite,
        active_in_chat: !!call.activate_in_chat,
        entry_count: initialEntries.length,
        entry_ids: initialEntries.map(e => ({ id: e.id, memo: e.memo }))
      };
    }

    if (act === 'edit_book') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found. Call lorebook.list first.` };
      const updated = {
        ...book,
        name: call.name !== undefined && String(call.name).trim() ? String(call.name).trim() : book.name,
        description: call.description !== undefined ? String(call.description) : (book.description || ''),
        favorite: call.favorite !== undefined ? Boolean(call.favorite) : !!book.favorite,
      };
      await lorebookStore.save(updated);
      notifyLorebookUIChanged();
      return {
        success: true,
        id: updated.id,
        name: updated.name,
        description: updated.description,
        favorite: updated.favorite
      };
    }

    if (act === 'delete_book') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found.` };
      await lorebookStore.delete(book.id);
      notifyLorebookUIChanged();
      return { success: true, deleted_id: book.id, deleted_name: book.name };
    }

    if (act === 'create_entry') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found. Call lorebook.list first.` };
      const entry = buildEntryFromPayload(call, 0);
      const updatedBook = { ...book, entries: [...(book.entries || []), entry] };
      await lorebookStore.save(updatedBook);
      notifyLorebookUIChanged();
      return {
        success: true,
        lorebook_id: book.id,
        lorebook_name: book.name,
        entry_id: entry.id,
        memo: entry.memo,
        keys: entry.keys,
        constant: entry.constant,
        position: entry.position
      };
    }

    if (act === 'batch_create_entries') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found. Call lorebook.list first.` };
      if (!Array.isArray(call.entries) || call.entries.length === 0) {
        return { error: 'Missing non-empty "entries" array.' };
      }
      const created = call.entries.map((raw, i) => buildEntryFromPayload(raw, i));
      const updatedBook = { ...book, entries: [...(book.entries || []), ...created] };
      await lorebookStore.save(updatedBook);
      notifyLorebookUIChanged();
      return {
        success: true,
        lorebook_id: book.id,
        lorebook_name: book.name,
        added_count: created.length,
        entries: created.map(e => ({ entry_id: e.id, memo: e.memo, keys: e.keys }))
      };
    }

    if (act === 'edit_entry') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found.` };
      const idx = (book.entries || []).findIndex(e => String(e.id) === String(call.entry_id));
      if (idx === -1) return { error: `Entry "${call.entry_id}" not found in "${book.name}".` };

      const mode = (call.mode || (call.old_text ? 'replace' : 'set')).toLowerCase();
      let patch = {};
      if (call.updates && typeof call.updates === 'object' && !Array.isArray(call.updates)) {
        patch = { ...call.updates };
      } else if (call.field) {
        patch[call.field] = call.value !== undefined ? call.value : call.new_text;
      } else {
        // Also allow direct shorthand fields on call
        const reserved = new Set(['tool', 'action', 'lorebook_id', 'entry_id', 'mode', 'old_text', 'new_text', 'genai_action']);
        for (const [k, v] of Object.entries(call)) {
          if (!reserved.has(k) && v !== undefined) patch[k] = v;
        }
      }

      if (Object.keys(patch).length === 0) {
        return { error: 'Provide either "field" + "value" or an "updates" object.' };
      }

      const applied = applyEntryPatch(book.entries[idx], patch, mode, call.old_text, call.new_text);
      if (applied.error) return { error: applied.error };

      const nextEntries = [...book.entries];
      nextEntries[idx] = applied.entry;
      await lorebookStore.save({ ...book, entries: nextEntries });
      notifyLorebookUIChanged();

      const previewField = applied.changedFields[0] || 'content';
      return {
        success: true,
        lorebook_id: book.id,
        lorebook_name: book.name,
        entry_id: applied.entry.id,
        memo: applied.entry.memo,
        changed_fields: applied.changedFields,
        field: previewField,
        mode,
        preview: String(applied.entry[previewField] ?? '').slice(0, 140)
      };
    }

    if (act === 'delete_entry') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found.` };
      const target = (book.entries || []).find(e => String(e.id) === String(call.entry_id));
      if (!target) return { error: `Entry "${call.entry_id}" not found.` };
      const nextEntries = book.entries.filter(e => String(e.id) !== String(call.entry_id));
      await lorebookStore.save({ ...book, entries: nextEntries });
      notifyLorebookUIChanged();
      return { success: true, lorebook_id: book.id, deleted_entry: target.memo || target.id };
    }

    if (act === 'toggle_active') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found.` };
      const active = Boolean(call.active);
      await lorebookStore.setActiveLorebookForSession(getActiveSessionId(), book.id, active);
      notifyLorebookUIChanged();
      return {
        success: true,
        lorebook_id: book.id,
        lorebook_name: book.name,
        active_in_chat: active
      };
    }

    if (act === 'get_settings') {
      return { settings: { ...lorebookStore.getSettings() } };
    }

    if (act === 'update_settings') {
      const rawUpdates = (call.updates && typeof call.updates === 'object') ? call.updates : {};
      const numKeys = ['scanDepth', 'contextPercent', 'budgetCap', 'minActivations', 'maxDepth', 'maxRecursionSteps'];
      const boolKeys = ['includeNames', 'recursiveScan', 'caseSensitive', 'matchWholeWords', 'useGroupScoring', 'alertOnOverflow'];
      const patch = {};

      for (const k of numKeys) {
        if (rawUpdates[k] !== undefined && !Number.isNaN(Number(rawUpdates[k]))) {
          patch[k] = Math.max(0, Number(rawUpdates[k]));
        }
      }
      for (const k of boolKeys) {
        if (rawUpdates[k] !== undefined) patch[k] = Boolean(rawUpdates[k]);
      }
      if (rawUpdates.insertionStrategy && VALID_STRATEGIES_GLOBAL.includes(rawUpdates.insertionStrategy)) {
        patch.insertionStrategy = rawUpdates.insertionStrategy;
      }

      if (Object.keys(patch).length === 0) {
        return { error: 'No valid settings provided in "updates".' };
      }

      await lorebookStore.saveSettings(patch);
      notifyLorebookUIChanged();
      return { success: true, updated: patch, settings: { ...lorebookStore.getSettings() } };
    }

    return {
      error: `Unknown action "${act}" for tool "lorebook". Valid actions: list, get_book, search, get_entry, create_book, edit_book, delete_book, create_entry, batch_create_entries, edit_entry, delete_entry, toggle_active, get_settings, update_settings.`
    };
  },

  formatWorking(call) {
    if (call.action === 'search') return `Lorebook · Searching "${call.query || ''}"...`;
    if (call.action === 'list') return 'Lorebook · Listing books...';
    if (call.action === 'get_book') return `Lorebook · Reading "${call.lorebook_id || 'book'}"...`;
    if (call.action === 'create_book') return `Lorebook · Creating "${call.name || 'book'}"...`;
    if (call.action === 'edit_book') return 'Lorebook · Updating book metadata...';
    if (call.action === 'delete_book') return 'Lorebook · Deleting book...';
    if (call.action === 'edit_entry') return `Lorebook · Editing ${call.field || 'entry'}...`;
    if (call.action === 'create_entry') return 'Lorebook · Adding entry...';
    if (call.action === 'batch_create_entries') return `Lorebook · Adding ${Array.isArray(call.entries) ? call.entries.length : ''} entries...`;
    if (call.action === 'toggle_active') return `Lorebook · ${call.active ? 'Activating' : 'Deactivating'} in chat...`;
    if (call.action === 'get_settings' || call.action === 'update_settings') return 'Lorebook · Global settings...';
    return `Lorebook · ${call.action || 'Working'}...`;
  },

  formatBadge(call, result) {
    if (call.action === 'list') return buildDoneBadgeHtml(`Lorebook · Found ${result?.count || 0} lorebooks`);
    if (call.action === 'get_book') return buildDoneBadgeHtml(`Lorebook · Loaded "${result?.name || call.lorebook_id}" (${result?.entry_count || 0} entries)`);
    if (call.action === 'search') return buildDoneBadgeHtml(`Lorebook · Search "${call.query || ''}" (${result?.matched_count || 0} found)`);
    if (call.action === 'get_entry') return buildDoneBadgeHtml(`Lorebook · Loaded "${result?.memo || call.entry_id}"`);
    if (call.action === 'create_book') {
      const cnt = result?.entry_count ? ` (${result.entry_count} entries)` : '';
      return buildDoneBadgeHtml(`Lorebook · Created "${result?.name || call.name}"${cnt}`);
    }
    if (call.action === 'edit_book') return buildDoneBadgeHtml(`Lorebook · Updated "${result?.name || call.lorebook_id}"`);
    if (call.action === 'delete_book') return buildDoneBadgeHtml(`Lorebook · Deleted book "${result?.deleted_name || call.lorebook_id}"`);
    if (call.action === 'create_entry') return buildDoneBadgeHtml(`Lorebook · Added entry "${result?.memo || ''}"`);
    if (call.action === 'batch_create_entries') return buildDoneBadgeHtml(`Lorebook · Added ${result?.added_count || 0} entries to "${result?.lorebook_name || ''}"`);
    if (call.action === 'edit_entry') {
      const fieldsLabel = Array.isArray(result?.changed_fields) ? result.changed_fields.join(', ') : (result?.field || '');
      const details = result?.preview
        ? buildDetailsHtml('Show updated field', `<strong>${escapeHtml(fieldsLabel)}</strong>: ${escapeHtml(result.preview)}`)
        : '';
      return `<div style="display:flex;flex-direction:column;align-items:flex-start;width:100%;">${buildDoneBadgeHtml(`Lorebook · Edited "${result?.memo || call.entry_id}" (${fieldsLabel})`, details)}</div>`;
    }
    if (call.action === 'delete_entry') return buildDoneBadgeHtml(`Lorebook · Deleted "${result?.deleted_entry || call.entry_id}"`);
    if (call.action === 'toggle_active') return buildDoneBadgeHtml(`Lorebook · ${result?.active_in_chat ? 'Activated' : 'Deactivated'} "${result?.lorebook_name || call.lorebook_id}"`);
    if (call.action === 'get_settings') return buildDoneBadgeHtml('Lorebook · Read global settings');
    if (call.action === 'update_settings') return buildDoneBadgeHtml(`Lorebook · Updated settings (${Object.keys(result?.updated || {}).join(', ')})`);
    return buildDoneBadgeHtml(`Lorebook · ${call.action}`);
  }
};
