/* ════════════════════════════════════════════════════════════════════
   Novelty Ledger Service — Cross-chat anti-repetition archive
   Tracks plot beats, settings, and recurring clichés per character
   so future chats and branches explore genuinely fresh directions
   while preserving 100% KV-cache hits during active chats.
   ════════════════════════════════════════════════════════════════════ */

import { api, extractJsonFromText, stripThinkingTags } from './api.js';
import { settingsStore } from './settings-store.js';
import { generateId } from '../utils/helpers.js';
import { localSyncService } from './local-sync-service.js';

export const LEDGER_CATEGORIES = {
  plot: { id: 'plot', label: 'Plot Beats', shortLabel: 'Plot', icon: '🎭' },
  setting: { id: 'setting', label: 'Settings & Activities', shortLabel: 'Setting', icon: '📍' },
  pattern: { id: 'pattern', label: 'Tropes & Habits', shortLabel: 'Trope', icon: '🔁' },
};

const VALID_CATEGORIES = new Set(['plot', 'setting', 'pattern']);
const MAX_STORED_ENTRIES = 80;
const MAX_INJECTED_ENTRIES = 30;
const MAX_ENTRY_LENGTH = 160;
const PLACEHOLDER_RE = /^(none|nothing|n\/a|empty|null|-|нет|ничего|пусто)$/i;

let ledgers = {}; // characterId -> { character_id, updated_at, entries: [] }
const activeExtractions = new Set();

function getStorageKey(characterId) {
  return `llmchat_novelty_ledger_${characterId}`;
}

