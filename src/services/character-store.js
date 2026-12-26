/* ════════════════════════════════════════════════════════════════════
   Character Store — CRUD operations for characters
   ════════════════════════════════════════════════════════════════════ */

import { generateId } from '../utils/helpers.js';
import { localSyncService } from './local-sync-service.js';
import { noveltyLedgerService } from './novelty-ledger-service.js';

let characters = [];

async function invokeTauri(cmd, args = {}) {
  if (localSyncService.isClientMode) {
    if (cmd === 'save_character') localSyncService.pushCharacterToHost(JSON.parse(args.data));
    else if (cmd === 'delete_character') localSyncService.deleteCharacterOnHost(args.id);
  }

  if (window.__TAURI_INTERNALS__) {
    return await window.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  throw new Error('Not running in Tauri environment');
}

function normalizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = String(item || '').trim();
    const key = clean.toLowerCase();
    if (clean && !seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function normalizeCharacterRecord(c) {
  return {
    ...c,
    creator_notes: c.creator_notes || c.authors_note || c.author_notes || c.comment || '',
    post_history_instructions: c.post_history_instructions || c.post_history_instruction || '',
    last_chat_at: c.last_chat_at || c.created_at || new Date().toISOString(),
    is_favorite: Boolean(c.is_favorite),
    is_pinned: Boolean(c.is_pinned),
    is_archived: Boolean(c.is_archived),
    tags: normalizeTags(c.tags),
  };
}

export const characterStore = {
  async load() {
    let parsedTauri = [];
    let parsedLocal = [];

    // Try Tauri
    try {
      const result = await invokeTauri('load_characters');
      if (result) {
        parsedTauri = JSON.parse(result).map(normalizeCharacterRecord);
      }
    } catch (e) {
      console.warn('Tauri load characters failed:', e);
    }

    // Try LocalStorage
    try {
      const saved = localStorage.getItem('llmchat_characters');
      if (saved) {
        parsedLocal = JSON.parse(saved).map(normalizeCharacterRecord);
      }
    } catch (e) {
      console.warn('LocalStorage load characters failed:', e);
    }

    // Merge: For characters, we must merge by ID and pick the one with the newest last_chat_at
    const mergedMap = new Map();
    
    parsedLocal.forEach(c => mergedMap.set(c.id, c));
    
    parsedTauri.forEach(c => {
      if (mergedMap.has(c.id)) {
        const localChar = mergedMap.get(c.id);
        const tauriTime = Math.max(
          new Date(c.updated_at || 0).getTime(),
          new Date(c.last_chat_at || 0).getTime()
        );
        const localTime = Math.max(
          new Date(localChar.updated_at || 0).getTime(),
          new Date(localChar.last_chat_at || 0).getTime()
        );
        if (tauriTime >= localTime) {
          mergedMap.set(c.id, normalizeCharacterRecord({
            ...c,
            creator_notes: c.creator_notes || localChar.creator_notes || '',
            post_history_instructions: c.post_history_instructions || localChar.post_history_instructions || '',
            tags: c.tags?.length ? c.tags : (localChar.tags || []),
          }));
        } else {
          mergedMap.set(c.id, normalizeCharacterRecord({
            ...localChar,
            creator_notes: localChar.creator_notes || c.creator_notes || '',
            post_history_instructions: localChar.post_history_instructions || c.post_history_instructions || '',
            tags: localChar.tags?.length ? localChar.tags : (c.tags || []),
          }));
        }
      } else {
        mergedMap.set(c.id, c);
      }
    });

    characters = Array.from(mergedMap.values());
    try {
      localStorage.setItem('llmchat_characters', JSON.stringify(characters));
    } catch (e) {}

    return characters;
  },

  getAll() {
    const seen = new Set();
    return characters.filter(c => {
      if (!c || !c.id || seen.has(c.id)) return false;
      seen.add(c.id);
      return true;
    });
  },

  getById(id) {
    return characters.find(c => c.id === id) || null;
  },

  async save(characterData) {
    const existing = characterData.id ? characters.find(c => c.id === characterData.id) : null;
    const isNew = !existing;
    const merged = existing ? { ...existing, ...characterData } : characterData;
    const character = {
      ...merged,
      id: merged.id || generateId(),
      name: merged.name || 'Unnamed',
      avatar: merged.avatar || '',
      description: merged.description || '',
      personality: merged.personality || '',
      image_tags: merged.image_tags || '',
      scenario: merged.scenario || '',
      system_prompt: merged.system_prompt || '',
      post_history_instructions: merged.post_history_instructions || '',
      first_message: merged.first_message || '',
      alternate_greetings: Array.isArray(merged.alternate_greetings) ? merged.alternate_greetings : [],
      created_at: merged.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      last_chat_at: merged.last_chat_at || merged.created_at || new Date().toISOString(),
      message_examples: merged.message_examples || '',
      creator_notes: merged.creator_notes || '',
      is_favorite: Boolean(merged.is_favorite),
      is_pinned: Boolean(merged.is_pinned),
      is_archived: Boolean(merged.is_archived),
      tags: normalizeTags(merged.tags),
    };

    if (isNew) {
      characters.push(character);
    } else {
      const idx = characters.findIndex(c => c.id === character.id);
      if (idx >= 0) characters[idx] = character;
      else characters.push(character);
    }

    const dataStr = JSON.stringify(characters);
    
    // 1. Always save to LocalStorage
    try {
      localStorage.setItem('llmchat_characters', dataStr);
    } catch (e) {}

    // 2. Try Tauri
    try {
      await invokeTauri('save_character', { data: JSON.stringify(character) });
    } catch (e) {
      console.warn('Tauri save character failed:', e);
    }

    return character;
  },

  async updateLastChat(id) {
    const char = characters.find(c => c.id === id);
    if (char) {
      char.last_chat_at = new Date().toISOString();
      const dataStr = JSON.stringify(characters);
      try { localStorage.setItem('llmchat_characters', dataStr); } catch (e) {}

      try {
        await invokeTauri('save_character', { data: JSON.stringify(char) });
      } catch (e) {
        console.warn('Tauri updateLastChat failed:', e);
      }
    }
  },

  async updateFields(id, patch = {}) {
    const existing = characters.find(c => c.id === id);
    if (!existing) return null;
    const updated = {
      ...existing,
      ...patch,
      id: existing.id,
      tags: patch.tags !== undefined ? normalizeTags(patch.tags) : normalizeTags(existing.tags),
      is_favorite: patch.is_favorite !== undefined ? Boolean(patch.is_favorite) : Boolean(existing.is_favorite),
      is_pinned: patch.is_pinned !== undefined ? Boolean(patch.is_pinned) : Boolean(existing.is_pinned),
      is_archived: patch.is_archived !== undefined ? Boolean(patch.is_archived) : Boolean(existing.is_archived),
      updated_at: new Date().toISOString(),
    };
    const idx = characters.findIndex(c => c.id === id);
    if (idx >= 0) characters[idx] = updated;

    try {
      localStorage.setItem('llmchat_characters', JSON.stringify(characters));
    } catch (e) {}

    try {
      await invokeTauri('save_character', { data: JSON.stringify(updated) });
    } catch (e) {
      console.warn('Tauri updateFields character failed:', e);
    }

    return updated;
  },

  async duplicate(id) {
    const orig = characters.find(c => c.id === id);
    if (!orig) return null;
    const now = new Date().toISOString();
    const copyName = `${orig.name || 'Character'} (Copy)`;
    const clone = {
      ...orig,
      id: generateId(),
      name: copyName,
      alternate_greetings: Array.isArray(orig.alternate_greetings) ? [...orig.alternate_greetings] : [],
      tags: normalizeTags(orig.tags),
      is_pinned: false,
      is_archived: false,
      created_at: now,
      updated_at: now,
      last_chat_at: now,
    };
    return await this.save(clone);
  },

  getAllTags(includeArchived = false) {
    const map = new Map();
    for (const c of this.getAll()) {
      if (!includeArchived && c.is_archived) continue;
      for (const t of normalizeTags(c.tags)) {
        const key = t.toLowerCase();
        if (!map.has(key)) {
          map.set(key, { tag: t, count: 1 });
        } else {
          map.get(key).count += 1;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  },

  async delete(id) {
    characters = characters.filter(c => c.id !== id);
    noveltyLedgerService.removeLocalCacheForCharacter(id);
    const dataStr = JSON.stringify(characters);
    try { localStorage.setItem('llmchat_characters', dataStr); } catch (e) {}

    try {
      await invokeTauri('delete_character', { id });
    } catch (e) {
      console.warn('Tauri delete_character failed:', e);
    }
  },
};
