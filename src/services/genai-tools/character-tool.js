/* ════════════════════════════════════════════════════════════════════
   GenAI Domain Tool: `character`
   Search, inspect, create, surgically edit, and delete character cards.
   ════════════════════════════════════════════════════════════════════ */

import { characterStore } from '../character-store.js';
import { chatStore } from '../chat-store.js';
import { appState } from '../../state.js';
import { escapeHtml } from '../../utils/helpers.js';
import { buildDoneBadgeHtml, buildDetailsHtml } from './registry.js';

export const EDITABLE_CHARACTER_FIELDS = [
  'name',
  'description',
  'personality',
  'scenario',
  'system_prompt',
  'post_history_instructions',
  'first_message',
  'alternate_greetings',
  'message_examples',
  'creator_notes',
  'image_tags',
];

const FIELD_ALIASES = {
  desc: 'description',
  bio: 'description',
  persona: 'personality',
  greeting: 'first_message',
  first_mes: 'first_message',
  alt_greetings: 'alternate_greetings',
  greetings: 'alternate_greetings',
  system: 'system_prompt',
  sys_prompt: 'system_prompt',
  post_history: 'post_history_instructions',
  examples: 'message_examples',
  mes_example: 'message_examples',
  notes: 'creator_notes',
  tags: 'image_tags',
};

function resolveFieldName(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (EDITABLE_CHARACTER_FIELDS.includes(key)) return key;
  return FIELD_ALIASES[key] || null;
}

function resolveCharacter(args) {
  const id = args.id || args.character_id;
  if (id) {
    const byId = characterStore.getById(id);
    if (byId) return { char: byId };
    // Fallback: model might have passed a character name in `id`
    const all = characterStore.getAll();
    const exactByName = all.find(c => (c.name || '').toLowerCase() === String(id).trim().toLowerCase());
    if (exactByName) return { char: exactByName };
    return {
      error: `Character "${id}" not found. Call {"tool":"character","action":"search","query":"..."} first to find the exact character ID.`
    };
  }
  if (args.name) {
    const q = String(args.name).trim().toLowerCase();
    const all = characterStore.getAll();
    const exact = all.find(c => (c.name || '').toLowerCase() === q);
    if (exact) return { char: exact };
    const partial = all.filter(c => (c.name || '').toLowerCase().includes(q));
    if (partial.length === 1) return { char: partial[0] };
    if (partial.length > 1) {
      return {
        error: `Multiple characters match "${args.name}": ${partial.slice(0, 6).map(c => `"${c.name}" (${c.id})`).join(', ')}. Specify the exact "id".`
      };
    }
    return {
      error: `No character named "${args.name}" found. Call {"tool":"character","action":"search","query":"${args.name}"} to search across names and descriptions.`
    };
  }
  if (appState.currentCharacter) {
    const fresh = characterStore.getById(appState.currentCharacter.id) || appState.currentCharacter;
    return { char: fresh };
  }
  return {
    error: 'No character specified and no active character is open. Pass "id" or call {"tool":"character","action":"search","query":"..."} first.'
  };
}

function makeSnippet(text, terms, maxLen = 140) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (!terms || terms.length === 0) {
    return clean.length > maxLen ? clean.slice(0, maxLen) + '...' : clean;
  }
  const lower = clean.toLowerCase();
  let bestPos = -1;
  for (const t of terms) {
    const idx = lower.indexOf(t);
    if (idx !== -1 && (bestPos === -1 || idx < bestPos)) {
      bestPos = idx;
    }
  }
  if (bestPos === -1) {
    return clean.length > maxLen ? clean.slice(0, maxLen) + '...' : clean;
  }
  const start = Math.max(0, bestPos - 45);
  const end = Math.min(clean.length, start + maxLen);
  const prefix = start > 0 ? '...' : '';
  const suffix = end < clean.length ? '...' : '';
  return prefix + clean.slice(start, end) + suffix;
}

