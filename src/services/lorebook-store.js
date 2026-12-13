/* ════════════════════════════════════════════════════════════════════
   Lorebook Store — CRUD operations for Lorebooks (World Info)
   ════════════════════════════════════════════════════════════════════ */

import { generateId } from '../utils/helpers.js';
import { localSyncService } from './local-sync-service.js';

// IndexedDB Helper for unlimited storage
const DB_NAME = 'LLMChatDB';
const STORE_NAME = 'keyval';

function getDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function idbGet(key) {
  try {
    const db = await getDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const request = store.get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } catch(e) {
    console.error('IndexedDB get failed:', e);
    return null;
  }
}

export async function idbSet(key, val) {
  const db = await getDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.put(val, key);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function idbGetKeysWithPrefix(prefix) {
  try {
    const db = await getDB();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => resolve((req.result || []).filter(k => typeof k === 'string' && k.startsWith(prefix)));
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

let lorebooks = [];
let activeLorebooksMap = {};
let lorebookSettings = {
  scanDepth: 50,
  contextPercent: 25,
  budgetCap: 500,
  minActivations: 0,
  maxDepth: 0,
  maxRecursionSteps: 0,
  insertionStrategy: 'Character Lore First',
  includeNames: true,
  recursiveScan: true,
  caseSensitive: false,
  matchWholeWords: true,
  useGroupScoring: false,
  alertOnOverflow: false
};

async function invokeTauri(cmd, args = {}) {
  if (localSyncService.isClientMode) {
    if (cmd === 'save_lorebook') localSyncService.pushLorebookToHost(JSON.parse(args.data));
    else if (cmd === 'delete_lorebook') localSyncService.deleteLorebookOnHost(args.id);
    else if (cmd === 'save_lorebook_settings') localSyncService.pushLorebookSettingsToHost(args.data);
    else if (cmd === 'save_active_lorebooks') localSyncService.pushActiveLorebooksToHost(args.data);
  }

  if (window.__TAURI_INTERNALS__) {
    return await window.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  throw new Error('Not running in Tauri environment');
}

export const lorebookStore = {
  async load(preferTauri = false) {
    let parsedTauri = [];
    let parsedLocal = [];

    // Try Tauri
    try {
      const result = await invokeTauri('load_lorebooks');
      if (result) {
        parsedTauri = JSON.parse(result).map(l => ({
          ...l,
          created_at: l.created_at || new Date().toISOString()
        }));
      }
    } catch (e) {
      console.warn('Tauri load lorebooks failed:', e);
    }

    // Load lorebook settings (Tauri + IDB)
    let tauriSettings = null;
    try {
      const rawSettings = await invokeTauri('load_lorebook_settings');
      if (rawSettings) tauriSettings = JSON.parse(rawSettings);
    } catch { /* ignore */ }

    let idbSettings = null;
    try {
      const savedSettings = await idbGet('llmchat_lorebook_settings');
      if (savedSettings) idbSettings = JSON.parse(savedSettings);
    } catch (e) {
      console.warn('Local load lorebook settings failed:', e);
    }

    if (tauriSettings && (preferTauri || !idbSettings)) {
      lorebookSettings = { ...lorebookSettings, ...tauriSettings };
      try { await idbSet('llmchat_lorebook_settings', JSON.stringify(lorebookSettings)); } catch {}
    } else if (idbSettings) {
      lorebookSettings = { ...lorebookSettings, ...idbSettings };
      if (!tauriSettings && window.__TAURI_INTERNALS__ && !localSyncService.isClientMode) {
        window.__TAURI_INTERNALS__.invoke('save_lorebook_settings', { data: JSON.stringify(lorebookSettings) }).catch(() => {});
      }
    }

    // Try IndexedDB (with LocalStorage fallback/migration)
    try {
      let saved = await idbGet('llmchat_lorebooks');
      if (!saved) {
        saved = localStorage.getItem('llmchat_lorebooks');
        if (saved) {
          // Migrate to IndexedDB
          await idbSet('llmchat_lorebooks', saved);
        }
      }
      if (saved) {
        const parsed = typeof saved === 'string' ? JSON.parse(saved) : saved;
        parsedLocal = parsed.map(l => ({
          ...l,
          created_at: l.created_at || new Date().toISOString()
        }));
      }
    } catch (e) {
      console.warn('Local load lorebooks failed:', e);
    }

    // Merge: pick newest updated_at; Tauri wins on tie or preferTauri
    const mergedMap = new Map();
    parsedLocal.forEach(l => mergedMap.set(l.id, l));
    parsedTauri.forEach(l => {
      if (preferTauri || !mergedMap.has(l.id)) {
        mergedMap.set(l.id, l);
      } else {
        const localBook = mergedMap.get(l.id);
        const tauriTime = new Date(l.updated_at || l.created_at || 0).getTime();
        const localTime = new Date(localBook.updated_at || localBook.created_at || 0).getTime();
        if (tauriTime >= localTime) {
          mergedMap.set(l.id, l);
        }
      }
    });

    lorebooks = Array.from(mergedMap.values());

    // Migrate pre-existing local-only lorebooks on Host to Tauri disk so sync bundle includes them
    if (window.__TAURI_INTERNALS__ && !localSyncService.isClientMode) {
      const tauriIds = new Set(parsedTauri.map(l => l.id));
      for (const l of lorebooks) {
        if (!tauriIds.has(l.id)) {
          window.__TAURI_INTERNALS__.invoke('save_lorebook', { data: JSON.stringify(l) }).catch(() => {});
        }
      }
    }

    try {
      await idbSet('llmchat_lorebooks', JSON.stringify(lorebooks));
    } catch {}

    // Load & sync active lorebooks map per session
    await this.loadActiveLorebooksMap(preferTauri);

    return lorebooks;
  },

  async loadActiveLorebooksMap(preferTauri = false) {
    let tauriMap = {};
    try {
      const raw = await invokeTauri('load_active_lorebooks');
      if (raw) tauriMap = JSON.parse(raw) || {};
    } catch { /* ignore */ }

    const merged = { ...tauriMap };
    const prefix = 'llmchat_active_lorebooks_';
    const idbKeys = await idbGetKeysWithPrefix(prefix);
    let migratedFromIdb = false;

    for (const key of idbKeys) {
      const sessionId = key.slice(prefix.length);
      if (!sessionId) continue;
      if (!merged[sessionId]) {
        try {
          const val = await idbGet(key);
          if (val) {
            merged[sessionId] = typeof val === 'string' ? JSON.parse(val) : val;
            migratedFromIdb = true;
          }
        } catch { /* ignore */ }
      }
    }

    activeLorebooksMap = merged;

    // Sync Tauri entries down into IDB so direct idbGet readers see host state
    for (const [sessionId, state] of Object.entries(tauriMap)) {
      if (preferTauri || !idbKeys.includes(`${prefix}${sessionId}`)) {
        try { await idbSet(`${prefix}${sessionId}`, JSON.stringify(state)); } catch {}
      }
    }

    if (migratedFromIdb && window.__TAURI_INTERNALS__ && !localSyncService.isClientMode) {
      window.__TAURI_INTERNALS__.invoke('save_active_lorebooks', { data: JSON.stringify(activeLorebooksMap) }).catch(() => {});
    }

    return activeLorebooksMap;
  },

  async getActiveLorebooksForSession(sessionId) {
    const sid = sessionId || 'default';
    if (activeLorebooksMap[sid]) return { ...activeLorebooksMap[sid] };
    try {
      const saved = await idbGet(`llmchat_active_lorebooks_${sid}`);
      if (saved) return JSON.parse(saved);
    } catch { /* ignore */ }
    return {};
  },

  async setActiveLorebookForSession(sessionId, bookId, isActive) {
    const sid = sessionId || 'default';
    const current = await this.getActiveLorebooksForSession(sid);
    current[bookId] = !!isActive;
    activeLorebooksMap[sid] = current;
    try {
      await idbSet(`llmchat_active_lorebooks_${sid}`, JSON.stringify(current));
    } catch (e) {
      console.warn('Could not save active lorebooks to IndexedDB', e);
    }
    try {
      await invokeTauri('save_active_lorebooks', { data: JSON.stringify(activeLorebooksMap) });
    } catch { /* ignore */ }
    return current;
  },

  getSettings() {
    return lorebookSettings;
  },

  async saveSettings(settings) {
    lorebookSettings = { ...lorebookSettings, ...settings };
    const serialized = JSON.stringify(lorebookSettings);
    try {
      await idbSet('llmchat_lorebook_settings', serialized);
    } catch (e) {
      console.warn('IndexedDB save lorebook settings failed:', e);
    }
    try {
      await invokeTauri('save_lorebook_settings', { data: serialized });
    } catch (e) {
      console.warn('Tauri save lorebook settings failed:', e);
    }
  },

  getAll() {
    return lorebooks;
  },

  get(id) {
    return lorebooks.find(l => l.id === id);
  },

  async save(lorebookData) {
    const isNew = !lorebookData.id;
    const lorebook = {
      id: isNew ? generateId() : lorebookData.id,
      name: lorebookData.name || 'Untitled Lorebook',
      description: lorebookData.description || '',
      entries: lorebookData.entries || [],
      favorite: !!lorebookData.favorite,
      created_at: lorebookData.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString()
    };

    if (isNew) {
      lorebooks.push(lorebook);
    } else {
      const idx = lorebooks.findIndex(l => l.id === lorebook.id);
      if (idx !== -1) {
        lorebooks[idx] = lorebook;
      } else {
        lorebooks.push(lorebook);
      }
    }

    let savedLocal = false;
    try {
      await idbSet('llmchat_lorebooks', JSON.stringify(lorebooks));
      savedLocal = true;
    } catch (e) {
      console.warn('IndexedDB save lorebook failed:', e);
      if (e.name === 'QuotaExceededError') {
        throw new Error('Local storage is full! Please delete some data or clear chat history.');
      }
    }

    // 2. Try Tauri
    let savedTauri = false;
    try {
      await invokeTauri('save_lorebook', { data: JSON.stringify(lorebook) });
      savedTauri = true;
    } catch (e) {
      console.warn('Tauri save lorebook failed:', e);
    }

    if (!savedLocal && !savedTauri) {
      throw new Error('Failed to save lorebook. Storage might be full or unavailable.');
    }

    return lorebook;
  },

  async delete(id) {
    lorebooks = lorebooks.filter(l => l.id !== id);

    try {
      await idbSet('llmchat_lorebooks', JSON.stringify(lorebooks));
    } catch (e) {
      console.warn('IndexedDB delete lorebook failed:', e);
    }

    try {
      await invokeTauri('delete_lorebook', { id });
    } catch (e) {
      console.warn('Tauri delete lorebook failed:', e);
    }
  },

  // Helper to create a new default entry
  createEntry() {
    return {
      id: String(Date.now()),
      keys: [],
      logic: 'AND ANY',
      filter: [],
      content: '',
      enabled: true,
      constant: false,
      strategy: 'selective',
      position: 'Before Char',
      depth: 4,
      order: 100,
      triggerPercent: 100,
      scanDepth: null,
      caseSensitive: null,
      wholeWords: null,
      groupScoring: null,
      automationId: '',
      inclusionGroup: '',
      groupWeight: 100,
      sticky: 0,
      cooldown: 0,
      delay: 0,
      priority: 100
    };
  },

  // Helper to scan text against an array of active lorebooks
  // returns an array of matching entries
  scanText(text, activeLorebooks = []) {
    const matchedEntries = [];
    const settings = this.getSettings();

    console.groupCollapsed(`[Lorebooks] Scanning text (Length: ${text.length}) against ${activeLorebooks.length} active books`);
    console.log("Settings:", settings);

    for (const book of activeLorebooks) {
      if (!book || !book.entries) continue;
      console.groupCollapsed(`📖 Scanning Book: "${book.name}" (${book.entries.length} entries)`);

      for (const entry of book.entries) {
        if (!entry.enabled) continue;
        
        const entryName = entry.memo || entry.id;
        
        // Trigger % check
        const trigger = entry.triggerPercent !== undefined ? Number(entry.triggerPercent) : 100;
        if (trigger <= 0) {
          console.log(`❌ [${entryName}] Skipped (0% trigger probability).`);
          continue;
        }
        if (trigger < 100) {
          const roll = Math.random() * 100;
          if (roll > trigger) {
            console.log(`❌ [${entryName}] Failed RNG check: rolled ${roll.toFixed(1)} > ${trigger}%`);
            continue; // Failed RNG check
          } else {
            console.log(`🎲 [${entryName}] Passed RNG check: rolled ${roll.toFixed(1)} <= ${trigger}%`);
          }
        }

        if (entry.strategy === 'constant' || entry.constant) {
          console.log(`✅ [${entryName}] Activated unconditionally (Constant Strategy).`);
          matchedEntries.push({ ...entry, bookName: book.name });
          continue;
        }

        const keys = entry.keys || [];
        if (keys.length === 0) {
          console.log(`⏭️ [${entryName}] Skipped (No keywords defined).`);
          continue;
        }

        const isCaseSensitive = entry.caseSensitive !== null && entry.caseSensitive !== undefined 
          ? entry.caseSensitive 
          : settings.caseSensitive;
        
        const isWholeWords = entry.wholeWords !== null && entry.wholeWords !== undefined 
          ? entry.wholeWords 
          : settings.matchWholeWords;

        const checkKeyword = (kw) => {
          const pattern = isWholeWords ? `\\b${kw}\\b` : kw;
          const flags = isCaseSensitive ? '' : 'i';
          try {
            const regex = new RegExp(pattern, flags);
            return regex.test(text);
          } catch(e) {
            if (isCaseSensitive) return text.includes(kw);
            return text.toLowerCase().includes(kw.toLowerCase());
          }
        };

        const logic = entry.logic || 'AND ANY';
        let matched = false;
        
        let matchingKeys = keys.filter(checkKeyword);

        if (logic === 'AND ANY') {
          matched = matchingKeys.length > 0;
        } else if (logic === 'AND ALL') {
          matched = matchingKeys.length === keys.length;
        } else if (logic === 'NOT ANY') {
          matched = matchingKeys.length === 0;
        } else if (logic === 'NOT ALL') {
          matched = matchingKeys.length < keys.length;
        }

        if (!matched) {
           console.log(`⛔ [${entryName}] Failed logic (${logic}). Keys matched: [${matchingKeys.join(', ')}] out of [${keys.join(', ')}]`);
        }

        // Optional filter check
        if (matched && entry.filter && entry.filter.length > 0) {
          let matchingFilters = entry.filter.filter(checkKeyword);
          matched = matchingFilters.length > 0;
          if (!matched) {
             console.log(`⛔ [${entryName}] Passed keys but failed secondary filter. Filters matched: none out of [${entry.filter.join(', ')}]`);
          }
        }

        if (matched) {
          console.log(`✅ [${entryName}] Matched successfully! Logic: ${logic}, Keys matched: [${matchingKeys.join(', ')}]`);
          matchedEntries.push({ ...entry, bookName: book.name });
        }
      }
      console.groupEnd();
    }

    // Apply Group Scoring (only 1 per inclusionGroup, pick highest groupWeight)
    const useGroupScoring = settings.useGroupScoring;
    const grouped = {};
    const finals = [];
    
    for (const entry of matchedEntries) {
      const group = entry.inclusionGroup;
      if (!useGroupScoring || !group || group.trim() === '') {
        finals.push(entry);
      } else {
        if (!grouped[group]) {
          grouped[group] = [];
        }
        grouped[group].push(entry);
      }
    }

    if (useGroupScoring) {
      console.groupCollapsed(`⚖️ Group Scoring Evaluation`);
      for (const groupName in grouped) {
        const gEntries = grouped[groupName];
        gEntries.sort((a, b) => {
          const wA = a.groupWeight !== undefined ? a.groupWeight : 100;
          const wB = b.groupWeight !== undefined ? b.groupWeight : 100;
          if (wB !== wA) return wB - wA; // highest weight first
          // tiebreaker: order
          const oA = a.order !== undefined ? a.order : 100;
          const oB = b.order !== undefined ? b.order : 100;
          return oB - oA; 
        });
        const winner = gEntries[0];
        console.log(`Group "${groupName}": Winner is [${winner.memo || winner.id}] (Weight ${winner.groupWeight || 100}, Order ${winner.order || 100}) out of ${gEntries.length} entries.`);
        finals.push(winner);
      }
      console.groupEnd();
    }

    // Final sorting: sort by Order (ascending, so higher order = inserted last)
    finals.sort((a, b) => {
      const oA = Number(a.order !== undefined ? a.order : 100);
      const oB = Number(b.order !== undefined ? b.order : 100);
      return oA - oB;
    });

    console.log(`🚀 Final Injection List: ${finals.length} entries`, finals);
    console.groupEnd();

    return finals;
  }
};
