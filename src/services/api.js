/* ════════════════════════════════════════════════════════════════════
   API Service — KoboldCpp / OpenAI-compatible API client
   ════════════════════════════════════════════════════════════════════ */

import { settingsStore } from './settings-store.js';
import { localSyncService } from './local-sync-service.js';
import { appState } from '../state.js';
import { formatTextCompletionPrompt } from '../utils/text-completion-formatter.js';
import { parseThinking } from '../utils/helpers.js';

class RequestQueue {
  constructor() {
    this.queue = [];
    this.currentActive = null;
  }

  async add(fn, onError, options = {}) {
    const isBackground = options.priority === 'background';

    if (!isBackground) {
      // High-priority request!
      // 1. Clear all queued background requests
      this.queue = this.queue.filter(item => {
        if (item.isBackground) {
          // Trigger onError for the cancelled background request so its promise/caller knows it aborted
          if (item.onError) {
            item.onError(new Error('Aborted: high priority request took precedence'));
          }
          item.resolve(); // Resolve the queue promise so we don't have unhandled rejections
          return false;
        }
        return true;
      });

      // 2. Abort active background request if one is running
      if (this.currentActive && this.currentActive.isBackground) {
        console.log('Aborting active background LLM request for high-priority request');
        this.currentActive.abortController.abort();
      }
    }

    const internalAbortController = new AbortController();

    return new Promise((resolve) => {
      const queueItem = {
        fn,
        isBackground,
        abortController: internalAbortController,
        onError,
        resolve
      };

      this.queue.push(queueItem);
      this.process();
    });
  }

  async process() {
    if (this.currentActive || this.queue.length === 0) return;

    const item = this.queue.shift();
    this.currentActive = item;

    try {
      if (item.abortController.signal.aborted) {
        throw new Error('Aborted before starting');
      }

      await item.fn(item.abortController.signal);
      item.resolve();
    } catch (err) {
      if (item.onError) {
        item.onError(err);
      }
      item.resolve();
    } finally {
      this.currentActive = null;
      if (this.queue.length > 0) {
        this.process();
      } else if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('llm-queue-idle'));
      }
    }
  }
}

const llmQueue = new RequestQueue();

/**
 * Preprocess messages for Legacy Jinja Support:
 * If enabled, converts 'system' role messages to 'user' and merges consecutive
 * messages with the same role.
 */
function preprocessMessages(messages, settings) {
  if (!settings?.legacy_jinja_support || !messages || messages.length === 0) {
    return messages;
  }

  // 1. Convert 'system' role to 'user'
  const converted = messages.map(msg => {
    if (msg.role === 'system') {
      return { ...msg, role: 'user' };
    }
    return msg;
  });

  // 2. Merge consecutive messages with the same role
  const merged = [];
  for (const msg of converted) {
    if (merged.length > 0 && merged[merged.length - 1].role === msg.role) {
      const prev = merged[merged.length - 1];
      let newContent = '';

      const getMsgContentString = (content) => {
        if (typeof content === 'string') {
          return content;
        }
        if (Array.isArray(content)) {
          return content.map(part => {
            if (part && part.type === 'text') return part.text || '';
            return '';
          }).join(' ');
        }
        return content ? String(content) : '';
      };

      const prevText = getMsgContentString(prev.content);
      const msgText = getMsgContentString(msg.content);
      
      newContent = prevText + '\n\n' + msgText;

      merged[merged.length - 1] = {
        ...prev,
        content: newContent
      };
    } else {
      merged.push({ ...msg });
    }
  }

  return merged;
}

export function stripThinkingTags(text) {
  if (!text) return '';
  const str = String(text).trim();

  // 1. Strip closed standard thinking blocks across any number of paragraphs
  let clean = str
    .replace(/<\s*think(?:ing)?\s*>[\s\S]*?<\s*\/\s*think(?:ing)?\s*>/gi, '')
    .replace(/<\s*thought\s*>[\s\S]*?<\s*\/\s*thought\s*>/gi, '')
    .replace(/<\s*reasoning\s*>[\s\S]*?<\s*\/\s*reasoning\s*>/gi, '')
    .replace(/\[THINK(?:ING)?\][\s\S]*?\[\/THINK(?:ING)?\]/gi, '')
    .replace(/\[REASONING\][\s\S]*?\[\/REASONING\]/gi, '')
    .replace(/<\|\s*thought\s*\|>[\s\S]*?<\|\s*(?:\/|end_of_|thought_)?(?:thought|think)?\s*\|?>/gi, '')
    .replace(/<\|?\s*channel\s*\|?>?\s*thought[\s\S]*?(?:<channel\|?>|<\|\s*channel\s*\|?>|<\|\s*\/channel\s*\|?>|<\|\s*(?:end_of_thought|thought_end)\s*\|?>|<\|?\s*channel\s*\|?>?\s*(?:final_response|commentary|call))/gi, '')
    .replace(/\[\[THINKING_BLOCK(?:_\d+)?\]\]/gi, '')
    .replace(/\[\[GENAI_TOOL_\d+\]\]/gi, '')
    .replace(/\(Reasoning budget exceeded\)[\s\S]*?(?:<channel\|?>|<\/\s*think>|<\|end_of_thought\|?>|<\|channel\|?>)/gi, '')
    .replace(/<\|[^>]+channel[^>]*\|?>?(?:[a-z_]+)?/gi, '')
    .replace(/<\|?channel\|?>?(?:commentary|call|final_response)?/gi, '')
    .replace(/<channel\|?>/gi, '')
    .replace(/<\/?(?:think|thought|reasoning)(?:ing)?>/gi, '')
    .replace(/<\|?\/?(?:think|thought|reasoning)\|?>/gi, '')
    .replace(/\[\/?(?:THINK(?:ING)?|REASONING)(?:_END)?\]/gi, '')
    .replace(/^(?:final_response|commentary|call)\b\s*/gim, '')
    .trim();

  // Safety fallback: If stripping removed everything (e.g. model response was entirely wrapped in think tags),
  // strip only the tags themselves so content is never destroyed.
  if (!clean && str) {
    clean = str
      .replace(/<\/?(?:think|thought|reasoning)(?:ing)?>/gi, '')
      .replace(/<\|?\/?(?:think|thought|reasoning)\|?>/gi, '')
      .replace(/<\|[^>]+>/gi, '')
      .replace(/\[\[THINKING_BLOCK(?:_\d+)?\]\]/gi, '')
      .trim();
  }

  return clean;
}

export function extractJsonFromText(text) {
  if (!text) return null;
  let clean = stripThinkingTags(text);

  // 2. Extract contents of markdown ```json ... ``` or ``` ... ``` if present
  const markdownMatches = [...clean.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)];
  for (const m of markdownMatches) {
    if (m[1]) {
      try {
        const parsed = JSON.parse(m[1].trim());
        if (parsed) return parsed;
      } catch (e) {
        // try next match
      }
    }
  }

  // 3. Extract all candidate JSON array/object blocks using a parser loop
  const candidates = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;

  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (char === '\\') {
        escape = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === '{' || char === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (char === '}' || char === ']') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          candidates.push(clean.substring(start, i + 1));
          start = -1;
        }
      }
    }
  }

  // Try parsing candidates (reverse order first to get final response if multiple)
  for (let i = candidates.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(candidates[i]);
      if (parsed !== null && parsed !== undefined) return parsed;
    } catch (e) {
      // ignore
    }
  }

  // Fallback: search simple boundary
  const firstBrace = clean.search(/[\{\[]/);
  if (firstBrace !== -1) {
    const isArray = clean[firstBrace] === '[';
    const lastBrace = isArray ? clean.lastIndexOf(']') : clean.lastIndexOf('}');
    if (lastBrace > firstBrace) {
      const fallback = clean.substring(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(fallback);
      } catch (e) {
        // ignore
      }
    }
  }

  console.error("extractJsonFromText failed to find valid JSON in text:", text);
  return null;
}

export function parseLogitBias(input) {
  if (!input) return null;
  if (typeof input === 'object' && !Array.isArray(input)) {
    const res = {};
    for (const [k, v] of Object.entries(input)) {
      const num = Number(v);
      if (!isNaN(num)) {
        const tokens = String(k).trim().split(/\s+/);
        for (const tok of tokens) {
          if (tok) res[tok] = num;
        }
      }
    }
    return Object.keys(res).length > 0 ? res : null;
  }

  if (Array.isArray(input)) {
    const res = {};
    for (const item of input) {
      if (item && typeof item === 'object') {
        const key = item.text ?? item.token ?? item.id;
        const val = Number(item.value ?? item.bias);
        if (key !== undefined && !isNaN(val)) {
          const tokens = String(key).trim().split(/\s+/);
          for (const tok of tokens) {
            if (tok) res[tok] = val;
          }
        }
      }
    }
    return Object.keys(res).length > 0 ? res : null;
  }

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;

    // Check if valid JSON
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        return parseLogitBias(parsed);
      } catch (e) {
        // Fall back to key:value string parsing
      }
    }

    // Key-value parsing (e.g. "68754: -100, 235295 88679: 2")
    const res = {};
    const pairs = trimmed.split(/[,;\n]+/);
    for (const pair of pairs) {
      const parts = pair.split(':');
      if (parts.length === 2) {
        const key = parts[0].trim();
        const val = Number(parts[1].trim());
        if (key && !isNaN(val)) {
          const tokens = key.split(/\s+/);
          for (const tok of tokens) {
            if (tok) res[tok] = val;
          }
        }
      }
    }
    return Object.keys(res).length > 0 ? res : null;
  }

  return null;
}