function applySingleEdit(char, edit) {
  const field = resolveFieldName(edit.field);
  if (!field) {
    return {
      error: `Invalid field "${edit.field}". Allowed fields: ${EDITABLE_CHARACTER_FIELDS.join(', ')}.`
    };
  }

  const mode = (edit.mode || (edit.old_text !== undefined ? 'replace' : 'set')).toLowerCase();

  // Special handling for array field `alternate_greetings`
  if (field === 'alternate_greetings') {
    const currentArr = Array.isArray(char.alternate_greetings) ? [...char.alternate_greetings] : [];
    const beforePreview = `${currentArr.length} greeting(s)`;

    if (mode === 'append') {
      const toAdd = Array.isArray(edit.value) ? edit.value : [edit.value ?? edit.new_text ?? ''];
      const cleaned = toAdd.map(v => String(v || '').trim()).filter(Boolean);
      if (cleaned.length === 0) return { error: 'Provide a non-empty "value" to append to alternate_greetings.' };
      const nextArr = [...currentArr, ...cleaned];
      return {
        field,
        mode,
        nextValue: nextArr,
        change: { field, mode, before_preview: beforePreview, after_preview: `${nextArr.length} greeting(s) (+${cleaned.length})` }
      };
    }

    if (mode === 'replace') {
      const oldText = String(edit.old_text || '');
      const newText = String(edit.new_text ?? edit.value ?? '');
      if (!oldText) return { error: 'Mode "replace" requires "old_text" and "new_text".' };
      const idx = currentArr.findIndex(g => String(g).includes(oldText));
      if (idx === -1) {
        return { error: `Text "${oldText.slice(0, 60)}" not found in alternate_greetings. Call character.get with fields:["alternate_greetings"] first.` };
      }
      const nextArr = [...currentArr];
      nextArr[idx] = String(nextArr[idx]).replace(oldText, newText);
      return {
        field,
        mode,
        nextValue: nextArr,
        change: { field, mode, before_preview: oldText.slice(0, 100), after_preview: newText.slice(0, 100) }
      };
    }

    // mode === 'set'
    const nextArr = Array.isArray(edit.value)
      ? edit.value.map(v => String(v))
      : (edit.value ? [String(edit.value)] : []);
    return {
      field,
      mode: 'set',
      nextValue: nextArr,
      change: { field, mode: 'set', before_preview: beforePreview, after_preview: `${nextArr.length} greeting(s)` }
    };
  }

  // Standard string fields
  const currentVal = String(char[field] || '');

  if (mode === 'replace') {
    const oldText = edit.old_text;
    const newText = edit.new_text !== undefined ? String(edit.new_text) : (edit.value !== undefined ? String(edit.value) : '');
    if (typeof oldText !== 'string' || oldText.length === 0) {
      return { error: `Mode "replace" for field "${field}" requires a non-empty "old_text" string and "new_text".` };
    }
    if (currentVal.includes(oldText)) {
      const nextVal = currentVal.replace(oldText, newText);
      return {
        field,
        mode,
        nextValue: nextVal,
        change: {
          field,
          mode,
          before_preview: oldText.slice(0, 140),
          after_preview: newText.slice(0, 140),
        }
      };
    }
    // Case-insensitive fallback match if exact casing differed slightly
    const lowerCur = currentVal.toLowerCase();
    const lowerOld = oldText.toLowerCase();
    const ciIdx = lowerCur.indexOf(lowerOld);
    if (ciIdx !== -1) {
      const matchedSlice = currentVal.slice(ciIdx, ciIdx + oldText.length);
      const nextVal = currentVal.slice(0, ciIdx) + newText + currentVal.slice(ciIdx + oldText.length);
      return {
        field,
        mode,
        nextValue: nextVal,
        change: {
          field,
          mode,
          before_preview: matchedSlice.slice(0, 140),
          after_preview: newText.slice(0, 140),
        }
      };
    }
    return {
      error: `Could not find "${oldText.slice(0, 80)}" in character's "${field}". Call {"tool":"character","action":"get","id":"${char.id}","fields":["${field}"]} to read the exact current text first.`
    };
  }

  if (mode === 'append') {
    const addText = String(edit.value ?? edit.new_text ?? '').trim();
    if (!addText) return { error: `Mode "append" for field "${field}" requires a non-empty "value".` };
    const sep = edit.separator !== undefined ? String(edit.separator) : (currentVal.trim() ? '\n\n' : '');
    const nextVal = currentVal ? `${currentVal}${sep}${addText}` : addText;
    return {
      field,
      mode,
      nextValue: nextVal,
      change: {
        field,
        mode,
        before_preview: currentVal.slice(-80) || '(empty)',
        after_preview: `+ ${addText.slice(0, 140)}`,
      }
    };
  }

  // Default mode: 'set'
  const nextVal = edit.value !== undefined ? String(edit.value) : (edit.new_text !== undefined ? String(edit.new_text) : '');
  return {
    field,
    mode: 'set',
    nextValue: nextVal,
    change: {
      field,
      mode: 'set',
      before_preview: currentVal.slice(0, 140) || '(empty)',
      after_preview: nextVal.slice(0, 140) || '(empty)',
    }
  };
}

