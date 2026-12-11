/* ════════════════════════════════════════════════════════════════════
   GenAI Domain Tool: `memory`
   Long-term Smart Context recall/save (cognitive, ZERO preamble)
   + Personal facts database (add_fact, delete_fact, list_facts).
   ════════════════════════════════════════════════════════════════════ */

import { genaiMemoryStore } from '../genai-memory-store.js';
import { genaiEmbeddingsStore } from '../../components/genai-embeddings-store.js';
import { buildDoneBadgeHtml } from './registry.js';

export const memoryTool = {
  name: 'memory',
  label: 'Memory',
  description: 'Recall or save long-term Smart Context chat summaries and manage personal user facts.',
  isEnabled: (ctx) => !ctx.isCharacterCreationMode && !ctx.isSkillCreatorMode,
  actions: {
    recall: {
      summary: 'Search past conversations and summaries in Smart Context long-term memory. MUST emit with ZERO preamble words.',
      preamble: 'forbidden',
      cognitive: 'recalling',
      params: {
        query: { type: 'string', required: true, description: 'Search terms, concepts, or question.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'Optional topic keywords.' }
      },
      example: { tool: 'memory', action: 'recall', query: 'PostgreSQL architecture discussion' }
    },
    save_context: {
      summary: 'Summarize and permanently index the current conversation into Smart Context. MUST emit with ZERO preamble words.',
      preamble: 'forbidden',
      cognitive: 'remembering',
      params: {},
      example: { tool: 'memory', action: 'save_context' }
    },
    add_fact: {
      summary: 'Save a short personal fact or preference about the user.',
      preamble: 'optional',
      fasterAction: true,
      params: {
        content: { type: 'string', required: true, description: 'Concise fact to remember.' }
      },
      example: { tool: 'memory', action: 'add_fact', content: 'User prefers dark UI and concise answers.' }
    },
    delete_fact: {
      summary: 'Delete a saved personal fact by ID.',
      preamble: 'optional',
      params: {
        id: { type: 'string', required: true, description: 'Fact ID.' }
      },
      example: { tool: 'memory', action: 'delete_fact', id: 'mem_12' }
    },
    list_facts: {
      summary: 'Display all stored personal facts to the user in a visual card.',
      preamble: 'optional',
      params: {},
      example: { tool: 'memory', action: 'list_facts' }
    }
  },

  async execute(call, ctx = {}) {
    const act = call.action;

    if (act === 'recall') {
      const query = call.query || '';
      let searchStr = query;
      if (Array.isArray(call.tags) && call.tags.length > 0) {
        searchStr += ' ' + call.tags.join(' ');
      }
      searchStr = searchStr.trim();
      if (!searchStr) return { error: 'Search query is empty.' };

      const genaiSessions = ctx.getGenaiSessions?.() || [];
      const currentGenaiSessionId = ctx.getCurrentGenaiSessionId?.();

      let results = [];
      try {
        results = await genaiEmbeddingsStore.search(searchStr, {
          topK: 6,
          threshold: 0.22,
          maxPerSession: 2,
          excludeSessionId: currentGenaiSessionId
        });
      } catch (embErr) {
        console.warn('Embeddings search error, fallback to keyword matching:', embErr);
      }

      let memories = [];
      if (results && results.length > 0) {
        memories = results.map(r => {
          const pastSession = genaiSessions.find(s => String(s.id) === String(r.session_id));
          return {
            chat_title: pastSession?.title || 'Past Chat',
            date: pastSession?.updated_at ? new Date(pastSession.updated_at).toLocaleDateString() : undefined,
            summary: r.text
          };
        });
      }

      if (memories.length === 0 && genaiSessions.length > 0) {
        const queryTerms = searchStr.toLowerCase().split(/\s+/).filter(w => w.length > 2);
        const otherSessions = genaiSessions.filter(s => String(s.id) !== String(currentGenaiSessionId) && s.summary && !s.smart_context_disabled);
        const matches = [];
        for (const s of otherSessions) {
          const hay = ((s.title || '') + ' ' + (s.summary || '') + ' ' + (s.summary_chunks || []).join(' ')).toLowerCase();
          const matchCount = queryTerms.filter(t => hay.includes(t)).length;
          if (matchCount > 0) matches.push({ session: s, score: matchCount });
        }
        matches.sort((a, b) => b.score - a.score);
        memories = matches.slice(0, 6).map(m => ({
          chat_title: m.session.title || 'Past Chat',
          date: m.session.updated_at ? new Date(m.session.updated_at).toLocaleDateString() : undefined,
          summary: m.session.summary
        }));
      }

      const count = memories.length;
      return {
        success: true,
        query: searchStr,
        count,
        found: count,
        memories,
        message: count > 0 ? `Found ${count} past chat summaries.` : 'No relevant past chat summaries found.'
      };
    }

    if (act === 'save_context') {
      const session = ctx.ensureActiveGenaiSession?.();
      if (!session) return { error: 'No active GenAI session found.' };
      session.smart_context_disabled = false;
      ctx.saveHistory?.();

      const { updateSessionSummaryIfNeeded, renderSmartContextChats } = await import('../../components/genai-smart-context-mgr.js');
      await updateSessionSummaryIfNeeded(session, true);
      renderSmartContextChats();
      if (window.renderRecentChatsList) window.renderRecentChatsList();

      if (!session.summary || !session.summary.trim()) {
        return { error: 'Failed to generate summary for Smart Context.' };
      }
      return {
        success: true,
        session_id: session.id,
        title: session.title || 'Current Chat',
        summary: session.summary
      };
    }

    if (act === 'add_fact') {
      const content = String(call.content || '').trim();
      if (!content) return { error: 'Memory "content" is empty.' };
      const memory = genaiMemoryStore.add(content);
      return { success: true, id: memory.id, content: memory.content };
    }

    if (act === 'delete_fact') {
      const success = genaiMemoryStore.delete(call.id);
      if (!success) return { error: `Memory with id "${call.id}" not found. Call memory.list_facts to check IDs.` };
      return { success: true, id: call.id };
    }

    if (act === 'list_facts') {
      const memories = genaiMemoryStore.getAll();
      return { mode: 'list', count: memories.length, memories };
    }

    return { error: `Unknown action "${act}" for tool "memory". Valid actions: recall, save_context, add_fact, delete_fact, list_facts.` };
  },

  getContinuationHint(call) {
    if (call.action === 'recall') {
      return '\n\nCRITICAL REMINDER: You just retrieved relevant memory summaries from past chats. Review them carefully and naturally incorporate relevant details into your response. Do not mention that you called memory.recall or explain the technical retrieval process; speak naturally and personally.';
    }
    if (call.action === 'save_context') {
      return '\n\nCRITICAL REMINDER: The current session summary has been updated and indexed into Smart Context. Briefly and warmly let the user know what key context was remembered.';
    }
    if (call.action === 'list_facts') {
      return '\n\nCRITICAL: You have already shown your memories in the UI card. Remain silent now by outputting exactly: {"tool":"control","action":"silent"}';
    }
    return '';
  },

  formatWorking(call) {
    if (call.action === 'recall') return 'Memory · Recalling...';
    if (call.action === 'save_context') return 'Memory · Saving context...';
    if (call.action === 'add_fact') return 'Memory · Saving fact...';
    if (call.action === 'delete_fact') return 'Memory · Deleting fact...';
    if (call.action === 'list_facts') return 'Memory · Loading facts...';
    return 'Memory · Working...';
  },

  formatBadge(call, result) {
    if (call.action === 'recall') {
      const count = result?.count ?? result?.found ?? (result?.memories?.length) ?? 0;
      return buildDoneBadgeHtml(`Memories · Recalled ${count} past summaries`);
    }
    if (call.action === 'save_context') return buildDoneBadgeHtml('Smart Context · Saved conversation');
    if (call.action === 'add_fact') return buildDoneBadgeHtml('Memory · Saved');
    if (call.action === 'delete_fact') return buildDoneBadgeHtml('Memory · Deleted');
    if (call.action === 'list_facts') return buildDoneBadgeHtml(`Memory · Showing ${result?.count ?? 0} memories`);
    return buildDoneBadgeHtml('Memory · Done');
  }
};