async function invokeTauri(cmd, args = {}) {
  if (localSyncService.isClientMode && cmd === 'save_novelty_ledger') {
    localSyncService.pushNoveltyLedgerToHost(args.characterId, args.data);
  }
  if (window.__TAURI_INTERNALS__) {
    return await window.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  throw new Error('Not running in Tauri environment');
}

function createEmptyLedger(characterId) {
  return {
    character_id: characterId,
    updated_at: new Date(0).toISOString(),
    entries: [],
  };
}

function normalizeLedgerShape(characterId, raw) {
  if (!raw || typeof raw !== 'object') return createEmptyLedger(characterId);
  const entries = Array.isArray(raw.entries)
    ? raw.entries
        .filter(e => e && typeof e.text === 'string' && e.text.trim())
        .map(e => ({
          id: e.id || generateId(),
          category: VALID_CATEGORIES.has(e.category) ? e.category : 'plot',
          text: sanitizeEntryText(e.text),
          hits: Math.max(1, parseInt(e.hits, 10) || 1),
          session_id: e.session_id || null,
          session_title: e.session_title || '',
          created_at: e.created_at || new Date().toISOString(),
          last_seen_at: e.last_seen_at || e.created_at || new Date().toISOString(),
          manual: Boolean(e.manual),
        }))
        .filter(e => e.text)
    : [];

  return {
    character_id: characterId,
    updated_at: raw.updated_at || new Date().toISOString(),
    entries,
  };
}

function sanitizeEntryText(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw
    .replace(/^[\s\-*•–—\d.)\]]+/, '')
    .replace(/^["'«»]+|["'«»]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text || text.length < 4 || PLACEHOLDER_RE.test(text)) return '';
  if (text.length > MAX_ENTRY_LENGTH) {
    text = text.slice(0, MAX_ENTRY_LENGTH - 1).trimEnd() + '…';
  }
  return text;
}

function tokenizeForSimilarity(text) {
  const matches = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return new Set(matches.filter(w => w.length >= 2));
}

function computeJaccardSimilarity(a, b) {
  const normA = String(a || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim();
  const normB = String(b || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').trim();
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const setA = tokenizeForSimilarity(normA);
  const setB = tokenizeForSimilarity(normB);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const token of setA) {
    if (setB.has(token)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function getSessionDisplayTitle(session) {
  if (!session) return '';
  if (session.custom_title) return session.custom_title;
  if (session.title) return session.title;
  const firstUser = (session.messages || []).find(m => m.role === 'user' && !m.isBtw);
  if (firstUser && firstUser.content) {
    const clean = firstUser.content.trim().replace(/\s+/g, ' ');
    return clean.length > 36 ? clean.slice(0, 36) + '…' : clean;
  }
  return 'Untitled chat';
}

function getMessageCleanText(msg) {
  if (!msg) return '';
  const raw = msg.role === 'user'
    ? (msg.translated_content || msg.content || '')
    : (msg.original_text || msg.content || '');
  return stripThinkingTags(raw).trim();
}

function trimArchiveToCap(entries) {
  if (entries.length <= MAX_STORED_ENTRIES) return entries;
  const manual = entries.filter(e => e.manual);
  const auto = entries.filter(e => !e.manual);
  const allowedAuto = Math.max(0, MAX_STORED_ENTRIES - manual.length);
  if (auto.length <= allowedAuto) return entries;

  // Keep highest-hit and most-recent automatic entries
  const rankedAuto = [...auto].sort((a, b) => {
    if ((b.hits || 1) !== (a.hits || 1)) return (b.hits || 1) - (a.hits || 1);
    return new Date(b.last_seen_at || 0).getTime() - new Date(a.last_seen_at || 0).getTime();
  });
  const keptIds = new Set(rankedAuto.slice(0, allowedAuto).map(e => e.id));
  return entries.filter(e => e.manual || keptIds.has(e.id));
}

const ARCHIVIST_SYSTEM_PROMPT = `You are a Narrative Novelty Archivist for an interactive roleplay app.
Your job is to record concise, telegraphic notes of what the AI character just tried in this chat so that FUTURE separate chats with the same character avoid repeating the exact same continuations, settings, and clichés.

Analyze ONLY the NEW EXCHANGES and extract genuinely notable, concrete choices made by the character or story:
- "plot": Concrete story developments, hooks, proposals, twists, conflicts, secrets revealed, or scene directions tried (e.g., "Suggested sneaking onto roof during rain", "Confessed fake identity over dinner").
- "setting": Specific locations, dates, outings, or structured activities initiated (e.g., "Midnight 24-hour neon diner", "Cooking pasta together in cramped kitchen").
- "pattern": Noticeable recurring clichés, gifts, excuses, gimmicks, or signature behavioral crutches (e.g., "Slipped cryptic handwritten note into pocket", "Sudden power outage traps them indoors", "Nervous laugh while tucking hair behind ear").
- "repeat_indices": Array of integer indices from [PREVIOUS CHATS ARCHIVE] if the new exchange clearly recycled one of those already-logged items.

STRICT RULES:
1. Be VERY selective. Routine small talk, simple answers, or continuing an already-logged scene with nothing new MUST return empty arrays.
2. NEVER re-log anything already listed in [ALREADY LOGGED IN THIS CHAT].
3. If an item matches something in [PREVIOUS CHATS ARCHIVE], put its number in "repeat_indices" instead of creating a duplicate string.
4. Write each new entry ultra-short (5 to 12 words), telegraphic, no filler, in the SAME language as the chat dialogue.
5. Output at most 3 new entries total across all categories combined.
6. Return ONLY a valid JSON object matching this exact schema:
{"plot": [], "setting": [], "pattern": [], "repeat_indices": []}`;

const COMPACT_SYSTEM_PROMPT = `You are a Narrative Novelty Archive Editor.
Consolidate the provided list of past roleplay beats, settings, and clichés into a tighter, non-redundant archive so it uses minimal prompt tokens while keeping every distinct explored idea clear.

RULES:
1. Merge semantically duplicate or near-identical items into one crisp entry (5-12 words) and sum their "hits" counts.
2. Keep distinct ideas separate — do not over-generalize into vague words like "talked" or "went outside".
3. Keep each entry in its original language (same language as the entries).
4. Valid categories are strictly: "plot", "setting", "pattern".
5. Return ONLY a valid JSON array of objects:
[{"category": "plot"|"setting"|"pattern", "text": "concise 5-12 word summary", "hits": 1}]`;

export const noveltyLedgerService = {
  async loadForCharacter(characterId, forceReload = false) {
    if (!characterId) return createEmptyLedger('');
    if (!forceReload && Object.prototype.hasOwnProperty.call(ledgers, characterId)) {
      return ledgers[characterId];
    }

    let tauriData = null;
    let localData = null;

    try {
      const result = await invokeTauri('load_novelty_ledger', { characterId });
      if (result) {
        tauriData = normalizeLedgerShape(characterId, JSON.parse(result));
      }
    } catch {
      // Tauri command unavailable or browser fallback
    }

    try {
      const saved = localStorage.getItem(getStorageKey(characterId));
      if (saved) {
        localData = normalizeLedgerShape(characterId, JSON.parse(saved));
      }
    } catch {
      // Ignore corrupt localStorage
    }

    let chosen;
    if (tauriData && localData) {
      const tTime = new Date(tauriData.updated_at || 0).getTime();
      const lTime = new Date(localData.updated_at || 0).getTime();
      if (tTime > lTime) {
        chosen = tauriData;
      } else if (lTime > tTime) {
        chosen = localData;
      } else {
        chosen = tauriData.entries.length >= localData.entries.length ? tauriData : localData;
      }
    } else {
      chosen = tauriData || localData || createEmptyLedger(characterId);
    }

    ledgers[characterId] = chosen;
    try {
      localStorage.setItem(getStorageKey(characterId), JSON.stringify(chosen));
    } catch { /* ignore quota errors */ }

    return chosen;
  },

  getLedger(characterId) {
    if (!characterId) return createEmptyLedger('');
    if (!ledgers[characterId]) {
      // Synchronous fallback hydration from localStorage if not yet loaded
      try {
        const saved = localStorage.getItem(getStorageKey(characterId));
        if (saved) {
          ledgers[characterId] = normalizeLedgerShape(characterId, JSON.parse(saved));
          return ledgers[characterId];
        }
      } catch { /* ignore */ }
      return createEmptyLedger(characterId);
    }
    return ledgers[characterId];
  },

  getStats(characterId, currentSessionId = null) {
    const ledger = this.getLedger(characterId);
    const entries = ledger.entries || [];
    const activeForChat = entries.filter(e => e.manual || !e.session_id || e.session_id !== currentSessionId).length;
    const fromCurrentChat = currentSessionId
      ? entries.filter(e => !e.manual && e.session_id === currentSessionId).length
      : 0;
    return {
      total: entries.length,
      activeForChat,
      fromCurrentChat,
    };
  },

  /**
   * Build the system-prompt Novelty Ledger block for a chat session.
   * Excludes entries recorded from `currentSessionId` so the system prefix stays
   * 100% static mid-chat (preserving KV-cache hits and preventing self-contradiction).
   */
  getLedgerPromptContext(characterId, currentSessionId, characterName = 'the character', userName = 'the user') {
    const settings = settingsStore.get();
    if (!settings.novelty_ledger_enabled) return '';
    if (!characterId) return '';

    const ledger = this.getLedger(characterId);
    const allEntries = ledger.entries || [];
    if (allEntries.length === 0) return '';

    const applicable = allEntries.filter(
      e => e.manual || !e.session_id || e.session_id !== currentSessionId
    );
    if (applicable.length === 0) return '';

    // Prioritize manual bans, then frequently repeated clichés, then most recent chats
    const sorted = [...applicable].sort((a, b) => {
      if (a.manual !== b.manual) return a.manual ? -1 : 1;
      if ((b.hits || 1) !== (a.hits || 1)) return (b.hits || 1) - (a.hits || 1);
      return new Date(b.last_seen_at || 0).getTime() - new Date(a.last_seen_at || 0).getTime();
    });

    const selected = sorted.slice(0, MAX_INJECTED_ENTRIES);
    const formatItem = (e) => {
      const prefix = (e.hits || 1) >= 2 ? `[overused ×${e.hits}] ` : '';
      return `${prefix}${e.text}`;
    };

    const plots = selected.filter(e => e.category === 'plot').map(formatItem);
    const settingsList = selected.filter(e => e.category === 'setting').map(formatItem);
    const patterns = selected.filter(e => e.category === 'pattern').map(formatItem);

    const lines = [];
    if (plots.length > 0) lines.push(`- Plot beats already used: ${plots.join('; ')}`);
    if (settingsList.length > 0) lines.push(`- Settings & activities already used: ${settingsList.join('; ')}`);
    if (patterns.length > 0) lines.push(`- Recurring tropes & habits to avoid: ${patterns.join('; ')}`);
    if (lines.length === 0) return '';

    return `[NOVELTY LEDGER — ALREADY EXPLORED IN PREVIOUS CHATS]
In earlier standalone chats with ${userName}, ${characterName} already tried the continuations, settings, and clichés listed below. Treat them as spent routes — do NOT repeat or recycle them as new developments in this chat. Instead, actively steer scenes toward fresh, unexpected directions, settings, dialogue angles, and emotional dynamics that contrast with this ledger while staying true to ${characterName}'s core personality.
${lines.join('\n')}
(Before advancing the scene — and during internal reasoning if active — check this ledger and deliberately pick a distinctly different continuation.)`;
  },

  /**
   * Extract concise novelty notes from unprocessed exchanges in a session.
   * Uses catch-up tracking via `session.ledger_last_msg_id` so aborted background
   * calls automatically bundle into the next turn without losing anything.
   */
  async recordFromSession(character, session, options = {}) {
    if (!character?.id || !session?.id) return { added: [], reinforced: [], skipped: true };

    const settings = settingsStore.get();
    if (!options.force && !settings.novelty_ledger_enabled) {
      return { added: [], reinforced: [], skipped: true };
    }

    const lockKey = `${character.id}:${session.id}`;
    if (activeExtractions.has(lockKey)) {
      return { added: [], reinforced: [], skipped: true };
    }

    activeExtractions.add(lockKey);
    try {
      await this.loadForCharacter(character.id);
      const ledger = this.getLedger(character.id);

      const promptMsgs = (session.messages || []).filter(
        m => m && !m.isBtw && m.role !== 'system' && (m.role !== 'assistant' || getMessageCleanText(m).length > 0)
      );

      // Skip index 0 if it is the character's static first_message greeting
      const startFloor = (promptMsgs.length > 0 && promptMsgs[0].role === 'assistant') ? 1 : 0;
      const turnMsgs = promptMsgs.slice(startFloor);
      if (turnMsgs.length === 0) return { added: [], reinforced: [], skipped: true };

      let unprocessed = [];
      let priorContextMsg = null;

      if (options.scanFullChat) {
        unprocessed = turnMsgs.slice(-24);
      } else {
        const lastId = session.ledger_last_msg_id;
        const lastIdx = lastId ? turnMsgs.findIndex(m => m.id === lastId) : -1;
        if (lastIdx !== -1) {
          unprocessed = turnMsgs.slice(lastIdx + 1);
          if (lastIdx >= 0) priorContextMsg = turnMsgs[lastIdx];
        } else {
          // First extraction in this chat, or previous target message was regenerated/deleted
          const sliceStart = Math.max(0, turnMsgs.length - 4);
          unprocessed = turnMsgs.slice(sliceStart);
          if (sliceStart > 0) priorContextMsg = turnMsgs[sliceStart - 1];
        }
        if (unprocessed.length > 8) {
          unprocessed = unprocessed.slice(-8);
        }
      }

      const lastAssistantInSlice = [...unprocessed].reverse().find(m => m.role === 'assistant');
      if (!lastAssistantInSlice) {
        return { added: [], reinforced: [], skipped: true };
      }

      const charName = character.name || 'Character';
      const userName = options.userName || session.user_name || settings.user_name || 'User';

      // Build reference lists: other chats' archive (indexed) + this chat's already-logged entries
      const otherEntries = ledger.entries
        .filter(e => e.manual || !e.session_id || e.session_id !== session.id)
        .slice(-40);
      const currentSessionEntries = ledger.entries.filter(
        e => !e.manual && e.session_id === session.id
      );

      const otherArchiveBlock = otherEntries.length > 0
        ? otherEntries.map((e, i) => `[${i + 1}] (${e.category}) ${e.text}`).join('\n')
        : 'None';

      const currentSessionBlock = currentSessionEntries.length > 0
        ? currentSessionEntries.map(e => `- (${e.category}) ${e.text}`).join('\n')
        : 'None';

      const formatTurn = (m) => {
        const speaker = m.role === 'user' ? userName : charName;
        const text = getMessageCleanText(m).slice(0, 900);
        return `${speaker}: ${text}`;
      };

      const exchangeLines = unprocessed.map(formatTurn).join('\n\n');
      const priorBlock = priorContextMsg
        ? `[IMMEDIATELY PRECEDING TURN (context only, do NOT log)]\n${formatTurn(priorContextMsg)}\n\n`
        : '';

      const messages = [
        { role: 'system', content: ARCHIVIST_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Character: ${charName}\nUser: ${userName}\n\n[PREVIOUS CHATS ARCHIVE]\n${otherArchiveBlock}\n\n[ALREADY LOGGED IN THIS CHAT]\n${currentSessionBlock}\n\n${priorBlock}[NEW EXCHANGES TO ANALYZE]\n${exchangeLines}`,
        },
      ];

      const response = await api.chatCompletion(messages, {
        priority: options.force ? 'normal' : 'background',
        reasoning_effort: 'none',
        stripThinking: true,
        temperature: 0.2,
        max_tokens: options.scanFullChat ? 512 : 320,
      });

      const parsed = extractJsonFromText(response);
      // Mark processed up to the latest assistant message once the LLM call completed
      session.ledger_last_msg_id = lastAssistantInSlice.id;
      if (typeof options.onSessionUpdated === 'function') {
        await options.onSessionUpdated(session);
      }

      if (!parsed || typeof parsed !== 'object') {
        return { added: [], reinforced: [], skipped: false };
      }

      const now = new Date().toISOString();
      const sessionTitle = getSessionDisplayTitle(session);
      const added = [];
      const reinforced = [];
      const reinforcedSet = new Set();

      // 1. Handle explicit repeat_indices from previous chats
      if (Array.isArray(parsed.repeat_indices)) {
        for (const rawIdx of parsed.repeat_indices) {
          const idx = parseInt(rawIdx, 10) - 1;
          if (!Number.isNaN(idx) && idx >= 0 && idx < otherEntries.length) {
            const target = ledger.entries.find(e => e.id === otherEntries[idx].id);
            if (target && !reinforcedSet.has(target.id)) {
              target.hits = (target.hits || 1) + 1;
              target.last_seen_at = now;
              reinforcedSet.add(target.id);
              reinforced.push(target);
            }
          }
        }
      }

      // 2. Handle new entries with client-side deduplication
      const maxNew = options.scanFullChat ? 8 : 3;
      const collectCategory = (items, category) => {
        if (!Array.isArray(items)) return;
        for (const rawItem of items) {
          if (added.length >= maxNew) break;
          const rawText = typeof rawItem === 'string' ? rawItem : (rawItem?.text || '');
          const text = sanitizeEntryText(rawText);
          if (!text) continue;

          // Check similarity against all existing entries
          let matchedExisting = null;
          let bestSim = 0;
          for (const existing of ledger.entries) {
            const sim = computeJaccardSimilarity(existing.text, text);
            if (sim > bestSim) {
              bestSim = sim;
              matchedExisting = existing;
            }
          }

          if (matchedExisting && bestSim >= 0.72) {
            // If matched an entry from another chat, reinforce it instead of duplicating
            if (matchedExisting.session_id !== session.id && !reinforcedSet.has(matchedExisting.id)) {
              matchedExisting.hits = (matchedExisting.hits || 1) + 1;
              matchedExisting.last_seen_at = now;
              reinforcedSet.add(matchedExisting.id);
              reinforced.push(matchedExisting);
            }
            continue;
          }

          const newEntry = {
            id: generateId(),
            category,
            text,
            hits: 1,
            session_id: session.id,
            session_title: sessionTitle,
            created_at: now,
            last_seen_at: now,
            manual: false,
          };
          ledger.entries.push(newEntry);
          added.push(newEntry);
        }
      };

      collectCategory(parsed.plot, 'plot');
      collectCategory(parsed.setting, 'setting');
      collectCategory(parsed.pattern, 'pattern');

      if (added.length > 0 || reinforced.length > 0) {
        ledger.entries = trimArchiveToCap(ledger.entries);
        await this.save(character.id);
      }

      return { added, reinforced, skipped: false };
    } catch (err) {
      // Aborted background requests are expected when the user sends a new message quickly
      const isAborted = err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
      if (!isAborted) {
        console.warn('[NoveltyLedger] Extraction failed:', err);
      }
      return { added: [], reinforced: [], aborted: isAborted };
    } finally {
      activeExtractions.delete(lockKey);
    }
  },

  async addManualEntry(characterId, category, rawText) {
    if (!characterId) return null;
    const text = sanitizeEntryText(rawText);
    if (!text) return null;

    await this.loadForCharacter(characterId);
    const ledger = this.getLedger(characterId);
    const cat = VALID_CATEGORIES.has(category) ? category : 'plot';
    const now = new Date().toISOString();

    const duplicate = ledger.entries.find(e => computeJaccardSimilarity(e.text, text) >= 0.9);
    if (duplicate) {
      duplicate.manual = true;
      duplicate.hits = Math.max(duplicate.hits || 1, 1);
      duplicate.last_seen_at = now;
      await this.save(characterId);
      return duplicate;
    }

    const entry = {
      id: generateId(),
      category: cat,
      text,
      hits: 1,
      session_id: null,
      session_title: 'Manual rule',
      created_at: now,
      last_seen_at: now,
      manual: true,
    };
    ledger.entries.unshift(entry);
    ledger.entries = trimArchiveToCap(ledger.entries);
    await this.save(characterId);
    return entry;
  },

  async deleteEntry(characterId, entryId) {
    if (!characterId || !entryId) return;
    await this.loadForCharacter(characterId);
    const ledger = this.getLedger(characterId);
    const before = ledger.entries.length;
    ledger.entries = ledger.entries.filter(e => e.id !== entryId);
    if (ledger.entries.length !== before) {
      await this.save(characterId);
    }
  },

  async clearCharacter(characterId) {
    if (!characterId) return;
    ledgers[characterId] = {
      character_id: characterId,
      updated_at: new Date().toISOString(),
      entries: [],
    };
    await this.save(characterId);
  },

  async compactLedger(characterId, characterName = 'Character') {
    if (!characterId) return { before: 0, after: 0 };
    await this.loadForCharacter(characterId);
    const ledger = this.getLedger(characterId);
    const manualEntries = ledger.entries.filter(e => e.manual);
    const autoEntries = ledger.entries.filter(e => !e.manual);

    if (autoEntries.length < 4) {
      return { before: ledger.entries.length, after: ledger.entries.length };
    }

    const beforeCount = ledger.entries.length;
    const serialized = autoEntries.map(e => ({
      category: e.category,
      text: e.text,
      hits: e.hits || 1,
    }));

    const messages = [
      { role: 'system', content: COMPACT_SYSTEM_PROMPT },
      {
        role: 'user',
        content: `Character: ${characterName}\nEntries to consolidate (${autoEntries.length}):\n${JSON.stringify(serialized)}`,
      },
    ];

    const response = await api.chatCompletion(messages, {
      priority: 'normal',
      reasoning_effort: 'none',
      stripThinking: true,
      temperature: 0.2,
      max_tokens: 1024,
    });

    const parsed = extractJsonFromText(response);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error('Could not parse compacted ledger response');
    }

    const now = new Date().toISOString();
    const compactedAuto = [];
    for (const item of parsed) {
      const text = sanitizeEntryText(item?.text || '');
      if (!text) continue;
      if (compactedAuto.some(e => computeJaccardSimilarity(e.text, text) >= 0.78)) continue;
      compactedAuto.push({
        id: generateId(),
        category: VALID_CATEGORIES.has(item.category) ? item.category : 'plot',
        text,
        hits: Math.max(1, parseInt(item.hits, 10) || 1),
        session_id: null,
        session_title: 'Compacted archive',
        created_at: now,
        last_seen_at: now,
        manual: false,
      });
    }

    if (compactedAuto.length === 0) {
      throw new Error('Compaction returned no valid entries');
    }

    ledger.entries = trimArchiveToCap([...manualEntries, ...compactedAuto]);
    await this.save(characterId);
    return { before: beforeCount, after: ledger.entries.length };
  },

  async save(characterId) {
    const ledger = ledgers[characterId];
    if (!ledger) return;
    ledger.updated_at = new Date().toISOString();
    const serialized = JSON.stringify(ledger);

    try {
      localStorage.setItem(getStorageKey(characterId), serialized);
    } catch (e) {
      console.warn('[NoveltyLedger] localStorage save failed:', e);
    }

    try {
      await invokeTauri('save_novelty_ledger', {
        characterId,
        data: serialized,
      });
    } catch {
      // Fallback already persisted in localStorage
    }

    window.dispatchEvent(new CustomEvent('novelty-ledger-updated', {
      detail: { characterId },
    }));
  },

  removeLocalCacheForCharacter(characterId) {
    if (!characterId) return;
    delete ledgers[characterId];
    try {
      localStorage.removeItem(getStorageKey(characterId));
    } catch { /* ignore */ }
  },

  clearCache() {
    ledgers = {};
  },
};
