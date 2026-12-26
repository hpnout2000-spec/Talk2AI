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

export const characterStore = {
  async load() {
    let parsedTauri = [];
    let parsedLocal = [];

    // Try Tauri
    try {
      const result = await invokeTauri('load_characters');
      if (result) {
        parsedTauri = JSON.parse(result).map(c => ({
          ...c,
          creator_notes: c.creator_notes || c.authors_note || c.author_notes || c.comment || '',
          post_history_instructions: c.post_history_instructions || c.post_history_instruction || '',
          last_chat_at: c.last_chat_at || c.created_at || new Date().toISOString()
        }));
      }
    } catch (e) {
      console.warn('Tauri load characters failed:', e);
    }

    // Try LocalStorage
    try {
      const saved = localStorage.getItem('llmchat_characters');
      if (saved) {
        parsedLocal = JSON.parse(saved).map(c => ({
          ...c,
          creator_notes: c.creator_notes || c.authors_note || c.author_notes || c.comment || '',
          post_history_instructions: c.post_history_instructions || c.post_history_instruction || '',
          last_chat_at: c.last_chat_at || c.created_at || new Date().toISOString()
        }));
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
          mergedMap.set(c.id, {
            ...c,
            creator_notes: c.creator_notes || localChar.creator_notes || '',
            post_history_instructions: c.post_history_instructions || localChar.post_history_instructions || ''
          });
        } else {
          mergedMap.set(c.id, {
            ...localChar,
            creator_notes: localChar.creator_notes || c.creator_notes || '',
            post_history_instructions: localChar.post_history_instructions || c.post_history_instructions || ''
          });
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