export const api = {
  /**
   * Check if the API server is reachable
   */
  async checkConnection() {
    const settings = settingsStore.get();
    try {
      if (localSyncService.isClientMode) {
        await localSyncService.relayRequest('/v1/models', { method: 'GET', timeoutSecs: 5 });
        return true;
      }
      const resp = await fetch(`${settings.api_url}/v1/models`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });
      return resp.ok;
    } catch {
      return false;
    }
  },

  /**
   * Get model info
   */
  async getModel() {
    const settings = settingsStore.get();
    try {
      if (localSyncService.isClientMode) {
        const text = await localSyncService.relayRequest('/v1/models', { method: 'GET', timeoutSecs: 5 });
        const data = JSON.parse(text);
        return data.data?.[0]?.id || 'unknown';
      }
      const resp = await fetch(`${settings.api_url}/v1/models`);
      if (resp.ok) {
        const data = await resp.json();
        return data.data?.[0]?.id || 'unknown';
      }
    } catch {
      // ignore
    }
    return null;
  },

  /**
   * Send a chat completion request with streaming
   * @param {Array} messages - Array of {role, content} objects
   * @param {AbortSignal} signal - AbortController signal
   * @param {Function} onChunk - Callback for each text chunk
   * @param {Function} onDone - Callback when generation is complete
   * @param {Function} onError - Callback on error
   */
  async streamChat(messages, signal, onChunk, onDone, onError, options = {}, onThinkingChunk = null) {
    return llmQueue.add(async (internalSignal) => {
      const settings = settingsStore.get();

      // Combine caller's signal and our queue's internal signal
      const combinedController = new AbortController();
      const onAbort = () => {
        combinedController.abort();
      };

      if (signal) {
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener('abort', onAbort);
        }
      }

      if (internalSignal) {
        if (internalSignal.aborted) {
          onAbort();
        } else {
          internalSignal.addEventListener('abort', onAbort);
        }
      }

      let finalMessages = preprocessMessages(messages, settings);
      let clonedMessages = JSON.parse(JSON.stringify(messages));
      const isTool = options.isTool || false;
      const isGenAI = options.isGenAI || false;
      let effort = options.reasoning_effort;
      if (effort === undefined) {
        if (isTool) {
          effort = settings.global_tools_reasoning_effort || (settings.selected_model_type === 'glimmer15' ? 'xhigh' : 'max');
        } else if (isGenAI) {
          effort = settings.genai_reasoning_effort ?? settings.reasoning_effort ?? 'none';
        } else {
          effort = settings.reasoning_effort ?? 'none';
        }
      }
      if (settings.gemma4_support && options.reasoning_effort === undefined && (!effort || effort === 'none')) {
        effort = 'minimal';
      }
      if (settings.selected_model_type === 'glm53') {
        if (!effort || effort === 'none' || effort === 'minimal') {
          effort = (isTool ? settings.global_tools_reasoning_effort : null) || 'max';
        } else if (effort === 'medium') {
          effort = 'high';
        }
      } else if (settings.selected_model_type === 'glimmer15') {
        if (!effort || effort === 'none' || effort === 'minimal') {
          effort = (isTool ? settings.global_tools_reasoning_effort : null) || 'xhigh';
        } else if (effort === 'max') {
          effort = 'xhigh';
        }
      } else if (settings.selected_model_type === 'qwen4') {
        if (!effort || effort === 'minimal' || effort === 'medium') {
          effort = (isTool ? (settings.global_tools_reasoning_effort || 'xhigh') : (effort === 'medium' ? 'high' : 'none'));
        }
      }
      const activePresetId = isGenAI ? (settings.active_genai_generation_preset_id || 'default') : (settings.active_generation_preset_id || 'default');
      const activePreset = (settings.generation_presets || []).find(p => p.id === activePresetId);

      const isThinking = (effort && effort !== 'none') || 
                         (activePreset?.force_reasoning) ||
                         (activePreset?.preset_mode === 'thinking');

      const useThinkingSettings = Boolean(isThinking && activePreset && !activePreset.is_sync && activePreset.thinking_settings);
      const activeSource = useThinkingSettings ? { ...activePreset, ...activePreset.thinking_settings } : (activePreset || {});

      const completionMode = options.completion_mode || activeSource.completion_mode || (isGenAI ? settings.genai_completion_mode : settings.completion_mode) || 'chat_completion';

      let temp = options.temperature ?? activeSource.temperature ?? (isGenAI ? settings.genai_temperature : settings.temperature);
      let topP = options.top_p ?? activeSource.top_p ?? (isGenAI ? settings.genai_top_p : settings.top_p);
      let topK = options.top_k ?? activeSource.top_k ?? (isGenAI ? settings.genai_top_k : settings.top_k);
      let minP = options.min_p ?? activeSource.min_p ?? (isGenAI ? settings.genai_min_p : settings.min_p) ?? 0.05;
      let minPEnabled = options.min_p_enabled ?? activeSource.min_p_enabled ?? (isGenAI ? settings.genai_min_p_enabled : settings.min_p_enabled) ?? true;

      if (settings.qwen35_thinking_support && activePresetId === 'qwen3') {
        const isQwenThinking = effort === 'medium' || effort === 'high';
        const tag = isQwenThinking ? '/think' : '/no_think';
        
        if (finalMessages.length > 0) {
          const lastMsgIndex = finalMessages.length - 1;
          if (finalMessages[lastMsgIndex].role === 'user' || finalMessages[lastMsgIndex].role === 'tool') {
            if (Array.isArray(finalMessages[lastMsgIndex].content)) {
              const textPart = finalMessages[lastMsgIndex].content.find(p => p.type === 'text');
              if (textPart) textPart.text += `\n${tag}`;
              else finalMessages[lastMsgIndex].content.push({ type: 'text', text: `\n${tag}` });
            } else {
              finalMessages[lastMsgIndex].content += `\n${tag}`;
            }
          }
        }
        if (clonedMessages.length > 0) {
          const lastMsgIndex = clonedMessages.length - 1;
          if (clonedMessages[lastMsgIndex].role === 'user' || clonedMessages[lastMsgIndex].role === 'tool') {
            if (Array.isArray(clonedMessages[lastMsgIndex].content)) {
              const textPart = clonedMessages[lastMsgIndex].content.find(p => p.type === 'text');
              if (textPart) textPart.text += `\n${tag}`;
              else clonedMessages[lastMsgIndex].content.push({ type: 'text', text: `\n${tag}` });
            } else {
              clonedMessages[lastMsgIndex].content += `\n${tag}`;
            }
          }
        }

        if (isQwenThinking) {
          temp = options.temperature ?? activeSource.temperature ?? 0.6;
          minP = options.min_p ?? activeSource.min_p ?? 0.0;
          minPEnabled = options.min_p_enabled ?? activeSource.min_p_enabled ?? false;
          topP = options.top_p ?? activeSource.top_p ?? 0.95;
          topK = options.top_k ?? activeSource.top_k ?? 20;
        } else {
          temp = options.temperature ?? activeSource.temperature ?? 0.7;
          minP = options.min_p ?? activeSource.min_p ?? 0.0;
          minPEnabled = options.min_p_enabled ?? activeSource.min_p_enabled ?? false;
          topP = options.top_p ?? activeSource.top_p ?? 0.8;
          topK = options.top_k ?? activeSource.top_k ?? 20;
          
          if (finalMessages.length > 0) {
            const lastMsgIndex = finalMessages.length - 1;
            if (finalMessages[lastMsgIndex].role === 'user' || finalMessages[lastMsgIndex].role === 'tool') {
              finalMessages.push({
                role: 'assistant',
                content: "<think>\n\n</think>\n"
              });
            }
          }
          if (clonedMessages.length > 0) {
            const lastMsgIndex = clonedMessages.length - 1;
            if (clonedMessages[lastMsgIndex].role === 'user' || clonedMessages[lastMsgIndex].role === 'tool') {
              clonedMessages.push({
                role: 'assistant',
                content: "<think>\n\n</think>\n"
              });
              const prefillStr = "<think>\n\n</think>\n";
              if (onChunk) {
                onChunk(prefillStr);
              }
            }
          }
        }
      } else if (settings.qwen35_thinking_support) {
        if (effort === 'high') {
          effort = 'medium';
        }
      } else if (settings.gemma4_support && settings.change_gemma4_thinking_style) {
        if (effort === 'high') {
          effort = 'medium';
          if (finalMessages.length > 0 && (finalMessages[finalMessages.length - 1].role === 'user' || finalMessages[finalMessages.length - 1].role === 'tool')) {
            finalMessages.push({
              role: 'assistant',
              content: "<|channel>thought\nThe user"
            });
            const prefillStr = "<|channel>thought\nThe user";
            if (onChunk) {
              onChunk(prefillStr);
            }
          }
        } else if (effort === 'medium') {
          if (finalMessages.length > 0 && (finalMessages[finalMessages.length - 1].role === 'user' || finalMessages[finalMessages.length - 1].role === 'tool')) {
            finalMessages.push({
              role: 'assistant',
              content: "<|channel>thought\nOkay, let me think really quickly from a first-person perspective."
            });
            const prefillStr = "<|channel>thought\nOkay, let me think really quickly from a first-person perspective.";
            if (onChunk) {
              onChunk(prefillStr);
            }
          }
        }
      }

      const maxTokens = options.max_tokens || activeSource.max_tokens || (isGenAI ? settings.genai_max_tokens : settings.max_tokens);
      const repPenalty = options.rep_penalty ?? activeSource.rep_penalty ?? (isGenAI ? settings.genai_rep_penalty : settings.rep_penalty);
      const presPenalty = options.presence_penalty ?? activeSource.presence_penalty ?? (isGenAI ? settings.genai_presence_penalty : settings.presence_penalty) ?? 0.0;

      const splitTempEnabled = options.split_temp_enabled ?? activeSource.split_temp_enabled ?? (isGenAI ? settings.genai_split_temp_enabled : settings.split_temp_enabled) ?? false;
      const thinkingTemp = options.thinking_temperature ?? activeSource.thinking_temperature ?? (isGenAI ? settings.genai_thinking_temperature : settings.thinking_temperature) ?? 0.9;
      const answerTemp = options.answer_temperature ?? activeSource.answer_temperature ?? (isGenAI ? settings.genai_answer_temperature : settings.answer_temperature) ?? 0.6;
      const useSplitTemp = Boolean(
        splitTempEnabled &&
        options.temperature === undefined &&
        (isThinking || completionMode === 'text_completion' || settings.jinja_adaptive_thinking === false)
      );
      if (useSplitTemp) {
        temp = answerTemp;
      }

      let body;
      if (completionMode === 'text_completion') {
        const instructId = activeSource.active_instruct_template_id || (isGenAI ? settings.genai_active_instruct_template_id : settings.active_instruct_template_id) || 'gemma2';
        const contextId = activeSource.active_context_template_id || (isGenAI ? settings.genai_active_context_template_id : settings.active_context_template_id) || 'gemma2';
        const instructTemplate = (settings.instruct_templates || []).find(t => t.id === instructId) || (settings.instruct_templates || [])[0] || {};
        const contextTemplate = (settings.context_templates || []).find(t => t.id === contextId) || (settings.context_templates || [])[0] || {};

        const formatted = formatTextCompletionPrompt(clonedMessages, contextTemplate, instructTemplate, {
          charName: isGenAI ? (options.charName || 'Assistant') : (options.charName || appState.currentCharacter?.name || 'Assistant'),
          userName: isGenAI ? 'User' : (options.userName || settings.user_name || 'User'),
          charDescription: isGenAI ? (options.charDescription || '') : (options.charDescription || appState.currentCharacter?.description || ''),
          charPersonality: isGenAI ? (options.charPersonality || '') : (options.charPersonality || appState.currentCharacter?.personality || ''),
          scenario: isGenAI ? (options.scenario || '') : (options.scenario || appState.currentCharacter?.scenario || ''),
          persona: isGenAI ? (options.persona || '') : (options.persona || appState.activePersona?.description || ''),
          mesExamples: isGenAI ? (options.mesExamples || '') : (options.mesExamples || appState.currentCharacter?.mes_example || ''),
          systemPrompt: options.systemPrompt || '',
        });

        body = {
          prompt: formatted.prompt,
          stop: formatted.stop,
          stream: true,
          return_progress: true,
          max_tokens: maxTokens,
          temperature: temp,
          top_p: topP,
          top_k: topK,
          repeat_penalty: repPenalty,
          repetition_penalty: repPenalty,
          presence_penalty: presPenalty,
        };
      } else {
        body = {
          messages: finalMessages,
          stream: true,
          return_progress: true,
          max_tokens: maxTokens,
          temperature: temp,
          top_p: topP,
          top_k: topK,
          repeat_penalty: repPenalty,
          repetition_penalty: repPenalty,
          presence_penalty: presPenalty,
        };
        if (Array.isArray(options.tools) && options.tools.length > 0) {
          body.tools = options.tools;
          body.tool_choice = options.tool_choice || 'auto';
        }
      }

      if (options.model) {
        body.model = options.model;
      } else if (settings.model_name) {
        body.model = settings.model_name;
      } else if (settings.selected_model_type === 'glm53') {
        body.model = 'glm-5.3-flash-uncensored';
      }

      const sf = options.smoothing_factor ?? activeSource.smoothing_factor ?? (isGenAI ? settings.genai_smoothing_factor : settings.smoothing_factor) ?? 0;
      if (sf > 0) {
        body.smoothing_factor = sf;
      }

      if (useSplitTemp) {
        body.thinking_temperature = thinkingTemp;
      }
      
      if (minPEnabled) {
        body.min_p = minP;
      }

      const adaptiveTargetEnabled = options.adaptive_target_enabled ?? activeSource.adaptive_target_enabled ?? (isGenAI ? settings.genai_adaptive_target_enabled : settings.adaptive_target_enabled) ?? true;
      if (adaptiveTargetEnabled) {
        body.adaptive_target = options.adaptive_target ?? activeSource.adaptive_target ?? (isGenAI ? settings.genai_adaptive_target : settings.adaptive_target) ?? 0.8;
      }

      const adaptiveDecayEnabled = options.adaptive_decay_enabled ?? activeSource.adaptive_decay_enabled ?? (isGenAI ? settings.genai_adaptive_decay_enabled : settings.adaptive_decay_enabled) ?? true;
      if (adaptiveDecayEnabled) {
        body.adaptive_decay = options.adaptive_decay ?? activeSource.adaptive_decay ?? (isGenAI ? settings.genai_adaptive_decay : settings.adaptive_decay) ?? 0.9;
      }

      const dryEnabled = options.dry_multiplier_enabled ?? activeSource.dry_multiplier_enabled ?? (isGenAI ? settings.genai_dry_multiplier_enabled : settings.dry_multiplier_enabled) ?? false;
      if (dryEnabled) {
        body.dry_multiplier = options.dry_multiplier ?? activeSource.dry_multiplier ?? (isGenAI ? settings.genai_dry_multiplier : settings.dry_multiplier) ?? 0.8;
        body.dry_base = options.dry_base ?? activeSource.dry_base ?? (isGenAI ? settings.genai_dry_base : settings.dry_base) ?? 1.75;
        body.dry_allowed_length = options.dry_allowed_length ?? activeSource.dry_allowed_length ?? (isGenAI ? settings.genai_dry_allowed_length : settings.dry_allowed_length) ?? 2;
        
        let breakers = options.dry_sequence_breakers ?? activeSource.dry_sequence_breakers ?? (isGenAI ? settings.genai_dry_sequence_breakers : settings.dry_sequence_breakers);
        if (typeof breakers === 'string') {
          try {
            breakers = JSON.parse(breakers);
          } catch (e) {
            breakers = ["\n", ":", "\"", "*"];
          }
        }
        body.dry_sequence_breakers = Array.isArray(breakers) ? breakers : ["\n", ":", "\"", "*"];
      }

      // Sampler Order
      const samplerOrderEnabled = options.sampler_order_enabled ?? activeSource.sampler_order_enabled ?? (isGenAI ? settings.genai_sampler_order_enabled : settings.sampler_order_enabled);
      if (samplerOrderEnabled) {
        let order = options.sampler_order ?? activeSource.sampler_order ?? (isGenAI ? settings.genai_sampler_order : settings.sampler_order);
        if (typeof order === 'string') {
          try {
            order = JSON.parse(order);
          } catch (e) {
            order = [6, 0, 1, 3, 4, 2, 5];
          }
        }
        const parsedOrder = Array.isArray(order) ? order : [6, 0, 1, 3, 4, 2, 5];
        body.sampler_order = parsedOrder;
        body.samplers = parsedOrder;
      }

      // Extended samplers
      const getSamplerOpt = (key, defaultVal = null) => {
        const isEnabled = options[`${key}_enabled`] ?? activeSource[`${key}_enabled`] ?? (isGenAI ? settings[`genai_${key}_enabled`] : settings[`${key}_enabled`]);
        if (isEnabled) {
          return options[key] ?? activeSource[key] ?? (isGenAI ? settings[`genai_${key}`] : settings[key]) ?? defaultVal;
        }
        return null;
      };

      const typicalP = getSamplerOpt('typical_p');
      if (typicalP !== null) { body.typical_p = typicalP; body.typical = typicalP; }
      const freqPen = getSamplerOpt('frequency_penalty');
      if (freqPen !== null) body.frequency_penalty = freqPen;
      const topA = getSamplerOpt('top_a');
      if (topA !== null) body.top_a = topA;
      const tfs = getSamplerOpt('tfs');
      if (tfs !== null) body.tfs = tfs;

      const mirostatEnabled = options.mirostat_enabled ?? activeSource.mirostat_enabled ?? (isGenAI ? settings.genai_mirostat_enabled : settings.mirostat_enabled);
      if (mirostatEnabled) {
        body.mirostat_mode = options.mirostat_mode ?? activeSource.mirostat_mode ?? (isGenAI ? settings.genai_mirostat_mode : settings.mirostat_mode) ?? 0;
        body.mirostat_tau = options.mirostat_tau ?? activeSource.mirostat_tau ?? (isGenAI ? settings.genai_mirostat_tau : settings.mirostat_tau) ?? 5.0;
        body.mirostat_eta = options.mirostat_eta ?? activeSource.mirostat_eta ?? (isGenAI ? settings.genai_mirostat_eta : settings.mirostat_eta) ?? 0.1;
      }
      const xtcEnabled = options.xtc_enabled ?? activeSource.xtc_enabled ?? (isGenAI ? settings.genai_xtc_enabled : settings.xtc_enabled);
      if (xtcEnabled) {
        body.xtc_threshold = options.xtc_threshold ?? activeSource.xtc_threshold ?? (isGenAI ? settings.genai_xtc_threshold : settings.xtc_threshold) ?? 0.1;
        body.xtc_probability = options.xtc_probability ?? activeSource.xtc_probability ?? (isGenAI ? settings.genai_xtc_probability : settings.xtc_probability) ?? 0.0;
      }
      const dynatempEnabled = options.dynatemp_enabled ?? activeSource.dynatemp_enabled ?? (isGenAI ? settings.genai_dynatemp_enabled : settings.dynatemp_enabled);
      if (dynatempEnabled) {
        const dynaRange = options.dynatemp_range ?? activeSource.dynatemp_range ?? (isGenAI ? settings.genai_dynatemp_range : settings.dynatemp_range) ?? 0.0;
        let dynaMin = options.dynatemp_min ?? activeSource.dynatemp_min ?? (isGenAI ? settings.genai_dynatemp_min : settings.dynatemp_min);
        let dynaMax = options.dynatemp_max ?? activeSource.dynatemp_max ?? (isGenAI ? settings.genai_dynatemp_max : settings.dynatemp_max);
        if (!(typeof dynaMin === 'number' && typeof dynaMax === 'number' && dynaMin <= dynaMax) || (dynaMin === dynaMax && dynaRange > 0)) {
          dynaMin = Math.max(0, temp - dynaRange);
          dynaMax = Math.max(0, temp + dynaRange);
        }
        body.dynatemp_range = dynaRange;
        body.dynatemp_min = dynaMin;
        body.dynatemp_max = dynaMax;
        body.dynatemp_exponent = options.dynatemp_exponent ?? activeSource.dynatemp_exponent ?? (isGenAI ? settings.genai_dynatemp_exponent : settings.dynatemp_exponent) ?? 1.0;
      }
      const topNSigma = getSamplerOpt('top_n_sigma');
      if (topNSigma !== null) { body.top_n_sigma = topNSigma; body.nsigma = topNSigma; }
      const repPenRangeEnabled = options.rep_pen_range_enabled ?? activeSource.rep_pen_range_enabled ?? (isGenAI ? settings.genai_rep_pen_range_enabled : settings.rep_pen_range_enabled);
      if (repPenRangeEnabled) {
        const repPenRangeVal = options.rep_pen_range ?? activeSource.rep_pen_range ?? (isGenAI ? settings.genai_rep_pen_range : settings.rep_pen_range) ?? 0;
        body.rep_pen_range = repPenRangeVal;
        body.rep_pen_slope = options.rep_pen_slope ?? activeSource.rep_pen_slope ?? (isGenAI ? settings.genai_rep_pen_slope : settings.rep_pen_slope) ?? 1.0;
        if (repPenRangeVal > 0) {
          body.penalty_last_n = Math.min(4096, Math.max(0, Math.round(repPenRangeVal)));
        }
      }
      const minTokens = getSamplerOpt('min_tokens');
      if (minTokens !== null) body.min_tokens = minTokens;
      const cfgEnabled = options.guidance_scale_enabled ?? activeSource.guidance_scale_enabled ?? (isGenAI ? settings.genai_guidance_scale_enabled : settings.guidance_scale_enabled);
      if (cfgEnabled) {
        body.guidance_scale = options.guidance_scale ?? activeSource.guidance_scale ?? (isGenAI ? settings.genai_guidance_scale : settings.guidance_scale) ?? 1.0;
        const negPrompt = options.negative_prompt ?? activeSource.negative_prompt ?? (isGenAI ? settings.genai_negative_prompt : settings.negative_prompt);
        if (negPrompt) body.negative_prompt = negPrompt;
      }
      const ignoreEos = options.ignore_eos ?? activeSource.ignore_eos ?? (isGenAI ? settings.genai_ignore_eos : settings.ignore_eos);
      if (ignoreEos) { body.ignore_eos = true; body.ban_eos_token = true; }
      const bannedStrings = options.banned_strings ?? activeSource.banned_strings ?? (isGenAI ? settings.genai_banned_strings : settings.banned_strings);
      if (bannedStrings) {
        body.banned_strings = typeof bannedStrings === 'string' ? bannedStrings.split(',').map(s => s.trim()).filter(Boolean) : bannedStrings;
      }
      const logitBiasEnabled = options.logit_bias_enabled ?? activeSource.logit_bias_enabled ?? (isGenAI ? settings.genai_logit_bias_enabled : settings.logit_bias_enabled);
      if (logitBiasEnabled) {
        const rawBias = options.logit_bias ?? activeSource.logit_bias ?? (isGenAI ? settings.genai_logit_bias : settings.logit_bias);
        const parsedBias = parseLogitBias(rawBias);
        if (parsedBias) {
          body.logit_bias = parsedBias;
        }
      }

      const isGlm53 = settings.selected_model_type === 'glm53';
      const isGlimmer15 = settings.selected_model_type === 'glimmer15';
      const isQwen4 = settings.selected_model_type === 'qwen4';
      const wireEffort = (isQwen4 && effort === 'none') ? 'off' : effort;

      // Add reasoning_effort parameter (KoboldCpp parameter for thinking budget)
      if (wireEffort) {
        body.reasoning_effort = wireEffort;
      }
      if (options.thinking_budget !== undefined) {
        body.thinking_budget = options.thinking_budget;
      }

      if (settings.jinja_adaptive_thinking ?? true) {
        if (isQwen4) {
          const qwenThinkingEnabled = !options.isContinuation && !!(effort && effort !== 'none');
          body.chat_template_kwargs = qwenThinkingEnabled
            ? { enable_thinking: true }
            : {}; // When disabled, send reasoning_effort="off" only (no enable_thinking:false)
          // Keep object empty-safe: omit chat_template_kwargs entirely when disabled to avoid conflicts.
          if (!qwenThinkingEnabled) {
            delete body.chat_template_kwargs;
          }
        } else {
          const alwaysThinking = isGlm53 || isGlimmer15;
          const clearThinking = isGlm53
            ? (settings.glm53_clear_thinking !== false)
            : !(settings.preserve_thinking ?? settings.genai_preserve_thinking);
          body.chat_template_kwargs = {
            enable_thinking: options.isContinuation ? false : (alwaysThinking ? true : !!(effort && effort !== 'none')),
            ...(alwaysThinking ? { clear_thinking: options.isContinuation ? false : clearThinking } : {})
          };
        }
      }

      try {
        if (combinedController.signal.aborted) {
          onDone();
          return;
        }

        const endpointPath = completionMode === 'text_completion' ? '/v1/completions' : '/v1/chat/completions';
        const effectiveUrl = localSyncService.isClientMode
          ? localSyncService.getRelayUrl(endpointPath)
          : `${settings.api_url}${endpointPath}`;

        if (localSyncService.isClientMode) {
          const invoke = window.__TAURI_INTERNALS__?.invoke;
          if (!invoke) {
            onError(new Error('Tauri invoke not available in client mode'));
            return;
          }

          const eventId = 'relay_' + Date.now() + '_' + Math.floor(Math.random() * 1000000);
          let unlisten = null;
          let doneUnlisten = null;
          let buffer = '';
          let lastFinishReason = null;
          const accumulatedToolCalls = [];

          const mergeToolCallDeltas = (deltas) => {
            if (!Array.isArray(deltas)) return;
            for (const tc of deltas) {
              const idx = typeof tc.index === 'number' ? tc.index : accumulatedToolCalls.length;
              if (!accumulatedToolCalls[idx]) {
                accumulatedToolCalls[idx] = {
                  id: tc.id || `call_${Date.now()}_${idx}`,
                  type: tc.type || 'function',
                  function: { name: '', arguments: '' }
                };
              }
              const slot = accumulatedToolCalls[idx];
              if (tc.id) slot.id = tc.id;
              if (tc.function?.name) {
                if (!slot.function.name) slot.function.name = tc.function.name;
                else if (tc.function.name !== slot.function.name) slot.function.name += tc.function.name;
              }
              if (tc.function?.arguments) {
                slot.function.arguments += typeof tc.function.arguments === 'string'
                  ? tc.function.arguments
                  : JSON.stringify(tc.function.arguments);
              }
            }
            if (options.onToolCallDelta) options.onToolCallDelta(accumulatedToolCalls.filter(Boolean));
          };

          if (window.__TAURI__ && window.__TAURI__.event) {
            unlisten = await window.__TAURI__.event.listen(`relay-chunk-${eventId}`, (event) => {
              const text = event.payload;
              buffer += text;
              const lines = buffer.split('\n');
              buffer = lines.pop();

              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || !trimmed.startsWith('data: ')) continue;

                const data = trimmed.slice(6);
                if (data === '[DONE]') {
                  continue;
                }

                try {
                  const parsed = JSON.parse(data);
                  const promptProgress = parsed.prompt_progress || parsed.progress || parsed.choices?.[0]?.prompt_progress;
                  if (promptProgress && options.onPromptProgress) {
                    options.onPromptProgress(promptProgress);
                  }
                  const choice = parsed.choices?.[0];
                  if (choice?.finish_reason) {
                    lastFinishReason = choice.finish_reason;
                  }
                  const tcDeltas = choice?.delta?.tool_calls || choice?.message?.tool_calls;
                  if (tcDeltas) {
                    mergeToolCallDeltas(tcDeltas);
                  }
                  const textChunk = choice?.text !== undefined ? choice.text : (choice?.delta?.content !== undefined ? choice.delta.content : null);
                  const reasoningChunk = choice?.delta?.reasoning_content || choice?.reasoning_content;

                  if (reasoningChunk && onThinkingChunk) {
                    onThinkingChunk(reasoningChunk);
                  }
                  if (textChunk) {
                    onChunk(textChunk);
                  }
                } catch {
                  // Skip malformed JSON
                }
              }
            });
          }

          if (window.__TAURI__ && window.__TAURI__.event) {
            doneUnlisten = await window.__TAURI__.event.listen(`relay-done-${eventId}`, () => {
              if (unlisten) unlisten();
              if (doneUnlisten) doneUnlisten();
              const finalToolCalls = accumulatedToolCalls.filter(Boolean);
              onDone({ finish_reason: lastFinishReason, tool_calls: finalToolCalls.length > 0 ? finalToolCalls : undefined });
            });
          }

          const handleAbort = () => {
            invoke('cancel_client_relay', { eventId }).catch(() => {});
            if (unlisten) unlisten();
            if (doneUnlisten) doneUnlisten();
          };

          combinedController.signal.addEventListener('abort', handleAbort);

          try {
            await invoke('client_relay_stream', {
              url: effectiveUrl,
              body: JSON.stringify(body),
              eventId,
              headers: localSyncService.getSyncHeaders(),
            });
          } catch (err) {
            if (!combinedController.signal.aborted) {
              onError(new Error(err));
            }
          } finally {
            combinedController.signal.removeEventListener('abort', handleAbort);
            if (unlisten) unlisten();
            if (doneUnlisten) doneUnlisten();
          }
          return;
        }

        let resp = await fetch(effectiveUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: combinedController.signal,
        });

        if (!resp.ok) {
          const errText = await resp.text();
          // Graceful fallback if backend doesn't support OpenAI native `tools` parameter
          if (body.tools && (resp.status === 400 || resp.status === 422 || resp.status === 500) && /tool|jinja|function|unsupported|schema/i.test(errText)) {
            console.warn('[API] Backend rejected native `tools`, retrying without `tools` payload:', errText.slice(0, 200));
            delete body.tools;
            delete body.tool_choice;
            const retryResp = await fetch(effectiveUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
              signal: combinedController.signal,
            });
            if (retryResp.ok) {
              resp = retryResp;
            } else {
              const retryErrText = await retryResp.text();
              onError(new Error(`API error ${retryResp.status}: ${retryErrText}`));
              return;
            }
          } else {
            const contextMatch = errText.match(/maximum context length is (\d+) tokens;\s*prompt \((\d+) tokens\)/i);
            if (contextMatch && body.max_tokens) {
              const serverMaxContext = parseInt(contextMatch[1], 10);
              const serverPromptTokens = parseInt(contextMatch[2], 10);
              const safeMaxTokens = Math.max(128, serverMaxContext - serverPromptTokens - 32);
              if (safeMaxTokens < body.max_tokens) {
                console.warn(`[API] Retrying with clamped max_tokens (${safeMaxTokens}) due to context limit (${serverMaxContext})`);
                body.max_tokens = safeMaxTokens;
                const retryResp = await fetch(effectiveUrl, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(body),
                  signal: combinedController.signal,
                });
                if (retryResp.ok) {
                  resp = retryResp;
                } else {
                  const retryErrText = await retryResp.text();
                  onError(new Error(`API error ${retryResp.status}: ${retryErrText}`));
                  return;
                }
              } else {
                onError(new Error(`API error ${resp.status}: ${errText}`));
                return;
              }
            } else {
              onError(new Error(`API error ${resp.status}: ${errText}`));
              return;
            }
          }
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let lastFinishReason = null;
        const accumulatedToolCalls = [];

        const mergeToolCallDeltas = (deltas) => {
          if (!Array.isArray(deltas)) return;
          for (const tc of deltas) {
            const idx = typeof tc.index === 'number' ? tc.index : accumulatedToolCalls.length;
            if (!accumulatedToolCalls[idx]) {
              accumulatedToolCalls[idx] = {
                id: tc.id || `call_${Date.now()}_${idx}`,
                type: tc.type || 'function',
                function: { name: '', arguments: '' }
              };
            }
            const slot = accumulatedToolCalls[idx];
            if (tc.id) slot.id = tc.id;
            if (tc.function?.name) {
              if (!slot.function.name) slot.function.name = tc.function.name;
              else if (tc.function.name !== slot.function.name) slot.function.name += tc.function.name;
            }
            if (tc.function?.arguments) {
              slot.function.arguments += typeof tc.function.arguments === 'string'
                ? tc.function.arguments
                : JSON.stringify(tc.function.arguments);
            }
          }
          if (options.onToolCallDelta) options.onToolCallDelta(accumulatedToolCalls.filter(Boolean));
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop();

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || !trimmed.startsWith('data: ')) continue;

            const data = trimmed.slice(6);
            if (data === '[DONE]') {
              const finalToolCalls = accumulatedToolCalls.filter(Boolean);
              onDone({ finish_reason: lastFinishReason, tool_calls: finalToolCalls.length > 0 ? finalToolCalls : undefined });
              return;
            }

            try {
              const parsed = JSON.parse(data);
              const promptProgress = parsed.prompt_progress || parsed.progress || parsed.choices?.[0]?.prompt_progress;
              if (promptProgress && options.onPromptProgress) {
                options.onPromptProgress(promptProgress);
              }
              const choice = parsed.choices?.[0];
              if (choice?.finish_reason) {
                lastFinishReason = choice.finish_reason;
              }
              const tcDeltas = choice?.delta?.tool_calls || choice?.message?.tool_calls;
              if (tcDeltas) {
                mergeToolCallDeltas(tcDeltas);
              }
              const textChunk = choice?.text !== undefined ? choice.text : (choice?.delta?.content !== undefined ? choice.delta.content : null);
              const reasoningChunk = choice?.delta?.reasoning_content || choice?.reasoning_content;

              if (reasoningChunk && onThinkingChunk) {
                onThinkingChunk(reasoningChunk);
              }
              if (textChunk) {
                onChunk(textChunk);
              }
            } catch {
              // Skip malformed JSON
            }
          }
        }

        const finalToolCalls = accumulatedToolCalls.filter(Boolean);
        onDone({ finish_reason: lastFinishReason, tool_calls: finalToolCalls.length > 0 ? finalToolCalls : undefined });
      } catch (err) {
        if (err.name === 'AbortError' || combinedController.signal.aborted) {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          onError(abortErr);
        } else {
          onError(err);
        }
      } finally {
        // Clean up listeners
        if (signal) signal.removeEventListener('abort', onAbort);
        if (internalSignal) internalSignal.removeEventListener('abort', onAbort);
      }
    }, onError, options);
  },

  /**
   * Non-streaming chat completion (used for memory extraction)
   * @param {Array} messages
   * @returns {string} The assistant's response
   */
  async chatCompletion(messages, options = {}) {
    const signal = options.signal;
    
    // Fail immediately if already aborted
    if (signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }

    return new Promise((resolve, reject) => {
      let fullResponse = '';
      let thinkingResponse = '';
      this.streamChat(
        messages,
        signal,
        (chunk) => { fullResponse += chunk; },
        () => {
          let result = '';
          if (!fullResponse.trim() && thinkingResponse.trim()) {
            result = thinkingResponse;
          } else {
            result = fullResponse;
          }
          if (options.reasoning_effort === 'none' || options.stripThinking) {
            result = stripThinkingTags(result);
          }
          resolve(result);
        },
        (err) => reject(err),
        options,
        (thinkChunk) => { thinkingResponse += thinkChunk; }
      );
    });
  },


  /**
   * Translate text to a target language
   * @param {string} text
   * @param {string} targetLang
   * @returns {Promise<string>}
   */
  async translate(text, targetLang = 'Russian') {
    const messages = [
      {
        role: 'system',
        content: `Translate the following text to ${targetLang}. Return ONLY the translation, no explanations, no original text, and no quotes. Keep any Markdown formatting (italics, bold, etc.) as is.`,
      },
      { role: 'user', content: text },
    ];
    try {
      return await this.chatCompletion(messages, { temperature: 0.1, max_tokens: 2048 });
    } catch (err) {
      console.warn('Translation failed:', err);
      return text; // Return original text on failure
    }
  },

  /**
   * Stream translation of text to a target language
   * @param {string} text
   * @param {string} targetLang
   * @param {Function} onChunk
   * @param {Function} onDone
   * @param {Function} onError
   */
  async streamTranslate(text, targetLang, onChunk, onDone, onError, signal = null) {
    const messages = [
      {
        role: 'system',
        content: `Translate the following text to ${targetLang}. Return ONLY the translation, no explanations, no original text, and no quotes. Keep any Markdown formatting (italics, bold, etc.) as is.`,
      },
      { role: 'user', content: text },
    ];
    await this.streamChat(messages, signal || new AbortController().signal, onChunk, onDone, onError);
  },

  /**
   * Generates a new game scene in JSON format for the Interactive Game Mode
   */
  async generateGameScene(currentStats, previousSceneText, playerAction, prompt, noteToGM = '', gameSummary = '', remainingHistory = [], onChunk = null, language = 'English', storyPrompt = '', existingCharacters = [], options = {}) {
    const settings = settingsStore.get();
    const customPrompt = settings.game_system_prompt || "You are a Game Master in an interactive text RPG.";
    let lengthPrompt = "";
    if (settings.game_response_length === 'short') {
      lengthPrompt = "Keep the scene_text brief and compact, limited to a single short paragraph.";
    } else if (settings.game_response_length === 'long') {
      lengthPrompt = "Write a rich, detailed, and highly atmospheric scene_text containing 3 to 4 immersive paragraphs.";
    } else {
      lengthPrompt = "Write a moderately detailed scene_text containing 1 to 2 paragraphs.";
    }

    let historyContext = "";
    if (gameSummary) {
      historyContext += `SUMMARY OF PREVIOUS ADVENTURE:\n${gameSummary}\n\n`;
    }

    if (remainingHistory && remainingHistory.length > 0) {
      historyContext += `DETAILED RECENT ADVENTURE HISTORY:\n`;
      remainingHistory.forEach((scene, i) => {
        historyContext += `Scene ${i+1}:\n${scene.scene_text}\n`;
        if (scene.player_action) {
          historyContext += `Player Action: ${scene.player_action}\n`;
        }
        if (scene.player_note) {
          historyContext += `Player Note to GM: ${scene.player_note}\n`;
        }
        historyContext += `\n`;
      });
    }

    const storyPremiseBlock = storyPrompt ? `\nSTORY PREMISE:\n${storyPrompt}\n` : '';

    let existingCharsBlock = '';
    if (existingCharacters && existingCharacters.length > 0) {
      existingCharsBlock = `\nKNOWN CHARACTERS:\n${existingCharacters.map(c => {
        let block = `- ${c.name}: ${c.short_description || 'No description yet'}`;
        if (c.system_prompt) {
          block += `\n  Behavioral Directive/Prompt: ${c.system_prompt}`;
        }
        return block;
      }).join('\n')}\n`;
    }

    const systemPrompt = `${customPrompt}
${storyPremiseBlock}
You must return your response ONLY as a valid JSON object. Do not include any explanations, greetings, or markdown code blocks outside the JSON.
${lengthPrompt}
You MUST write the entire generated RPG content (including "scene_text", all items inside "text_states" array, all labels inside "extra_actions" array, and all choices button texts inside "choices" array) strictly and exclusively in the ${language} language. All user-visible narrative text and controls MUST be fully in ${language}.

    IMPORTANT: When referring to named characters (NPCs) in scene_text, you MUST wrap their name with the {{char:Name}} tag. For example: "{{char:Lena}} looked at you." To display a different text (like a pronoun or alias), use {{char:Name|alias}}. For example: "{{char:Lena|She}} looked at you." or "{{char:Guard|The tall man}} stood there." This applies to ALL character names and meaningful references in the scene_text ONLY. Do NOT use the {{char:}} syntax inside choices, actions, text_states, or extra_actions. Write character names normally there. Do NOT use {{char:}} for the player character.
${existingCharsBlock}

The user currently has these stats:
${JSON.stringify(currentStats)}

${historyContext ? `--- ADVENTURE CONTEXT ---
${historyContext}
------------------------\n` : ''}
${previousSceneText ? `The previous scene was:
"${previousSceneText}"

The player decided to:
"${playerAction}"` : `The initial starting scenario is:
"${prompt || 'The game is just starting.'}"`}
${noteToGM ? `\nNOTE FROM THE PLAYER TO THE GAME MASTER:\n"${noteToGM}"\nYou MUST incorporate this request or guidance into the next scene.` : ''}

Generate the next scene. Your JSON must strictly follow this schema:
{
  "scene_text": "Detailed and atmospheric description of what happens next. Use {{char:Name}} for character references.",
  "stats_changes": {
    "hp": 0, // change in hp, negative for damage
    "stress": 0, // change in stress
    "lust": 0,
    "money": 0
  },
  "text_states": [
    {"text": "Brief textual status condition like: Hunger, Pain in arm, Euphoria, etc.", "color": "red|white|green"}
  ],
  "extra_actions": [
    "Short visual physical actions player can perform under textual states (e.g. smile, pinch, scratch, stroke)"
  ],
  "choices": [
     {"id": "action1", "text": "Short label for button 1", "prompt_intent": "What the player tries to do in detail"},
     {"id": "action2", "text": "Short label for button 2", "prompt_intent": "What the player tries to do in detail"}
  ]
}`;

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: "Generate the next scene in JSON." }
    ];

    return new Promise((resolve, reject) => {
      let fullResponse = '';
      const chatOptions = { ...options };
      if (chatOptions.reasoning_effort === undefined && settings.reasoning_effort) {
        chatOptions.reasoning_effort = settings.reasoning_effort;
      }
      this.streamChat(
        messages,
        null, // signal
        (chunk) => {
          fullResponse += chunk;
          if (onChunk) {
            onChunk(fullResponse);
          }
        },
        () => {
          try {
            const parsed = extractJsonFromText(fullResponse);
            if (parsed) {
              resolve(parsed);
            } else {
              reject(new Error("Failed to parse game scene JSON"));
            }
          } catch (err) {
            console.error('Failed to parse final JSON from game scene stream:', err, fullResponse);
            reject(err);
          }
        },
        (err) => reject(err),
        chatOptions
      );
    });
  },

  /**
   * Extracts and updates game characters from the latest scene (separate API call after scene generation)
   * Returns an array of character objects: [{ name, short_description }]
   */
  async updateGameCharacters(sceneText, existingCharacters = [], gameSummary = '', language = 'English', options = {}) {
    let existingCharsBlock = '';
    if (existingCharacters && existingCharacters.length > 0) {
      existingCharsBlock = `\nCurrently known characters:\n${existingCharacters.map(c => `- ${c.name}: ${c.short_description || 'No description'}`).join('\n')}\n`;
    }

    const systemPrompt = `You are an expert RPG Character Tracker. Analyze the latest scene text and identify ALL characters (NPCs) that appear or are mentioned.
${existingCharsBlock}
For each character (new or existing), provide:
- "name": The character's name or identifier (e.g. "Лена", "Guard", "Старик у ворот")
- "short_description": A concise description (20-40 words) of the character based on what is known so far. Write in ${language}.

Return ONLY a valid JSON array. Do NOT include the player character. Include both new and existing characters that appear in this scene (update their descriptions if something new was learned about them).
If no characters appear, return an empty array [].
Do not include any formatting, markdown code blocks, or greetings. Just the clean JSON array.

Example response:
[{"name": "Лена", "short_description": "Молодая женщина с рыжими волосами, работает в таверне. Выглядит настороженной, но доброжелательной."}]`;

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Latest scene text:\n${sceneText}\n\nIdentify and describe all characters from this scene.` }
    ];

    try {
      const response = await this.chatCompletion(messages, { ...options });
      const parsed = extractJsonFromText(response);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      console.error('Failed to update game characters:', err);
      return [];
    }
  },

  /**
   * Generates a condensed summary of past adventure scenes
   */
  async generateAdventureSummary(previousSummary, newScenes, language = 'Russian') {
    let scenesText = "";
    newScenes.forEach((scene, i) => {
      scenesText += `Scene ${i+1}:\n${scene.scene_text}\n`;
      if (scene.player_action) {
        scenesText += `Player Action: ${scene.player_action}\n`;
      }
      if (scene.player_note) {
        scenesText += `Player Note to GM: ${scene.player_note}\n`;
      }
      scenesText += `\n`;
    });

    let systemPrompt = "";
    if (previousSummary) {
      systemPrompt = `You are a professional RPG Chronicler. You are tasked with UPDATING an existing adventure summary with new events that occurred after it.
Here is the EXISTING SUMMARY of the adventure so far:
"""
${previousSummary}
"""

Here are the NEW SCENES and choices that occurred after the existing summary:
"""
${scenesText}
"""

Please write a new, comprehensive, cohesive, and highly atmospheric summary of the entire adventure from the very beginning up to the latest scenes.
Do not omit important historical plot points from the existing summary, but integrate the new events seamlessly.
Keep the summary under 300 words. Write only the summary itself in ${language}, without any introductory remarks, greetings, or meta-commentary.`;
    } else {
      systemPrompt = `You are a professional RPG Chronicler. You are tasked with writing a concise, comprehensive, and highly atmospheric summary of a roleplaying game session.
Here are the SCENES and choices that occurred during the adventure:
"""
${scenesText}
"""

Please write a cohesive summary of the adventure from the very beginning up to the latest scenes.
Highlight key plot points, major actions taken, and critical developments.
Keep the summary under 300 words. Write only the summary itself in ${language}, without any introductory remarks, greetings, or meta-commentary.`;
    }

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Generate the adventure summary in ${language}.` }
    ];

    const settings = settingsStore.get();
    const isGlm53 = settings.selected_model_type === 'glm53';
    const isGlimmer15 = settings.selected_model_type === 'glimmer15';
    const isQwen4 = settings.selected_model_type === 'qwen4';
    const reasoningEffort = (isGlm53 || isGlimmer15 || isQwen4) ? (settings.global_tools_reasoning_effort || ((isQwen4 || isGlimmer15) ? 'xhigh' : 'max')) : 'none';

    try {
      const res = await this.chatCompletion(messages, {
        temperature: 0.5,
        max_tokens: 1536,
        stripThinking: true,
        reasoning_effort: reasoningEffort,
        isTool: true
      });
      return stripThinkingTags(res);
    } catch (err) {
      console.error('Adventure summarization failed:', err);
      throw err;
    }
  },

  /**
   * Generates a condensed summary of past chat messages
   */
  async generateChatSummary(previousSummary, newMessages, userName, characterName, options = {}) {
    const summaryLength = options.summaryLength || 'default';
    const enableThinking = options.enableThinking ?? false;

    let lengthInstruction = "";
    if (summaryLength === 'short') {
      lengthInstruction = "Write a short, concise summary of key events and final outcome.";
    } else if (summaryLength === 'long') {
      lengthInstruction = "Write a detailed and comprehensive summary of ALL events in approximately 5 paragraphs.";
    } else {
      lengthInstruction = "Write a concise summary of ALL events, minor details, and outcome in approximately 2-3 paragraphs.";
    }

    const mandatoryRules = `MANDATORY RULES:
1. Write only the summary itself in the same language as the conversation, without any introductory remarks, greetings, or meta-commentary.
2. ALWAYS use explicit character names for all participants (who did what, who talked to whom, etc.). Give clear, direct descriptions of actions and events without vague metaphors or ambiguous pronouns.
3. ${lengthInstruction}
4. Do NOT continue chat or roleplay. You are writing a SUMMARY.`;

    let newMessagesText = "";
    newMessages.forEach((msg) => {
      const name = msg.role === 'user' ? userName : characterName;
      let content = msg.role === 'user' ? (msg.translated_content || msg.content) : (msg.original_text || msg.content);
      content = stripThinkingTags(content);
      newMessagesText += `${name}: ${content}\n\n`;
    });

    let systemPrompt = "";
    if (previousSummary) {
      systemPrompt = `You are a professional chronicler and summarization agent.
${mandatoryRules}

Here is the EXISTING SUMMARY of the conversation so far:
"""
${stripThinkingTags(previousSummary)}
"""

Here are the NEW MESSAGES:
"""
${newMessagesText}
"""

Please update the existing summary with the new messages following all mandatory rules.`;
    } else {
      systemPrompt = `You are a professional chronicler and summarization agent.
${mandatoryRules}

Here are the MESSAGES in the conversation:
"""
${newMessagesText}
"""

Please write the summary of the conversation following all mandatory rules.`;
    }

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Generate the conversation summary.` }
    ];

    const settings = settingsStore.get();
    const isGlm53 = settings.selected_model_type === 'glm53';
    const isGlimmer15 = settings.selected_model_type === 'glimmer15';
    const isQwen4 = settings.selected_model_type === 'qwen4';
    let reasoningEffort = 'none';
    if (isGlm53 || isGlimmer15 || isQwen4) {
      reasoningEffort = settings.global_tools_reasoning_effort || ((isQwen4 || isGlimmer15) ? 'xhigh' : 'max');
    } else if (enableThinking) {
      reasoningEffort = settings.global_tools_reasoning_effort || (settings.reasoning_effort && settings.reasoning_effort !== 'none' ? settings.reasoning_effort : 'medium');
    }

    try {
      const res = await this.chatCompletion(messages, {
        temperature: 0.5,
        max_tokens: summaryLength === 'long' ? 4096 : 2048,
        reasoning_effort: reasoningEffort,
        stripThinking: true,
        isTool: true
      });
      return stripThinkingTags(res);
    } catch (err) {
      console.error("Failed to generate chat summary:", err);
      throw err;
    }
  },

  /**
   * Generates a list of characters mentioned in the adventure history
   */
  async extractGameCharacters(gameSummary, history, options = {}) {
    let scenesText = "";
    if (gameSummary) {
      scenesText += `SUMMARY OF PREVIOUS ADVENTURE:\n${gameSummary}\n\n`;
    }
    history.forEach((scene, i) => {
      scenesText += `Scene ${i+1}:\n${scene.scene_text}\n`;
      if (scene.player_action) {
        scenesText += `Player Action: ${scene.player_action}\n`;
      }
      scenesText += `\n`;
    });

    const systemPrompt = `You are an expert RPG Assistant. Analyze the following story summary and history, and identify all characters (both main and supporting) that participated or were mentioned in the game.
This includes both named characters (e.g. "John", "Lena") and unnamed/generic characters if they played a notable role in the scene (e.g. "Some guy", "Mysterious stranger", "Tavern keeper", "Goblin scout").
Do not include the player character ("Player", "Герой", "Игрок") unless they have a specific named identity mentioned in the history.
Return your response ONLY as a JSON array of strings or objects containing the character names/descriptions. Do not include any formatting, markdown code blocks, or greetings. Just the clean JSON array.`;

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Story content:\n${scenesText}` }
    ];

    try {
      const response = await this.chatCompletion(messages, { ...options });
      const parsed = extractJsonFromText(response);
      if (Array.isArray(parsed)) return parsed;
      if (parsed && typeof parsed === 'object') {
        const arrayProp = Object.values(parsed).find(val => Array.isArray(val));
        if (arrayProp) return arrayProp;
      }
      return [];
    } catch (err) {
      console.error('Failed to extract characters:', err);
      return [];
    }
  },

  /**
   * Generates a detailed profile description for a given character based on adventure history
   */
  async generateCharacterDetails(characterName, gameSummary, history, options = {}) {
    let scenesText = "";
    if (gameSummary) {
      scenesText += `SUMMARY OF PREVIOUS ADVENTURE:\n${gameSummary}\n\n`;
    }
    history.forEach((scene, i) => {
      scenesText += `Scene ${i+1}:\n${scene.scene_text}\n`;
      if (scene.player_action) {
        scenesText += `Player Action: ${scene.player_action}\n`;
      }
      scenesText += `\n`;
    });

    const systemPrompt = `You are an expert RPG Chronicler. Write a detailed profile for the character named "${characterName}" based on the adventure history.
Your response MUST be in English and should describe:
1. Appearance
2. Personality/Traits
3. Actions/Role in story

Focus ONLY on what is known or can be directly inferred from the history. Keep the profile structured, atmospheric, and under 250 words. Do not include any introductory remarks, greetings, or meta-commentary. Just start directly with the character details.`;

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `Story history:\n${scenesText}\n\nProvide details for character: ${characterName}` }
    ];

    try {
      const response = await this.chatCompletion(messages, { ...options });
      return stripThinkingTags(response);
    } catch (err) {
      console.error('Failed to generate character details:', err);
      throw err;
    }
  },

  /**
   * Count tokens for a given text using KoboldCpp's or llama.cpp's native token counter,
   * returning both the value and whether the calculation was precise (via API) or approximate.
   * @param {string} text
   * @param {AbortSignal} signal - Optional abort signal
   * @returns {Promise<{value: number, precise: boolean}>}
   */
  async countTokensDetailed(text, signal = null) {
    if (!text) return { value: 0, precise: true };

    // Safety check: if currently generating, do not request token counting from the LLM backend
    // to avoid overloading or crashing KoboldCpp. Use local character-based estimation instead.
    if (appState.isGenerating || (llmQueue && llmQueue.currentActive)) {
      return {
        value: Math.ceil(text.length / (/[а-яА-ЯёЁ]/.test(text) ? 2.3 : 3.3)),
        precise: false
      };
    }

    const settings = settingsStore.get();
    
    // Extract base URL (remove trailing /v1 or /v1/)
    let baseUrl = settings.api_url || 'http://localhost:5001';
    baseUrl = baseUrl.replace(/\/v1\/?$/, '');

    // Setup signal with timeout
    let fetchSignal = AbortSignal.timeout(2000);
    if (signal) {
      if (typeof AbortSignal.any === 'function') {
        fetchSignal = AbortSignal.any([signal, AbortSignal.timeout(2000)]);
      } else {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2000);
        signal.addEventListener('abort', () => {
          clearTimeout(timeoutId);
          controller.abort();
        });
        fetchSignal = controller.signal;
      }
    }

    // 1. Try KoboldCpp's native tokencount
    try {
      let data = null;
      if (localSyncService.isClientMode) {
        const respText = await localSyncService.relayRequest('/api/extra/tokencount', {
          method: 'POST',
          body: { prompt: text },
          stripV1: true,
          timeoutSecs: 2,
        });
        data = JSON.parse(respText);
      } else {
        const resp = await fetch(`${baseUrl}/api/extra/tokencount`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ prompt: text }),
          signal: fetchSignal,
        });
        if (resp.ok) data = await resp.json();
      }
      if (data && typeof data.value === 'number') {
        return { value: data.value, precise: true };
      }
    } catch (e) {
      // Fail silently and try next endpoint
    }

    // 2. Try llama.cpp's native tokenize
    try {
      let data = null;
      if (localSyncService.isClientMode) {
        const respText = await localSyncService.relayRequest('/tokenize', {
          method: 'POST',
          body: { content: text },
          stripV1: true,
          timeoutSecs: 2,
        });
        data = JSON.parse(respText);
      } else {
        const resp = await fetch(`${baseUrl}/tokenize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: text }),
          signal: fetchSignal,
        });
        if (resp.ok) data = await resp.json();
      }
      if (data && data.tokens && Array.isArray(data.tokens)) {
        return { value: data.tokens.length, precise: true };
      }
    } catch (e) {
      // Fail silently and try next endpoint
    }

    // 3. Try TabbyAPI's native /v1/token/encode
    try {
      let data = null;
      const headers = { 'Content-Type': 'application/json' };
      if (settings.api_key) {
        headers['Authorization'] = `Bearer ${settings.api_key}`;
      }
      if (localSyncService.isClientMode) {
        const respText = await localSyncService.relayRequest('/v1/token/encode', {
          method: 'POST',
          body: { text },
          stripV1: true,
          timeoutSecs: 2,
        });
        data = JSON.parse(respText);
      } else {
        const resp = await fetch(`${baseUrl}/v1/token/encode`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ text }),
          signal: fetchSignal,
        });
        if (resp.ok) data = await resp.json();
      }
      if (data) {
        if (typeof data.length === 'number') {
          return { value: data.length, precise: true };
        }
        if (Array.isArray(data.tokens)) {
          return { value: data.tokens.length, precise: true };
        }
      }
    } catch (e) {
      // Fail silently and use fallback
    }

    // Fallback to modern token characters-per-token ratio (Llama 3, Gemma 2, Qwen 2, Gemini)
    // English: ~3.3 chars/token. Cyrillic: ~2.3 chars/token.
    return {
      value: Math.ceil(text.length / (/[а-яА-ЯёЁ]/.test(text) ? 2.3 : 3.3)),
      precise: false
    };
  },

  /**
   * Count tokens for a given text (compatibility wrapper)
   * @param {string} text
   * @returns {Promise<number>}
   */
  async countTokens(text) {
    const res = await this.countTokensDetailed(text);
    return res.value;
  },

  /**
   * Count tokens for a messages array by formatting it into a ChatML prompt
   * returning both the value and whether the calculation was precise or approximate.
   * @param {Array} messages
   * @param {AbortSignal} signal - Optional abort signal
   * @returns {Promise<{value: number, precise: boolean}>}
   */
  async countMessagesTokensDetailed(messages, signal = null) {
    if (!messages || messages.length === 0) return { value: 0, precise: true };
    
    const settings = settingsStore.get();
    const processedMessages = preprocessMessages(messages, settings);

    // Format the messages array into a single ChatML-like string
    let formattedText = '';
    for (const msg of processedMessages) {
      const role = msg.role || 'user';
      let contentText = '';
      if (Array.isArray(msg.content)) {
        contentText = msg.content.map(part => {
          if (part && part.type === 'text') return part.text || '';
          return '';
        }).join(' ');
      } else {
        contentText = msg.content || '';
      }
      if (msg.reasoning_content || msg.reasoning) {
        contentText += ' ' + (msg.reasoning_content || msg.reasoning);
      }
      if (msg.tool_calls) {
        contentText += ' ' + JSON.stringify(msg.tool_calls);
      }
      formattedText += `<|im_start|>${role}\n${contentText}<|im_end|>\n`;
    }
    formattedText += `<|im_start|>assistant\n`;
    
    return await this.countTokensDetailed(formattedText, signal);
  },

  /**
   * Count tokens for a messages array (compatibility wrapper)
   * @param {Array} messages
   * @returns {Promise<number>}
   */
  async countMessagesTokens(messages) {
    const res = await this.countMessagesTokensDetailed(messages);
    return res.value;
  },

  /**
   * Detect max context length directly from KoboldCpp, Basalt, or llama.cpp server.
   * Returns null if the server is unreachable or does not expose a context length.
   * @param {string|null} customUrl
   * @returns {Promise<number|null>}
   */
  async detectMaxContextLength(customUrl = null) {
    const settings = settingsStore.get();
    let baseUrl = (customUrl || settings.api_url || 'http://localhost:5001').trim();
    baseUrl = baseUrl.replace(/\/v1\/?$/, '').replace(/\/+$/, '');

    const pickPositiveNumber = (...candidates) => {
      for (const val of candidates) {
        if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
          return val;
        }
      }
      return null;
    };

    const fetchJson = async (endpointPath) => {
      if (localSyncService.isClientMode && !customUrl) {
        const respText = await localSyncService.relayRequest(endpointPath, {
          method: 'GET',
          stripV1: true,
          timeoutSecs: 3,
        });
        return JSON.parse(respText);
      }
      const resp = await fetch(`${baseUrl}${endpointPath}`, {
        method: 'GET',
        signal: AbortSignal.timeout(3000),
      });
      return resp.ok ? await resp.json() : null;
    };

    // 1. Try Basalt /v1/status endpoint (CORS-enabled)
    try {
      const data = await fetchJson('/v1/status');
      if (data) {
        const ctx = pickPositiveNumber(
          data.context?.elastic_kv_ceiling,
          data.context?.native,
          data.context?.max_positions,
          data.cache_max_tokens,
          data.models?.[0]?.context_length,
          data.models?.[0]?.meta?.n_ctx
        );
        if (ctx !== null) return ctx;
      }
    } catch (e) {
      // Fail silently
    }

    // 2. Try OpenAI-compatible /v1/models endpoint (Basalt, llama.cpp, etc. — CORS-enabled)
    try {
      const data = await fetchJson('/v1/models');
      if (data) {
        const firstData = Array.isArray(data.data) ? data.data[0] : null;
        const firstModel = Array.isArray(data.models) ? data.models[0] : null;
        const ctx = pickPositiveNumber(
          firstData?.context_length,
          firstData?.meta?.n_ctx,
          firstData?.max_context_length,
          firstData?.parameters?.max_seq_len,
          firstModel?.context_length,
          firstModel?.meta?.n_ctx,
          firstModel?.parameters?.max_seq_len
        );
        if (ctx !== null) return ctx;
      }
    } catch (e) {
      // Fail silently
    }

    // 3. Try unified /props endpoint (KoboldCpp, Basalt, llama-server)
    try {
      const data = await fetchJson('/props');
      if (data) {
        const ctx = pickPositiveNumber(
          data.default_generation_settings?.n_ctx,
          data.n_ctx
        );
        if (ctx !== null) return ctx;
      }
    } catch (e) {
      // Fail silently
    }

    // 4. Try KoboldCpp true allocated max context endpoint
    try {
      const data = await fetchJson('/api/extra/true_max_context_length');
      if (data) {
        const ctx = pickPositiveNumber(data.value);
        if (ctx !== null) return ctx;
      }
    } catch (e) {
      // Fail silently
    }

    // 5. Try KoboldCpp public config max context endpoint
    try {
      const data = await fetchJson('/api/v1/config/max_context_length');
      if (data) {
        const ctx = pickPositiveNumber(data.value);
        if (ctx !== null) return ctx;
      }
    } catch (e) {
      // Fail silently
    }

    return null;
  },

  isBusy() {
    return Boolean(appState.isGenerating || (llmQueue && llmQueue.currentActive));
  },

  /**
   * Fetch current max context length configured in KoboldCpp, Basalt, TabbyAPI, or llama.cpp
   * @returns {Promise<number>}
   */
  async getMaxContextLength() {
    const settings = settingsStore.get();
    const baseUrl = (settings.api_url || 'http://localhost:5001').trim().replace(/\/v1\/?$/, '').replace(/\/+$/, '');
    const cachedForUrl = (this._cachedMaxContextUrl === baseUrl && this._cachedMaxContextLength > 0)
      ? this._cachedMaxContextLength
      : null;

    // Safety check: if currently generating, do not request config settings from the LLM backend
    // to avoid overloading/crashing KoboldCpp. Reuse last detected server context before falling back.
    if (this.isBusy()) {
      return cachedForUrl || settings.prompt_token_limit || 4096;
    }

    const detected = await this.detectMaxContextLength();
    if (detected !== null) {
      this._cachedMaxContextLength = detected;
      this._cachedMaxContextUrl = baseUrl;
      return detected;
    }

    return cachedForUrl || settings.prompt_token_limit || 4096;
  },

  async generateChatName(messages, isCharacterChat = true) {
    if (!messages || messages.length === 0) return 'New Chat';

    // Collect recent messages (up to 8) to evaluate context and language, stripping thoughts from them
    const recentMessages = messages.slice(-8).map(m => {
      const cleanContent = stripThinkingTags(m.content) || m.content;
      return `${m.role === 'user' ? 'User' : 'AI'}: ${cleanContent}`;
    }).join('\n');
    
    const sysPrompt = `You are an AI that creates very short, concise titles for chat sessions based on the provided conversation excerpt.
CRITICAL RULES:
1. The chat title MUST be written in the primary language in which the majority of the messages in the conversation are written (for example, if the conversation is in Russian, the title MUST be in Russian).
2. Return ONLY the short title (maximum 3-4 words), without quotes, punctuation, thinking tags, or commentary.`;

    let userPrompt = `Generate a 2-4 word title for this conversation:\n\n${recentMessages}\n\nTitle:`;
    if (isCharacterChat) {
      userPrompt = `Generate a 2-4 word title focusing on the user's interaction and topic for this conversation:\n\n${recentMessages}\n\nTitle:`;
    }

    // Helper to generate a clean fallback title from user messages
    const getFallbackTitle = () => {
      const firstUserMsg = messages.find(m => m.role === 'user');
      if (firstUserMsg && typeof firstUserMsg.content === 'string') {
        const cleanFirst = stripThinkingTags(firstUserMsg.content).trim();
        if (cleanFirst) {
          const firstLine = cleanFirst.split('\n')[0].trim();
          let candidate = firstLine.slice(0, 32).trim();
          if (firstLine.length > 32) candidate += '...';
          return candidate || 'New Chat';
        }
      }
      return 'New Chat';
    };

    const settings = settingsStore.get();
    const isGlm53 = settings.selected_model_type === 'glm53';
    const isGlimmer15 = settings.selected_model_type === 'glimmer15';
    const isQwen4 = settings.selected_model_type === 'qwen4';
    const toolEffort = (isGlm53 || isGlimmer15 || isQwen4) ? (settings.global_tools_reasoning_effort || ((isQwen4 || isGlimmer15) ? 'xhigh' : 'max')) : 'none';

    try {
      const response = await this.chatCompletion([
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt }
      ], {
        max_tokens: 500,
        reasoning_effort: toolEffort,
        thinking_budget: toolEffort === 'none' ? 0 : undefined,
        isGenAI: !isCharacterChat,
        isTool: true
      });
      
      let raw = response ? response.trim() : '';
      console.log('[AI Rename] Raw model output:', raw);
      if (!raw) {
        const fb = getFallbackTitle();
        console.log('[AI Rename] Raw output empty, using fallback:', fb);
        return fb;
      }

      // 1. Try parsing thinking block
      const parsed = parseThinking(raw);
      let title = (parsed && parsed.content !== undefined && parsed.content !== null) ? parsed.content.trim() : raw;

      // If parsed thinking existed and content was empty (e.g. unclosed thinking block or model put answer in thought)
      if ((!title || title === 'New Chat') && parsed && parsed.thinking) {
        const titleMatch = parsed.thinking.match(/(?:title|название|тема|topic)\s*[:=]\s*([^\n\r.]+)/i);
        if (titleMatch && titleMatch[1]) {
          title = titleMatch[1].trim();
        } else {
          const thinkLines = parsed.thinking.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
          if (thinkLines.length > 0) {
            const lastLine = thinkLines[thinkLines.length - 1];
            if (lastLine.length <= 40 && !/^(?:thought|thinking|reasoning|let me|i will|i should|the user|in this)\b/i.test(lastLine)) {
              title = lastLine;
            }
          }
        }
      }

      // 2. Strip any remaining thinking tags, channel markers, or reasoning budget notes
      title = stripThinkingTags(title);

      // 3. In case of multi-line response, find the first clean non-empty line
      const lines = title.split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !/^(?:thought|thinking|reasoning)\b/i.test(l) && !/^\(Reasoning/i.test(l) && !/^(?:final_response|commentary|call)\b/i.test(l));
      
      if (lines.length > 0) {
        title = lines[0];
      }

      // 4. Remove common prefixes
      title = title.replace(/^(?:AI|Assistant|Model|User|System)\s*:\s*/i, '');
      title = title.replace(/^(?:Title|Chat Title|Topic|Subject|Название|Название чата|Тема)\s*:\s*/i, '');
      title = title.replace(/^(?:Here is a title|Suggested title|Title proposal)\s*:\s*/i, '');

      // 5. Remove markdown headers, bold, italics, backticks
      title = title.replace(/^#+\s*/, '');
      title = title.replace(/^[*_`]+|[*_`]+$/g, '');

      // 6. Remove surrounding quotes and trailing punctuation
      title = title.replace(/^["'«“]+|["'»”]+$/g, '').trim();
      title = title.replace(/^[.\-–—:;,\s]+|[.\-–—:;,\s]+$/g, '').trim();
      title = title.replace(/^["'«“]+|["'»”]+$/g, '').trim();

      console.log('[AI Rename] Resulting title:', title);

      if (!title || title === 'New Chat') {
        const fb = getFallbackTitle();
        console.log('[AI Rename] Title was empty/New Chat, using fallback:', fb);
        return fb;
      }

      return title;
    } catch (e) {
      console.error('Failed to generate chat name:', e);
      return getFallbackTitle();
    }
  }
};

