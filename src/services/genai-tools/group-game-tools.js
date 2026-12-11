/* ════════════════════════════════════════════════════════════════════
   GenAI Domain Tools: `group` & `game`
   Group chat management and interactive RPG Game Master actions.
   ════════════════════════════════════════════════════════════════════ */

import { groupChatStore } from '../group-chat-store.js';
import { characterStore } from '../character-store.js';
import { gameStore } from '../game-store.js';
import { settingsStore } from '../settings-store.js';
import { buildDoneBadgeHtml } from './registry.js';

export const groupTool = {
  name: 'group',
  label: 'Groups',
  description: 'List, create, switch, manage members, or read history of multi-character group chats. Do NOT switch to a group chat unless explicitly requested.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && !ctx.isSkillCreatorMode,
  actions: {
    list: {
      summary: 'List all group chats (optionally filtered by `query`).',
      preamble: 'required_short',
      params: {
        query: { type: 'string', description: 'Optional filter by group or member name.' }
      },
      example: { tool: 'group', action: 'list' }
    },
    create: {
      summary: 'Create a new group chat with multiple characters.',
      preamble: 'required_short',
      params: {
        name: { type: 'string', required: true, description: 'Group name.' },
        character_ids: { type: 'array', items: { type: 'string' }, required: true, description: 'Array of character IDs.' },
        response_mode: { type: 'string', enum: ['round_robin', 'auto'], description: 'Default "round_robin".' }
      },
      example: { tool: 'group', action: 'create', name: 'Adventure Party', character_ids: ['char_1', 'char_2'], response_mode: 'auto' }
    },
    add_member: {
      summary: 'Add a character to an existing group chat.',
      preamble: 'required_short',
      params: {
        group_id: { type: 'string', required: true, description: 'Group ID.' },
        character_id: { type: 'string', required: true, description: 'Character ID to add.' }
      },
      example: { tool: 'group', action: 'add_member', group_id: 'group_1', character_id: 'char_4' }
    },
    remove_member: {
      summary: 'Remove a character from a group chat.',
      preamble: 'required_short',
      params: {
        group_id: { type: 'string', required: true, description: 'Group ID.' },
        character_id: { type: 'string', required: true, description: 'Character ID to remove.' }
      },
      example: { tool: 'group', action: 'remove_member', group_id: 'group_1', character_id: 'char_4' }
    },
    switch: {
      summary: 'Switch active view to a specific group chat.',
      preamble: 'required_short',
      params: {
        group_id: { type: 'string', required: true, description: 'Group ID.' }
      },
      example: { tool: 'group', action: 'switch', group_id: 'group_1' }
    },
    read: {
      summary: 'List sessions or read recent messages of a group chat.',
      preamble: 'required_short',
      params: {
        group_id: { type: 'string', required: true, description: 'Group ID.' },
        session_id: { type: 'string', description: 'Omit to list sessions, or pass session ID to read messages.' },
        limit: { type: 'number', description: 'Max recent messages (default 40).' }
      },
      example: { tool: 'group', action: 'read', group_id: 'group_1' }
    }
  },

  async execute(call, ctx = {}) {
    const act = call.action;

    if (act === 'list') {
      const q = String(call.query || '').trim().toLowerCase();
      let groups = groupChatStore.getGroups();
      if (q) {
        groups = groups.filter(g => {
          const names = (g.character_ids || []).map(id => characterStore.getById(id)?.name || '').join(' ');
          return `${g.name || ''} ${names}`.toLowerCase().includes(q);
        });
      }
      return {
        count: groups.length,
        groups: groups.map(g => ({
          id: g.id,
          name: g.name,
          response_mode: g.response_mode,
          member_count: (g.character_ids || []).length,
          members: (g.character_ids || []).map(id => ({
            id,
            name: characterStore.getById(id)?.name || id
          }))
        }))
      };
    }

    if (act === 'create') {
      const groupName = call.name;
      const characterIds = call.character_ids;
      if (!groupName) return { error: 'Group "name" is required.' };
      if (!Array.isArray(characterIds) || !characterIds.length) return { error: 'At least one character_id in "character_ids" is required.' };
      const group = await groupChatStore.saveGroup({
        name: groupName,
        character_ids: characterIds,
        response_mode: call.response_mode || 'round_robin'
      });
      window.dispatchEvent(new CustomEvent('group-updated', { detail: { id: group.id } }));
      return { success: true, id: group.id, name: group.name, response_mode: group.response_mode };
    }

    if (act === 'add_member') {
      const { group_id, character_id } = call;
      const group = groupChatStore.getGroupById(group_id);
      if (!group) return { error: `Group "${group_id}" not found. Call group.list first.` };
      const char = characterStore.getById(character_id);
      if (!char) return { error: `Character "${character_id}" not found. Call character.search first.` };
      const ids = [...new Set([...(group.character_ids || []), character_id])];
      await groupChatStore.updateGroupMembers(group_id, ids);
      window.dispatchEvent(new CustomEvent('group-updated', { detail: { id: group_id } }));
      return { success: true, group_id, added: char.name, new_member_count: ids.length };
    }

    if (act === 'remove_member') {
      const { group_id, character_id } = call;
      const group = groupChatStore.getGroupById(group_id);
      if (!group) return { error: `Group "${group_id}" not found.` };
      const char = characterStore.getById(character_id);
      const ids = (group.character_ids || []).filter(id => id !== character_id);
      await groupChatStore.updateGroupMembers(group_id, ids);
      window.dispatchEvent(new CustomEvent('group-updated', { detail: { id: group_id } }));
      return { success: true, group_id, removed: char?.name || character_id, new_member_count: ids.length };
    }

    if (act === 'switch') {
      const { group_id } = call;
      const group = groupChatStore.getGroupById(group_id);
      if (!group) return { error: `Group "${group_id}" not found. Call group.list first.` };

      const switchPromise = new Promise((resolve) => {
        const handler = (e) => {
          if (e.detail?.id === group_id) {
            window.removeEventListener('group-selected', handler);
            resolve();
          }
        };
        window.addEventListener('group-selected', handler);
        setTimeout(() => {
          window.removeEventListener('group-selected', handler);
          resolve();
        }, 8000);
      });

      window.dispatchEvent(new CustomEvent('genai-switch-group', { detail: { group_id } }));
      await switchPromise;
      return { success: true, group_id, group_name: group.name };
    }

    if (act === 'read') {
      ctx.clearOldHistoryTools?.();
      const { group_id, session_id } = call;
      const group = groupChatStore.getGroupById(group_id);
      if (!group) return { error: `Group "${group_id}" not found.` };

      await groupChatStore.loadSessionsForGroup(group_id);
      const sessions = groupChatStore.getSessionsForGroup(group_id);
      if (!sessions.length) return { error: 'No sessions found for this group.' };

      if (!session_id) {
        return {
          mode: 'list',
          group_id,
          group_name: group.name,
          sessions: sessions.map(s => {
            const first = (s.messages || []).find(m => m.role === 'user');
            return {
              id: s.id,
              title: first ? first.content.substring(0, 50) : 'New Chat',
              message_count: (s.messages || []).length,
              updated_at: s.updated_at
            };
          })
        };
      }

      const target = session_id === 'current' ? sessions[0] : sessions.find(s => s.id === session_id);
      if (!target) return { error: `Session "${session_id}" not found.` };

      const limit = Math.min(Math.max(parseInt(call.limit, 10) || 40, 1), 80);
      const messages = (target.messages || []).slice(-limit).map(m => {
        const char = m.role === 'assistant' ? characterStore.getById(m.character_id) : null;
        return {
          role: m.role,
          sender: m.role === 'user' ? (settingsStore.get().user_name || 'User') : (char?.name || 'Unknown'),
          content: m.original_text || m.content || ''
        };
      });

      return { mode: 'history', group_name: group.name, message_count: messages.length, messages };
    }

    return { error: `Unknown action "${act}" for tool "group". Valid actions: list, create, add_member, remove_member, switch, read.` };
  },

  formatWorking(call) {
    if (call.action === 'list') return 'Groups · Listing...';
    if (call.action === 'create') return `Groups · Creating ${call.name || 'group'}...`;
    if (call.action === 'switch') return 'Groups · Switching...';
    return `Groups · ${call.action || 'Working'}...`;
  },

  formatBadge(call, result) {
    if (call.action === 'list') return buildDoneBadgeHtml(`Groups · Found ${result?.count || 0} group${result?.count === 1 ? '' : 's'}`);
    if (call.action === 'create') return buildDoneBadgeHtml(`Groups · Created ${result?.name || call.name}`);
    if (call.action === 'add_member') return buildDoneBadgeHtml(`Groups · Added ${result?.added}`);
    if (call.action === 'remove_member') return buildDoneBadgeHtml(`Groups · Removed ${result?.removed}`);
    if (call.action === 'switch') return buildDoneBadgeHtml(`Groups · Switched to ${result?.group_name}`);
    if (call.action === 'read') {
      if (result?.mode === 'list') return buildDoneBadgeHtml(`History · Found ${(result?.sessions || []).length} group sessions`);
      return buildDoneBadgeHtml(`History · Loaded ${result?.message_count || 0} group messages`);
    }
    return buildDoneBadgeHtml(`Groups · ${call.action}`);
  }
};

