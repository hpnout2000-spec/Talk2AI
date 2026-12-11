/* ════════════════════════════════════════════════════════════════════
   GenAI Domain Tool: `chat`
   List sessions, read/search history, switch/create/rename chats,
   send RP messages, read AI comments, and check vibe goals.
   ════════════════════════════════════════════════════════════════════ */

import { characterStore } from '../character-store.js';
import { chatStore } from '../chat-store.js';
import { groupChatStore } from '../group-chat-store.js';
import { settingsStore } from '../settings-store.js';
import { api } from '../api.js';
import { appState } from '../../state.js';
import { buildDoneBadgeHtml } from './registry.js';

function resolveCharacterId(call) {
  if (call.character_id) {
    const byId = characterStore.getById(call.character_id);
    if (byId) return byId.id;
    const byName = characterStore.getAll().find(c => (c.name || '').toLowerCase() === String(call.character_id).trim().toLowerCase());
    if (byName) return byName.id;
    return call.character_id;
  }
  const currentSession = chatStore.getCurrentSession();
  if (currentSession?.character_id) return currentSession.character_id;
  if (appState.currentCharacter?.id) return appState.currentCharacter.id;
  return null;
}

export const chatTool = {
  name: 'chat',
  label: 'Chat',
  description: 'Manage character chat sessions and read or search dialogue history.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && !ctx.isSkillCreatorMode,
  actions: {
    list: {
      summary: 'List all chat sessions for a character (defaults to active character).',
      preamble: 'required_short',
      params: {
        character_id: { type: 'string', description: 'Character ID (optional; defaults to active character).' }
      },
      example: { tool: 'chat', action: 'list', character_id: 'char_abc' }
    },
    read: {
      summary: 'Read messages and summary from the current or specified chat session. Supports keyword filtering (`query`) and pagination (`limit`, `offset`).',
      preamble: 'required_short',
      params: {
        character_id: { type: 'string', description: 'Character ID (optional; defaults to active character).' },
        session_id: { type: 'string', description: '"current" (default), "all", or specific session ID.' },
        query: { type: 'string', description: 'Optional keyword search inside messages of the session.' },
        limit: { type: 'number', description: 'Max recent messages to return (default 35, max 80).' },
        offset: { type: 'number', description: 'Skip this many messages from the end for reading older history (default 0).' }
      },
      example: { tool: 'chat', action: 'read', session_id: 'current', limit: 30 }
    },
    switch: {
      summary: 'Switch active chat to a character (and optional specific session_id; if session_id is omitted, opens the most recent session with that character).',
      preamble: 'required_short',
      params: {
        character_id: { type: 'string', required: true, description: 'Target character ID.' },
        session_id: { type: 'string', description: 'Optional specific session ID (omit to open latest session).' }
      },
      example: { tool: 'chat', action: 'switch', character_id: 'char_abc' }
    },
    create: {
      summary: 'Start a brand new empty chat session with a character.',
      preamble: 'required_short',
      params: {
        character_id: { type: 'string', required: true, description: 'Target character ID.' }
      },
      example: { tool: 'chat', action: 'create', character_id: 'char_abc' }
    },
    rename: {
      summary: 'Rename the current or specified GenAI or character chat session.',
      preamble: 'required_short',
      params: {
        title: { type: 'string', required: true, description: 'New chat title.' },
        chat_id: { type: 'string', description: 'Session ID or "current" (default).' },
        character_id: { type: 'string', description: 'Character ID or "genai" for this assistant chat.' }
      },
      example: { tool: 'chat', action: 'rename', title: 'Tavern Ambush' }
    },
    send: {
      summary: 'Send a roleplay message into the active character or group chat on behalf of the user.',
      preamble: 'required_short',
      params: {
        content: { type: 'string', required: true, description: 'Message text in the target RP chat language.' }
      },
      example: { tool: 'chat', action: 'send', content: 'Hello Lena, ready to head out?' }
    },
    comments: {
      summary: 'Read AI comments recorded in the active chat session.',
      preamble: 'required_short',
      params: {},
      example: { tool: 'chat', action: 'comments' }
    },
    check_goal: {
      summary: 'Evaluate whether a Vibe roleplay goal has been achieved.',
      preamble: 'optional',
      params: {
        goal: { type: 'string', required: true, description: 'Goal description.' },
        context: { type: 'string', required: true, description: 'Recent chat snippet.' }
      },
      example: { tool: 'chat', action: 'check_goal', goal: 'Make Lena smile', context: 'User: Hi! Lena: *smiles*' }
    }
  },

  async execute(call, ctx = {}) {
    const act = call.action;

    // ── LIST or LEGACY get_chat_history without session_id ──────────
    if (act === 'list' || (act === '_legacy_history' && !call.session_id)) {
      ctx.clearOldHistoryTools?.();
      const characterId = resolveCharacterId(call);
      if (!characterId) {
        return { error: 'No character_id provided and no active character chat is open. Search for a character first via character.search.' };
      }
      await chatStore.loadForCharacter(characterId);
      const sessions = chatStore.getSessions(characterId);
      if (!sessions.length) {
        return { mode: 'list', character_id: characterId, sessions: [], note: 'No chat sessions found for this character yet.' };
      }
      return {
        mode: 'list',
        character_id: characterId,
        sessions: sessions.map(s => {
          const firstUser = (s.messages || []).find(m => m.role === 'user' && !m.isBtw);
          let title = s.custom_title;
          if (!title) {
            const rawTitle = firstUser ? (firstUser.content || '').substring(0, 50) : 'New Chat';
            title = rawTitle + (rawTitle.length >= 50 ? '...' : '');
          }
          return {
            id: s.id,
            title,
            date: s.updated_at,
            message_count: (s.messages || []).filter(m => !m.isBtw).length
          };
        })
      };
    }

    // ── READ (replaces both gethistory & get_chat_history(session_id)) ──
    if (act === 'read' || act === '_legacy_history') {
      ctx.clearOldHistoryTools?.();

      // Check if group view is open and reading current context
      const groupViewEl = document.getElementById('group-chat-view-container');
      const isGroupViewOpen = groupViewEl && !groupViewEl.classList.contains('hidden') && groupViewEl.style.display !== 'none';
      const sessionIdParam = String(call.session_id || 'current').trim();
      const isCurrentReq = sessionIdParam.toLowerCase() === 'current';

      if (isGroupViewOpen && isCurrentReq && !call.character_id) {
        const gSession = groupChatStore.getCurrentSession?.();
        if (!gSession || !gSession.messages) {
          return { error: 'No active group chat session found.' };
        }
        const limit = Math.min(Math.max(parseInt(call.limit, 10) || 40, 1), 80);
        const offset = Math.max(parseInt(call.offset, 10) || 0, 0);
        const allMsgs = gSession.messages.filter(m => m.role !== 'system');
        const end = Math.max(0, allMsgs.length - offset);
        const start = Math.max(0, end - limit);
        const sliced = allMsgs.slice(start, end).map(m => {
          const who = m.role === 'user'
            ? (settingsStore.get().user_name || 'User')
            : (characterStore.getById(m.character_id)?.name || 'Character');
          return `${who}: ${m.translated_content || m.content || ''}`;
        });
        return {
          mode: 'history',
          messages_count: allMsgs.length,
          returned: sliced.length,
          has_more_older: start > 0,
          has_summary: !!gSession.summary,
          summary: gSession.summary || null,
          history: sliced.join('\n')
        };
      }

      const characterId = resolveCharacterId(call);
      if (!characterId) {
        return { error: 'No character_id provided and no active character open. Call character.search first.' };
      }

      await chatStore.loadForCharacter(characterId);
      const sessions = chatStore.getSessions(characterId);
      if (!sessions.length) {
        return { error: `No chat sessions found for character "${characterId}".` };
      }

      let targets = [];
      if (sessionIdParam.toUpperCase() === 'ALL') {
        targets = sessions;
      } else if (isCurrentReq) {
        const cur = appState.currentChat || chatStore.getCurrentSession();
        if (cur && cur.character_id === characterId) {
          targets = [cur];
        } else {
          targets = [sessions[0]];
        }
      } else {
        const found = sessions.find(s => s.id === sessionIdParam);
        if (!found) {
          return {
            error: `Session "${sessionIdParam}" not found. Call {"tool":"chat","action":"list","character_id":"${characterId}"} to see valid session IDs.`
          };
        }
        targets = [found];
      }

      const limit = Math.min(Math.max(parseInt(call.limit, 10) || (call.full ? 50 : 35), 1), 80);
      const offset = Math.max(parseInt(call.offset, 10) || 0, 0);
      const queryLower = call.query ? String(call.query).trim().toLowerCase() : '';
      const charName = characterStore.getById(characterId)?.name || 'Character';
      const userName = settingsStore.get().user_name || 'User';

      const formattedMessages = [];
      let totalAvailable = 0;
      let hasMoreOlder = false;
      const primarySummary = targets.length === 1 ? (targets[0].summary || null) : null;

      for (const s of targets) {
        let msgs = (s.messages || []).filter(m => m.role !== 'system' && !m.isBtw);
        if (queryLower) {
          const qTerms = queryLower.split(/\s+/).filter(Boolean);
          msgs = msgs.filter(m => {
            const hay = (m.translated_content || m.content || '').toLowerCase();
            return qTerms.some(t => hay.includes(t));
          });
        }
        totalAvailable += msgs.length;
        const end = Math.max(0, msgs.length - offset);
        const start = Math.max(0, end - limit);
        if (start > 0) hasMoreOlder = true;

        msgs.slice(start, end).forEach((m, idx) => {
          const text = (m.translated_content || m.content || '').trim();
          formattedMessages.push({
            index: start + idx,
            session_id: targets.length > 1 ? s.id : undefined,
            sender: m.role === 'user' ? userName : charName,
            role: m.role,
            content: text.length > 600 ? text.slice(0, 600) + '...' : text
          });
        });
      }

      return {
        mode: 'history',
        character_id: characterId,
        character_name: charName,
        session_count: targets.length,
        messages_count: totalAvailable,
        message_count: formattedMessages.length,
        has_more_older: hasMoreOlder,
        has_summary: !!primarySummary,
        summary: primarySummary,
        query: queryLower || undefined,
        messages: formattedMessages
      };
    }

    // ── SWITCH (auto-resolves latest session if session_id omitted!) ─
    if (act === 'switch') {
      const charId = resolveCharacterId(call);
      const char = charId ? characterStore.getById(charId) : null;
      if (!char) {
        return {
          error: `Character "${call.character_id || ''}" not found. Call {"tool":"character","action":"search","query":"..."} first.`
        };
      }

      let targetChatId = call.session_id || call.chat_id;
      if (!targetChatId) {
        await chatStore.loadForCharacter(char.id);
        const sessions = chatStore.getSessions(char.id);
        if (sessions.length > 0) {
          targetChatId = sessions[0].id;
        } else {
          // No existing session — seamlessly create a new one!
          return await this.execute({ ...call, action: 'create', character_id: char.id }, ctx);
        }
      }

      const switchPromise = new Promise((resolve) => {
        const handler = (e) => {
          if (e.detail?.id === char.id) {
            window.removeEventListener('character-selected', handler);
            resolve();
          }
        };
        window.addEventListener('character-selected', handler);
        setTimeout(() => {
          window.removeEventListener('character-selected', handler);
          resolve();
        }, 8000);
      });

      window.dispatchEvent(new CustomEvent('genai-switch-chat', {
        detail: { chat_id: targetChatId, character_id: char.id }
      }));

      await switchPromise;

      const session = chatStore.getCurrentSession();
      const lastMsg = session?.messages?.filter(m => !m.isBtw).slice(-1)[0];
      return {
        success: true,
        info: `Switched active chat to ${char.name}.`,
        chat_id: targetChatId,
        character_id: char.id,
        character_name: char.name,
        current_context: lastMsg ? `Last message (${lastMsg.role}): ${(lastMsg.content || '').substring(0, 120)}...` : 'Empty chat'
      };
    }

    // ── CREATE ──────────────────────────────────────────────────────
    if (act === 'create') {
      const charId = resolveCharacterId(call);
      const char = charId ? characterStore.getById(charId) : null;
      if (!char) {
        return { error: `Character "${call.character_id || ''}" not found. Call character.search first.` };
      }

      const switchPromise = new Promise((resolve) => {
        const handler = (e) => {
          if (e.detail?.id === char.id) {
            window.removeEventListener('character-selected', handler);
            resolve();
          }
        };
        window.addEventListener('character-selected', handler);
        setTimeout(() => {
          window.removeEventListener('character-selected', handler);
          resolve();
        }, 8000);
      });

      window.dispatchEvent(new CustomEvent('genai-create-new-chat', { detail: { character_id: char.id } }));
      await switchPromise;

      return {
        success: true,
        info: `New chat created with ${char.name}.`,
        character_id: char.id,
        character_name: char.name
      };
    }

    // ── RENAME ──────────────────────────────────────────────────────
    if (act === 'rename') {
      const titleToSet = String(call.title || call.new_title || '').trim();
      if (!titleToSet) return { error: 'Missing "title" parameter for chat.rename.' };

      const chatId = call.chat_id || call.session_id;
      const charId = call.character_id;

      if (ctx.renameGenaiSession) {
        const renamedGenai = ctx.renameGenaiSession(titleToSet, chatId, charId);
        if (renamedGenai) return renamedGenai;
      }

      const targetCharId = charId || appState.currentCharacter?.id;
      const targetChatId = (chatId && chatId !== 'current') ? chatId : appState.currentChat?.id;

      if (targetCharId && targetChatId) {
        window.dispatchEvent(new CustomEvent('genai-rename-chat', {
          detail: { chat_id: targetChatId, character_id: targetCharId, new_title: titleToSet }
        }));
        return { success: true, new_title: titleToSet, info: `Renamed chat to "${titleToSet}".` };
      }
      return { error: 'Target chat not found.' };
    }

    // ── SEND ────────────────────────────────────────────────────────
    if (act === 'send') {
      const content = call.content;
      if (!content) return { error: 'Message "content" is empty.' };

      const groupViewEl = document.getElementById('group-chat-view-container');
      const isGroupViewOpen = groupViewEl && !groupViewEl.classList.contains('hidden');

      if (isGroupViewOpen) {
        const groupId = groupChatStore.getActiveGroupId();
        if (!groupId) return { error: 'Group view is open but no group is active.' };
        window.dispatchEvent(new CustomEvent('genai-send-group-message', { detail: { content } }));
        return { success: true, info: 'Message sent to the active group chat.', sent_content: content };
      }

      if (!appState.currentCharacter) return { error: 'No active character selected.' };

      const responsePromise = new Promise((resolve) => {
        const handler = (e) => {
          window.removeEventListener('genai-chat-response-finished', handler);
          resolve(e.detail?.error ? { error: e.detail.error } : { success: true });
        };
        window.addEventListener('genai-chat-response-finished', handler);
        setTimeout(() => {
          window.removeEventListener('genai-chat-response-finished', handler);
          resolve({ warning: 'Timed out waiting for character response, but message was sent.' });
        }, 120000);
      });

      window.dispatchEvent(new CustomEvent('genai-send-chat-message', { detail: { content } }));
      const res = await responsePromise;
      const session = chatStore.getCurrentSession();
      const lastMsg = session?.messages?.filter(m => !m.isBtw).slice(-1)[0];

      return {
        ...res,
        sent_content: content,
        character_response: lastMsg ? { role: lastMsg.role, content: lastMsg.content } : null
      };
    }

    // ── COMMENTS ────────────────────────────────────────────────────
    if (act === 'comments') {
      const session = chatStore.getCurrentSession();
      if (!session || !session.ai_comments?.length) return { comments: [] };
      return {
        comments: session.ai_comments.map(c => ({
          snippet: c.target_content_snippet,
          comment: c.content,
          time: c.timestamp
        }))
      };
    }

    // ── CHECK_GOAL ──────────────────────────────────────────────────
    if (act === 'check_goal') {
      const { goal, context } = call;
      const evalMsgs = [
        { role: 'system', content: 'You are a goal checker. Given a goal and recent chat context, respond with ONLY "ACHIEVED" or "NOT_ACHIEVED".' },
        { role: 'user', content: `Goal: ${goal}\n\nRecent chat:\n${context}` }
      ];
      const result = await api.chatCompletion(evalMsgs, { max_tokens: 10, temperature: 0 });
      const achieved = result.trim().includes('ACHIEVED') && !result.trim().includes('NOT_ACHIEVED');
      return { goal_achieved: achieved, evaluation: result.trim() };
    }

    return { error: `Unknown action "${act}" for tool "chat". Valid actions: list, read, switch, create, rename, send, comments, check_goal.` };
  },

  formatWorking(call) {
    if (call.action === 'list') return 'Chat · Listing sessions...';
    if (call.action === 'read') return call.query ? `Chat · Searching "${call.query}"...` : 'Chat · Reading history...';
    if (call.action === 'switch') return 'Chat · Switching...';
    if (call.action === 'create') return 'Chat · Starting new chat...';
    if (call.action === 'rename') return 'Chat · Renaming...';
    if (call.action === 'send') return 'Chat · Sending message...';
    if (call.action === 'comments') return 'Chat · Loading comments...';
    return 'Chat · Working...';
  },

  formatBadge(call, result) {
    if (call.action === 'list' || (call.action === '_legacy_history' && result?.mode === 'list')) {
      return buildDoneBadgeHtml(`History · Found ${(result?.sessions || []).length} chats`);
    }
    if (call.action === 'read' || call.action === '_legacy_history') {
      const count = result?.message_count ?? result?.messages_count ?? 0;
      const qNote = call.query ? ` matching "${call.query}"` : '';
      return buildDoneBadgeHtml(`History · Loaded ${count} messages${qNote}`);
    }
    if (call.action === 'switch') return buildDoneBadgeHtml(`Chat · Switched to ${result?.character_name || 'character'}`);
    if (call.action === 'create') return buildDoneBadgeHtml(`Chat · Started with ${result?.character_name || 'character'}`);
    if (call.action === 'rename') return buildDoneBadgeHtml(`Chat · Renamed to "${result?.new_title || call.title || call.new_title || ''}"`);
    if (call.action === 'send') return buildDoneBadgeHtml(`Message · Sent "${(call.content || '').substring(0, 50)}"`);
    if (call.action === 'comments') return buildDoneBadgeHtml(`Comments · Loaded ${(result?.comments || []).length} AI comments`);
    if (call.action === 'check_goal') {
      return buildDoneBadgeHtml(result?.goal_achieved ? 'Goal · Achieved' : 'Goal · Continuing...');
    }
    return buildDoneBadgeHtml(`Chat · ${call.action || 'Done'}`);
  }
};
