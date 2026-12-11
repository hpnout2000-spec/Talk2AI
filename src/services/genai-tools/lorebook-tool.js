/* ════════════════════════════════════════════════════════════════════
   GenAI Domain Tool: `lorebook`
   List lorebooks, search World Info entries, read, create, and
   surgically edit entries.
   ════════════════════════════════════════════════════════════════════ */

import { lorebookStore } from '../lorebook-store.js';
import { escapeHtml } from '../../utils/helpers.js';
import { buildDoneBadgeHtml, buildDetailsHtml } from './registry.js';

function resolveLorebook(idOrName) {
  const all = lorebookStore.getAll();
  if (!idOrName) return null;
  const byId = all.find(l => l.id === idOrName);
  if (byId) return byId;
  const lower = String(idOrName).trim().toLowerCase();
  return all.find(l => (l.name || '').toLowerCase() === lower) || null;
}

export const lorebookTool = {
  name: 'lorebook',
  label: 'Lorebook',
  description: 'List, search, inspect, create, and edit Lorebooks (World Info entries, keywords, lore text). Use when the user asks about world lore, locations, factions, or wants to add/edit lorebook entries.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && !ctx.isSkillCreatorMode,
  actions: {
    list: {
      summary: 'List all available lorebooks with their entry counts.',
      preamble: 'required_short',
      params: {},
      example: { tool: 'lorebook', action: 'list' }
    },
    search: {
      summary: 'Search lorebook entries by keywords, title/memo, or content across all lorebooks or a specific one.',
      preamble: 'required_short',
      params: {
        query: { type: 'string', required: true, description: 'Search terms (location, character, faction, keyword).' },
        lorebook_id: { type: 'string', description: 'Optional lorebook ID or name to restrict search.' },
        limit: { type: 'number', description: 'Max matches (default 10).' }
      },
      example: { tool: 'lorebook', action: 'search', query: 'Silver Citadel' }
    },
    get_entry: {
      summary: 'Read the full text and metadata of a specific lorebook entry.',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID.' },
        entry_id: { type: 'string', required: true, description: 'Entry ID.' }
      },
      example: { tool: 'lorebook', action: 'get_entry', lorebook_id: 'lb_1', entry_id: '17000001' }
    },
    create_book: {
      summary: 'Create a new empty lorebook.',
      preamble: 'required_short',
      params: {
        name: { type: 'string', required: true, description: 'Lorebook name.' },
        description: { type: 'string', description: 'Optional description.' }
      },
      example: { tool: 'lorebook', action: 'create_book', name: 'Aethelgard World Info', description: 'Cities, guilds, and magic rules.' }
    },
    create_entry: {
      summary: 'Add a new entry to an existing lorebook.',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Target lorebook ID.' },
        keys: { type: 'array', items: { type: 'string' }, required: true, description: 'Trigger keywords (e.g. ["Silver Citadel", "citadel"]).' },
        content: { type: 'string', required: true, description: 'Lore text injected when triggered.' },
        memo: { type: 'string', description: 'Short entry title/label.' },
        constant: { type: 'boolean', description: 'True if always active regardless of keywords.' }
      },
      example: { tool: 'lorebook', action: 'create_entry', lorebook_id: 'lb_1', memo: 'Silver Citadel', keys: ['Silver Citadel', 'Citadel'], content: 'Ancient floating fortress...' }
    },
    edit_entry: {
      summary: 'Surgically edit a lorebook entry field (`content`, `keys`, `memo`, `enabled`, `constant`).',
      preamble: 'required_short',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID.' },
        entry_id: { type: 'string', required: true, description: 'Entry ID.' },
        field: { type: 'string', enum: ['content', 'keys', 'memo', 'enabled', 'constant'], required: true, description: 'Field to update.' },
        mode: { type: 'string', enum: ['set', 'append', 'replace'], description: 'Default "set". Use "replace" with old_text/new_text for partial text edits.' },
        value: { type: 'string', description: 'New value (or array for keys, boolean for enabled/constant).' },
        old_text: { type: 'string', description: 'Snippet to replace when mode="replace".' },
        new_text: { type: 'string', description: 'Replacement text when mode="replace".' }
      },
      example: { tool: 'lorebook', action: 'edit_entry', lorebook_id: 'lb_1', entry_id: '17000001', field: 'content', mode: 'append', value: 'Ruled by the Council of Seven.' }
    },
    delete_entry: {
      summary: 'Delete an entry from a lorebook (requires user approval).',
      preamble: 'required_short',
      permission: 'ask',
      params: {
        lorebook_id: { type: 'string', required: true, description: 'Lorebook ID.' },
        entry_id: { type: 'string', required: true, description: 'Entry ID.' }
      },
      example: { tool: 'lorebook', action: 'delete_entry', lorebook_id: 'lb_1', entry_id: '17000001' }
    }
  },

  formatApproval(call) {
    return `удалить запись лорбука <strong style="color:var(--primary)">#${escapeHtml(call.entry_id || '')}</strong>`;
  },

  async execute(call) {
    const act = call.action;

    if (act === 'list') {
      const books = lorebookStore.getAll();
      return {
        count: books.length,
        lorebooks: books.map(b => ({
          id: b.id,
          name: b.name,
          description: b.description || '',
          entry_count: (b.entries || []).length,
          favorite: !!b.favorite
        }))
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
        return { error: `Lorebook "${call.lorebook_id}" not found. Call {"tool":"lorebook","action":"list"} first.` };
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
              constant: !!e.constant,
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
      return {
        lorebook_id: book.id,
        lorebook_name: book.name,
        entry_id: entry.id,
        memo: entry.memo || '',
        keys: entry.keys || [],
        content: entry.content || '',
        enabled: entry.enabled !== false,
        constant: !!entry.constant,
        position: entry.position
      };
    }

    if (act === 'create_book') {
      if (!call.name || !String(call.name).trim()) return { error: 'Missing lorebook "name".' };
      const saved = await lorebookStore.save({
        name: String(call.name).trim(),
        description: call.description || '',
        entries: []
      });
      return { success: true, id: saved.id, name: saved.name };
    }

    if (act === 'create_entry') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found. Call lorebook.list first.` };
      const keys = Array.isArray(call.keys)
        ? call.keys.map(k => String(k).trim()).filter(Boolean)
        : String(call.keys || '').split(',').map(k => k.trim()).filter(Boolean);
      const entry = {
        ...lorebookStore.createEntry(),
        id: `${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        memo: call.memo || keys[0] || 'New Entry',
        keys,
        content: String(call.content || ''),
        constant: !!call.constant,
        strategy: call.constant ? 'constant' : 'selective',
        enabled: call.enabled !== false
      };
      const updatedBook = { ...book, entries: [...(book.entries || []), entry] };
      await lorebookStore.save(updatedBook);
      return { success: true, lorebook_id: book.id, lorebook_name: book.name, entry_id: entry.id, memo: entry.memo };
    }

    if (act === 'edit_entry') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found.` };
      const idx = (book.entries || []).findIndex(e => String(e.id) === String(call.entry_id));
      if (idx === -1) return { error: `Entry "${call.entry_id}" not found in "${book.name}".` };

      const entry = { ...book.entries[idx] };
      const field = call.field;
      const mode = (call.mode || (call.old_text ? 'replace' : 'set')).toLowerCase();

      if (field === 'enabled' || field === 'constant') {
        entry[field] = Boolean(call.value);
        if (field === 'constant') entry.strategy = entry.constant ? 'constant' : 'selective';
      } else if (field === 'keys') {
        const incoming = Array.isArray(call.value)
          ? call.value.map(k => String(k).trim()).filter(Boolean)
          : String(call.value || '').split(',').map(k => k.trim()).filter(Boolean);
        entry.keys = mode === 'append' ? [...new Set([...(entry.keys || []), ...incoming])] : incoming;
      } else if (field === 'content' || field === 'memo') {
        const cur = String(entry[field] || '');
        if (mode === 'replace') {
          if (!call.old_text || !cur.includes(call.old_text)) {
            return { error: `old_text not found in entry "${entry.memo || entry.id}". Read the entry first with lorebook.get_entry.` };
          }
          entry[field] = cur.replace(call.old_text, String(call.new_text ?? call.value ?? ''));
        } else if (mode === 'append') {
          const add = String(call.value ?? call.new_text ?? '').trim();
          entry[field] = cur ? `${cur}\n${add}` : add;
        } else {
          entry[field] = String(call.value ?? call.new_text ?? '');
        }
      } else {
        return { error: `Invalid field "${field}". Allowed: content, keys, memo, enabled, constant.` };
      }

      const nextEntries = [...book.entries];
      nextEntries[idx] = entry;
      await lorebookStore.save({ ...book, entries: nextEntries });
      return {
        success: true,
        lorebook_id: book.id,
        lorebook_name: book.name,
        entry_id: entry.id,
        memo: entry.memo,
        field,
        mode,
        preview: String(entry[field]).slice(0, 140)
      };
    }

    if (act === 'delete_entry') {
      const book = resolveLorebook(call.lorebook_id);
      if (!book) return { error: `Lorebook "${call.lorebook_id}" not found.` };
      const target = (book.entries || []).find(e => String(e.id) === String(call.entry_id));
      if (!target) return { error: `Entry "${call.entry_id}" not found.` };
      const nextEntries = book.entries.filter(e => String(e.id) !== String(call.entry_id));
      await lorebookStore.save({ ...book, entries: nextEntries });
      return { success: true, lorebook_id: book.id, deleted_entry: target.memo || target.id };
    }

    return { error: `Unknown action "${act}" for tool "lorebook". Valid actions: list, search, get_entry, create_book, create_entry, edit_entry, delete_entry.` };
  },

  formatWorking(call) {
    if (call.action === 'search') return `Lorebook · Searching "${call.query || ''}"...`;
    if (call.action === 'list') return 'Lorebook · Listing books...';
    if (call.action === 'edit_entry') return `Lorebook · Editing ${call.field || 'entry'}...`;
    if (call.action === 'create_entry') return 'Lorebook · Adding entry...';
    return `Lorebook · ${call.action || 'Working'}...`;
  },

  formatBadge(call, result) {
    if (call.action === 'list') return buildDoneBadgeHtml(`Lorebook · Found ${result?.count || 0} lorebooks`);
    if (call.action === 'search') return buildDoneBadgeHtml(`Lorebook · Search "${call.query || ''}" (${result?.matched_count || 0} found)`);
    if (call.action === 'get_entry') return buildDoneBadgeHtml(`Lorebook · Loaded "${result?.memo || call.entry_id}"`);
    if (call.action === 'create_book') return buildDoneBadgeHtml(`Lorebook · Created "${result?.name || call.name}"`);
    if (call.action === 'create_entry') return buildDoneBadgeHtml(`Lorebook · Added entry "${result?.memo || ''}"`);
    if (call.action === 'edit_entry') {
      const details = result?.preview
        ? buildDetailsHtml('Show updated field', `<strong>${escapeHtml(result.field)}</strong>: ${escapeHtml(result.preview)}`)
        : '';
      return `<div style="display:flex;flex-direction:column;align-items:flex-start;width:100%;">${buildDoneBadgeHtml(`Lorebook · Edited "${result?.memo || call.entry_id}" (${result?.field || ''})`, details)}</div>`;
    }
    if (call.action === 'delete_entry') return buildDoneBadgeHtml(`Lorebook · Deleted "${result?.deleted_entry || call.entry_id}"`);
    return buildDoneBadgeHtml(`Lorebook · ${call.action}`);
  }
};