export const gameTool = {
  name: 'game',
  label: 'Games',
  description: 'Interact with VibeChatting interactive RPG text-adventure sessions (list, create, switch, inspect state, play a turn, rename).',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && !ctx.isSkillCreatorMode,
  actions: {
    list: {
      summary: 'List all RPG game saves.',
      preamble: 'required_short',
      params: {},
      example: { tool: 'game', action: 'list' }
    },
    create: {
      summary: 'Start a new RPG game with a title.',
      preamble: 'required_short',
      params: {
        title: { type: 'string', required: true, description: 'Game title.' }
      },
      example: { tool: 'game', action: 'create', title: 'Survival Island' }
    },
    switch: {
      summary: 'Switch to an existing RPG game save.',
      preamble: 'required_short',
      params: {
        game_id: { type: 'string', required: true, description: 'Game ID.' }
      },
      example: { tool: 'game', action: 'switch', game_id: 'game_12' }
    },
    state: {
      summary: 'Read active game stats, inventory, chronicle summary, current scene, and valid choices.',
      preamble: 'required_short',
      params: {},
      example: { tool: 'game', action: 'state' }
    },
    act: {
      summary: 'Take a turn in the active RPG game. `choice` must match an available choice or extra action from `game.state`.',
      preamble: 'required_short',
      params: {
        choice: { type: 'string', required: true, description: 'Exact choice text or extra action from game.state.' },
        intent: { type: 'string', required: true, description: 'Detailed narrative intent of what the player does.' }
      },
      example: { tool: 'game', action: 'act', choice: 'Run away', intent: 'Quickly duck into the bushes to evade the troll' }
    },
    rename: {
      summary: 'Rename an RPG game save.',
      preamble: 'required_short',
      params: {
        game_id: { type: 'string', required: true, description: 'Game ID.' },
        new_title: { type: 'string', required: true, description: 'New title.' }
      },
      example: { tool: 'game', action: 'rename', game_id: 'game_12', new_title: 'Dragon Slayer' }
    }
  },

  async execute(call) {
    const act = call.action;

    if (act === 'list') {
      const games = gameStore.getAllGames();
      return {
        count: games.length,
        games: games.map(g => ({ id: g.id, title: g.title, updated_at: g.updated_at }))
      };
    }

    if (act === 'create') {
      if (!call.title) return { error: 'Game "title" is required.' };
      window.dispatchEvent(new CustomEvent('genai-create-game', { detail: { title: call.title } }));
      return { success: true, info: `Created new game: "${call.title}"` };
    }

    if (act === 'switch') {
      const game = gameStore.getAllGames().find(g => g.id === call.game_id);
      if (!game) return { error: `Game "${call.game_id}" not found. Call game.list first.` };
      window.dispatchEvent(new CustomEvent('genai-switch-game', { detail: { game_id: call.game_id } }));
      return { success: true, info: `Switched to game: "${game.title}"`, title: game.title };
    }

    if (act === 'state') {
      const game = gameStore.get();
      if (!game) return { error: 'No active game selected. Switch or create a game first.' };
      return {
        id: game.id,
        title: game.title,
        stats: game.stats,
        summary: game.summary,
        inventory: game.inventory,
        story_prompt: game.story_prompt,
        characters: game.characters,
        current_scene_text: game.currentScene ? game.currentScene.scene_text : 'No active scene',
        current_scene_choices: game.currentScene?.choices || [],
        current_scene_extra_actions: game.currentScene?.extra_actions || [],
        history_count: game.history ? game.history.length : 0
      };
    }

    if (act === 'act') {
      const actionText = call.choice || call.action_text || '';
      const intent = call.intent || '';
      if (!intent || !actionText) {
        return { error: 'Both "choice" and "intent" strings are required for game.act.' };
      }
      const game = gameStore.get();
      if (!game) return { error: 'No active game selected.' };

      if (game.currentScene) {
        const validChoices = game.currentScene.choices?.map(c => c.text) || [];
        if (validChoices.length === 0) validChoices.push('Continue');
        const validExtraActions = game.currentScene.extra_actions || [];
        const allValidActions = [...validChoices, ...validExtraActions];

        const normalizedAction = actionText.trim().toLowerCase();
        const matchedChoice = game.currentScene.choices?.find(c => c.text.trim().toLowerCase() === normalizedAction)
          || (normalizedAction === 'continue' ? { text: 'Continue' } : null);
        const matchedExtraAction = validExtraActions.find(a => a.trim().toLowerCase() === normalizedAction);

        if (!matchedChoice && !matchedExtraAction) {
          return {
            error: `Choice "${actionText}" is not available in the current scene. Valid choices: ${allValidActions.map(a => `"${a}"`).join(', ')}`
          };
        }
      } else {
        return { error: 'The game has not started yet.' };
      }

      const responsePromise = new Promise((resolve) => {
        const handler = (e) => {
          window.removeEventListener('genai-game-response-finished', handler);
          resolve(e.detail?.error ? { error: e.detail.error } : { success: true });
        };
        window.addEventListener('genai-game-response-finished', handler);
        setTimeout(() => {
          window.removeEventListener('genai-game-response-finished', handler);
          resolve({ warning: 'Timed out waiting for game response, but action was dispatched.' });
        }, 120000);
      });

      window.dispatchEvent(new CustomEvent('genai-send-game-action', { detail: { intent, actionText } }));
      const res = await responsePromise;
      const updatedGame = gameStore.get();
      const newSceneText = updatedGame?.currentScene?.scene_text;

      return {
        ...res,
        sent_action: actionText,
        new_scene_summary: newSceneText ? newSceneText.substring(0, 140) + '...' : 'Unknown scene'
      };
    }

    if (act === 'rename') {
      const newTitle = call.new_title || call.title;
      if (!call.game_id || !newTitle) return { error: 'Missing "game_id" or "new_title".' };
      const game = gameStore.getAllGames().find(g => g.id === call.game_id);
      if (!game) return { error: `Game "${call.game_id}" not found.` };
      window.dispatchEvent(new CustomEvent('genai-rename-game', { detail: { game_id: call.game_id, new_title: newTitle } }));
      return { success: true, game_id: call.game_id, new_title: newTitle, info: `Renamed game to "${newTitle}".` };
    }

    return { error: `Unknown action "${act}" for tool "game". Valid actions: list, create, switch, state, act, rename.` };
  },

  formatWorking(call) {
    if (call.action === 'act') return `Games · Acting "${call.choice || ''}"...`;
    return `Games · ${call.action || 'Working'}...`;
  },

  formatBadge(call, result) {
    if (call.action === 'list') return buildDoneBadgeHtml(`Games · Found ${result?.count || 0} games`);
    if (call.action === 'create') return buildDoneBadgeHtml(`Games · Created ${call.title}`);
    if (call.action === 'switch') return buildDoneBadgeHtml(`Games · Switched to ${result?.title || 'game'}`);
    if (call.action === 'state') return buildDoneBadgeHtml('Games · Loaded state');
    if (call.action === 'act') return buildDoneBadgeHtml(`Game Action · "${call.choice || call.action}"`);
    if (call.action === 'rename') return buildDoneBadgeHtml(`Games · Renamed to "${call.new_title || call.title || ''}"`);
    return buildDoneBadgeHtml(`Games · ${call.action}`);
  }
};