function notifyCharacterUpdated(updatedChar) {
  if (appState.currentCharacter && appState.currentCharacter.id === updatedChar.id) {
    appState.currentCharacter = updatedChar;
    const nameEl = document.getElementById('chat-char-name');
    if (nameEl) nameEl.textContent = updatedChar.name;
  }
  window.dispatchEvent(new CustomEvent('character-list-updated', { detail: { id: updatedChar.id } }));
}

export const characterTool = {
  name: 'character',
  label: 'Character',
  description: 'Search, inspect, create, surgically edit, or delete character cards. Always use `search` to find a character not listed in Recent Characters before calling `get`, `edit`, or `chat.switch`.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && !ctx.isSkillCreatorMode,
  actions: {
    search: {
      summary: 'Search characters by keywords across name, description, personality, scenario, or tags. Leave `query` empty to list most recent characters.',
      preamble: 'required_short',
      params: {
        query: { type: 'string', description: 'Keywords to search (name, traits, appearance, role, tags). Omit or "" to list recent characters.' },
        search_in: { type: 'string', enum: ['all', 'name', 'description', 'tags'], description: 'Default "all".' },
        sort: { type: 'string', enum: ['relevance', 'recent', 'name'], description: 'Default "relevance" when query is set, else "recent".' },
        limit: { type: 'number', description: 'Max results to return (default 10, max 30).' }
      },
      example: { tool: 'character', action: 'search', query: 'elf mage tavern' }
    },
    get: {
      summary: 'Read a character card (full or specific fields). Defaults to the currently active character if `id` is omitted.',
      preamble: 'required_short',
      params: {
        id: { type: 'string', description: 'Character ID (optional; defaults to active character).' },
        fields: { type: 'array', items: { type: 'string' }, description: 'Optional subset of fields to read (e.g. ["description","personality","first_message"]) to save tokens.' }
      },
      example: { tool: 'character', action: 'get', id: 'char_abc', fields: ['description', 'personality'] }
    },
    edit: {
      summary: 'Surgically edit one or more fields of an existing character card WITHOUT wiping untouched fields or avatar. Prefer `mode:"replace"` for small edits in long fields, `mode:"append"` to add details, or `mode:"set"` to replace a whole field.',
      preamble: 'required_short',
      fasterAction: true,
      params: {
        id: { type: 'string', description: 'Character ID (optional; defaults to active character).' },
        field: { type: 'string', enum: EDITABLE_CHARACTER_FIELDS, description: 'Target field name (e.g. "description", "personality", "scenario", "first_message").' },
        mode: { type: 'string', enum: ['set', 'append', 'replace'], description: '"set" replaces field, "append" adds to end, "replace" swaps old_text->new_text.' },
        value: { type: 'string', description: 'New content for mode "set" or "append".' },
        old_text: { type: 'string', description: 'Exact snippet to replace when mode="replace".' },
        new_text: { type: 'string', description: 'Replacement snippet when mode="replace".' },
        edits: { type: 'array', items: { type: 'object' }, description: 'Optional array of {field, mode, value, old_text, new_text} to edit multiple fields in one call.' }
      },
      example: { tool: 'character', action: 'edit', id: 'char_abc', field: 'description', mode: 'replace', old_text: 'short dark hair', new_text: 'long silver hair' }
    },
    create: {
      summary: 'Create a brand new character card. It is recommended to fill in only Name, Description, and First message, and leave the remaining fields untouched unless the user explicitly asks.',
      preamble: 'required_short',
      fasterAction: true,
      params: {
        name: { type: 'string', required: true, description: 'Character name.' },
        description: { type: 'string', description: 'Appearance, background, lore.' },
        personality: { type: 'string', description: 'Traits, speech style, habits.' },
        scenario: { type: 'string', description: 'Initial setting / situation.' },
        first_message: { type: 'string', description: 'Opening RP greeting.' },
        system_prompt: { type: 'string', description: 'Optional character system prompt.' },
        image_tags: { type: 'string', description: 'Optional ComfyUI image tags.' }
      },
      example: { tool: 'character', action: 'create', name: 'Aelira', description: 'Elven archmage...', first_message: 'You are late.' }
    },
    delete: {
      summary: 'Permanently delete a character card (requires user approval).',
      preamble: 'required_short',
      permission: 'ask',
      params: {
        id: { type: 'string', required: true, description: 'Character ID to delete.' }
      },
      example: { tool: 'character', action: 'delete', id: 'char_abc' }
    }
  },

  formatApproval(call) {
    if (call.action === 'delete') {
      const char = characterStore.getById(call.id);
      const label = char ? `"${escapeHtml(char.name)}"` : `"${escapeHtml(call.id || 'unknown')}"`;
      return `удалить карточку персонажа <strong style="color:var(--primary)">${label}</strong>`;
    }
    return `изменить персонажа <strong style="color:var(--primary)">${escapeHtml(call.action)}</strong>`;
  },

  async execute(call) {
    const act = call.action;

    // ── SEARCH ──────────────────────────────────────────────────────
    if (act === 'search') {
      const all = characterStore.getAll();
      const rawQuery = String(call.query || '').trim();
      const searchIn = (call.search_in || 'all').toLowerCase();
      const limit = Math.min(Math.max(parseInt(call.limit, 10) || 10, 1), 30);
      const sort = (call.sort || (rawQuery ? 'relevance' : 'recent')).toLowerCase();

      const terms = rawQuery
        ? rawQuery.toLowerCase().split(/\s+/).filter(Boolean)
        : [];

      const scored = [];
      for (const c of all) {
        const nameLower = (c.name || '').toLowerCase();
        const descLower = (c.description || '').toLowerCase();
        const persLower = (c.personality || '').toLowerCase();
        const scenLower = (c.scenario || '').toLowerCase();
        const tagsLower = (c.image_tags || '').toLowerCase();
        const notesLower = (c.creator_notes || '').toLowerCase();

        if (terms.length === 0) {
          scored.push({
            char: c,
            score: 1,
            matchField: 'recent',
            snippet: makeSnippet(c.description || c.personality || c.scenario, [], 110)
          });
          continue;
        }

        let score = 0;
        let matchField = null;
        let matchedTerms = 0;

        for (const t of terms) {
          let termHit = false;
          if ((searchIn === 'all' || searchIn === 'name') && nameLower.includes(t)) {
            score += nameLower === rawQuery.toLowerCase() ? 50 : (nameLower.startsWith(t) ? 20 : 12);
            matchField = matchField || 'name';
            termHit = true;
          }
          if ((searchIn === 'all' || searchIn === 'description') && descLower.includes(t)) {
            score += 6;
            matchField = matchField || 'description';
            termHit = true;
          }
          if ((searchIn === 'all' || searchIn === 'description') && persLower.includes(t)) {
            score += 5;
            matchField = matchField || 'personality';
            termHit = true;
          }
          if ((searchIn === 'all' || searchIn === 'description') && scenLower.includes(t)) {
            score += 4;
            matchField = matchField || 'scenario';
            termHit = true;
          }
          if ((searchIn === 'all' || searchIn === 'tags') && tagsLower.includes(t)) {
            score += 7;
            matchField = matchField || 'image_tags';
            termHit = true;
          }
          if (searchIn === 'all' && notesLower.includes(t)) {
            score += 3;
            matchField = matchField || 'creator_notes';
            termHit = true;
          }
          if (termHit) matchedTerms++;
        }

        if (matchedTerms > 0) {
          // Bonus if ALL query words matched
          if (matchedTerms === terms.length && terms.length > 1) score += 10;
          const snippetSource =
            matchField === 'personality' ? c.personality
            : matchField === 'scenario' ? c.scenario
            : matchField === 'image_tags' ? c.image_tags
            : matchField === 'creator_notes' ? c.creator_notes
            : (c.description || c.personality || c.scenario);

          scored.push({
            char: c,
            score,
            matchField: matchField || 'name',
            snippet: makeSnippet(snippetSource, terms, 130)
          });
        }
      }

      if (sort === 'name') {
        scored.sort((a, b) => (a.char.name || '').localeCompare(b.char.name || ''));
      } else if (sort === 'recent') {
        scored.sort((a, b) => new Date(b.char.last_chat_at || 0).getTime() - new Date(a.char.last_chat_at || 0).getTime());
      } else {
        scored.sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return new Date(b.char.last_chat_at || 0).getTime() - new Date(a.char.last_chat_at || 0).getTime();
        });
      }

      const slice = scored.slice(0, limit);
      return {
        query: rawQuery || null,
        total_characters: all.length,
        matched_count: scored.length,
        returned: slice.length,
        characters: slice.map(({ char: c, matchField, snippet }) => ({
          id: c.id,
          name: c.name,
          match_field: rawQuery ? matchField : undefined,
          snippet: snippet || undefined,
          last_chat_at: c.last_chat_at,
          chat_count: (chatStore.getSessions(c.id) || []).length
        })),
        ...(scored.length === 0 && rawQuery ? {
          hint: `No characters matched "${rawQuery}". Try broader keywords, single words, or call character.search with empty query "" to browse recent characters.`
        } : {})
      };
    }

    // ── GET ─────────────────────────────────────────────────────────
    if (act === 'get') {
      const resolved = resolveCharacter(call);
      if (resolved.error) return { error: resolved.error };
      const char = resolved.char;

      const requestedFields = Array.isArray(call.fields) && call.fields.length > 0
        ? call.fields.map(resolveFieldName).filter(Boolean)
        : null;

      if (requestedFields && requestedFields.length > 0) {
        const out = { id: char.id, name: char.name };
        for (const f of requestedFields) {
          out[f] = char[f] ?? (f === 'alternate_greetings' ? [] : '');
        }
        return out;
      }

      return {
        id: char.id,
        name: char.name,
        description: char.description || '',
        personality: char.personality || '',
        scenario: char.scenario || '',
        system_prompt: char.system_prompt || '',
        post_history_instructions: char.post_history_instructions || '',
        first_message: char.first_message || '',
        alternate_greetings: char.alternate_greetings || [],
        message_examples: char.message_examples || '',
        creator_notes: char.creator_notes || '',
        image_tags: char.image_tags || ''
      };
    }

    // ── EDIT (SURGICAL FIELD PATCH) ─────────────────────────────────
    if (act === 'edit') {
      const resolved = resolveCharacter(call);
      if (resolved.error) return { error: resolved.error };
      const char = resolved.char;

      const editsList = Array.isArray(call.edits) && call.edits.length > 0
        ? call.edits
        : (call.field ? [{
            field: call.field,
            mode: call.mode,
            value: call.value,
            old_text: call.old_text,
            new_text: call.new_text,
            separator: call.separator
          }] : []);

      if (editsList.length === 0) {
        return {
          error: `Missing "field" (or "edits" array) for character.edit. Allowed fields: ${EDITABLE_CHARACTER_FIELDS.join(', ')}. Example: {"tool":"character","action":"edit","id":"${char.id}","field":"description","mode":"replace","old_text":"...","new_text":"..."}`
        };
      }

      const workingCopy = { ...char };
      const appliedChanges = [];

      for (const editItem of editsList) {
        const res = applySingleEdit(workingCopy, editItem);
        if (res.error) return { error: res.error };
        workingCopy[res.field] = res.nextValue;
        appliedChanges.push(res.change);
      }

      const saved = await characterStore.save(workingCopy);
      notifyCharacterUpdated(saved);

      return {
        success: true,
        id: saved.id,
        name: saved.name,
        edited_fields: appliedChanges.map(c => c.field),
        changes: appliedChanges
      };
    }

    // ── CREATE ──────────────────────────────────────────────────────
    if (act === 'create') {
      if (!call.name || !String(call.name).trim()) {
        return { error: 'Character "name" is required for character.create.' };
      }
      const payload = {
        name: String(call.name).trim(),
        description: call.description || '',
        personality: call.personality || '',
        scenario: call.scenario || '',
        system_prompt: call.system_prompt || '',
        post_history_instructions: call.post_history_instructions || '',
        first_message: call.first_message || '',
        alternate_greetings: Array.isArray(call.alternate_greetings) ? call.alternate_greetings : [],
        message_examples: call.message_examples || '',
        creator_notes: call.creator_notes || '',
        image_tags: call.image_tags || ''
      };
      const saved = await characterStore.save(payload);
      notifyCharacterUpdated(saved);
      return { success: true, id: saved.id, name: saved.name, created: true };
    }

    // ── LEGACY save_character (safe merge!) ─────────────────────────
    if (act === '_legacy_save') {
      const existing = call.id ? characterStore.getById(call.id) : null;
      const mergedPayload = existing ? { ...existing } : {};
      for (const f of EDITABLE_CHARACTER_FIELDS) {
        if (call[f] !== undefined) mergedPayload[f] = call[f];
      }
      if (call.id) mergedPayload.id = call.id;
      const saved = await characterStore.save(mergedPayload);
      notifyCharacterUpdated(saved);
      return { success: true, id: saved.id, name: saved.name };
    }

    // ── DELETE ──────────────────────────────────────────────────────
    if (act === 'delete') {
      const resolved = resolveCharacter(call);
      if (resolved.error) return { error: resolved.error };
      const char = resolved.char;
      await characterStore.delete(char.id);
      if (appState.currentCharacter?.id === char.id) {
        appState.currentCharacter = null;
      }
      window.dispatchEvent(new CustomEvent('character-list-updated', { detail: { deletedId: char.id } }));
      return { success: true, id: char.id, name: char.name, deleted: true };
    }

    return {
      error: `Unknown action "${act}" for tool "character". Valid actions: search, get, edit, create, delete.`
    };
  },

  formatWorking(call) {
    if (call.action === 'search') {
      return call.query ? `Character · Searching "${call.query}"...` : 'Character · Listing characters...';
    }
    if (call.action === 'get') return 'Character · Loading card...';
    if (call.action === 'edit') {
      const fieldLabel = call.field || (Array.isArray(call.edits) ? call.edits.map(e => e.field).join(', ') : 'card');
      return `Character · Editing ${fieldLabel}...`;
    }
    if (call.action === 'create') return `Character · Creating ${call.name || 'character'}...`;
    if (call.action === 'delete') return 'Character · Deleting...';
    return 'Character · Working...';
  },

  formatBadge(call, result) {
    if (call.action === 'search') {
      const count = result?.matched_count ?? result?.count ?? (result?.characters?.length || 0);
      if (call.query) {
        return buildDoneBadgeHtml(`Character · Search "${call.query}" (${count} found)`);
      }
      return buildDoneBadgeHtml(`Characters · Loaded ${count} characters`);
    }
    if (call.action === 'get') {
      const fieldsNote = Array.isArray(call.fields) && call.fields.length ? ` (${call.fields.join(', ')})` : '';
      return buildDoneBadgeHtml(`Character · Loaded ${result?.name || call.id || 'card'}${fieldsNote}`);
    }
    if (call.action === 'edit') {
      const fields = Array.isArray(result?.edited_fields) ? result.edited_fields.join(', ') : (call.field || 'card');
      const changes = Array.isArray(result?.changes) ? result.changes : [];
      let detailsHtml = '';
      if (changes.length > 0) {
        const rows = changes.map(ch => {
          if (ch.mode === 'replace') {
            return `<div><strong>${escapeHtml(ch.field)}</strong> (${escapeHtml(ch.mode)}):\n<span style="color:#f87171;">- ${escapeHtml(ch.before_preview)}</span>\n<span style="color:#4ade80;">+ ${escapeHtml(ch.after_preview)}</span></div>`;
          }
          return `<div><strong>${escapeHtml(ch.field)}</strong> (${escapeHtml(ch.mode)}): ${escapeHtml(ch.after_preview)}</div>`;
        }).join('<div style="height:6px;"></div>');
        detailsHtml = buildDetailsHtml('Show changes', rows);
      }
      return `<div style="display:flex;flex-direction:column;align-items:flex-start;width:100%;">${buildDoneBadgeHtml(`Character · Edited ${result?.name || 'card'} (${fields})`, detailsHtml)}</div>`;
    }
    if (call.action === 'create' || call.action === '_legacy_save') {
      return buildDoneBadgeHtml(`Character · Saved ${result?.name || call.name || 'Character'}`);
    }
    if (call.action === 'delete') {
      return buildDoneBadgeHtml(`Character · Deleted ${result?.name || call.id || 'Character'}`);
    }
    return buildDoneBadgeHtml(`Character · ${call.action || 'Done'}`);
  }
};
