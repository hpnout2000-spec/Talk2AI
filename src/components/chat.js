/* ════════════════════════════════════════════════════════════════════
   Chat Component — Main chat interface
   ════════════════════════════════════════════════════════════════════ */

import { showToast, checkConnection, showConfirm, showPrompt, openWindow, closeWindow } from '../main.js';
import { appState } from '../state.js';
import { chatStore } from '../services/chat-store.js';
import { characterStore } from '../services/character-store.js';
import { gameStore } from '../services/game-store.js';
import { api, stripThinkingTags } from '../services/api.js';
import { settingsStore } from '../services/settings-store.js';
import { lorebookStore, idbGet, idbSet } from '../services/lorebook-store.js';
import { skillsStore } from '../services/skills-store.js';
import {
  knowledgeTool,
  buildChatKnowledgeOpenAITools,
  buildChatKnowledgeToolDirective,
  extractChatKnowledgeToolCall,
} from '../services/genai-tools/knowledge-tool.js';
import { toolRegistry, normalizeToolCall, WRENCH_SVG } from '../services/genai-tools/index.js';
import { memoryService } from '../services/memory-service.js';
import { noveltyLedgerService } from '../services/novelty-ledger-service.js';
import { openNoveltyLedgerModal } from './novelty-ledger-viewer.js';
import {
  renderMarkdown,
  parseThinking,
  parseStreamThinking,
  parseGLMThinking,
  stripLeadingThinkingTags,
  hasInlineThinkingTag,
  mergePrefillWithReasoning,
  createThinkingBlockHTML,
  autoResizeTextarea,
  formatTime,
  formatExactTime,
  escapeHtml,
  wrapWordsInSpans,
  unescapeString,
  smoothResize,
  animateRemoveMessage,
  generateId,
} from '../utils/helpers.js';
import morphdom from '../vendor/morphdom.js';
import { perf } from '../utils/perf.js';
import { animateLayoutTransition } from '../utils/text-reflow-flip.js';
import { groupChatStore } from '../services/group-chat-store.js';
import { buildGroupApiMessages } from './group-chat-view.js';
import { generateImageComfyUI } from '../services/comfyui-service.js';
import { initLorebookButtons, renderLorebookEditorList } from './lorebook-ui.js';
import { openSettingsView } from './settings-panel.js';
import { parseMessageExamples } from '../utils/message-examples-parser.js';
import { replaceCharUserMacros } from '../utils/text-completion-formatter.js';
import { resolveJailbreakPrefill } from '../utils/jailbreak.js';
import {
  captureMessageLaunch,
  launchMessageFromInput,
  waitForNextPaint,
  settleAllMessageFlights,
} from '../utils/message-launch.js';
import {
  getChatSlashCommands,
  parseChatSlashCommands,
  injectBtwReminderIntoUserMessage,
  resolveBtwTurnId,
  countBtwGroupItems,
  formatBtwCollapseText,
  createBtwCollapseGroup,
  collapseTrailingBtwElements,
  syncBtwCollapseGroups,
} from '../utils/slash-commands.js';
import { attachSlashCommandMenu } from '../utils/slash-command-menu.js';
import {
  DICE_COMMAND,
  DICE_MIN_SIDES,
  DICE_MAX_SIDES,
  clampDiceMaxSides,
  rollDice,
  injectDiceReminderIntoUserMessage,
  getDiceSystemPromptAddition,
} from '../utils/dice.js';
// Lazy notify GenAI panel when a response arrives (avoids circular import)
function notifyGenAI(response, characterName) {
  import('../components/genai-panel.js').then(m => m.notifyGenAIResponse(response, characterName)).catch(() => { });
}

// ─── Character Chat Knowledge RAG Helpers ───────────────────────────
const BUILTIN_GENAI_ONLY_SKILLS = new Set([
  'nhentai',
  'gelbooru',
  'Internet Browser.json',
  'App Settings.json',
  'GenAI Features.json',
  'VibeChatting Guide.txt'
]);

const MAX_CHAT_KNOWLEDGE_TOOL_ROUNDS = 5;

function isChatNativeToolCallingEnabled(settings = settingsStore.get()) {
  if ((settings?.completion_mode || 'chat_completion') === 'text_completion') return false;
  return !!(settings?.native_tool_calls || settings?.genai_tool_calling_mode === 'native' || settings?.gemma4_support);
}

function getChatActiveKnowledgeSkillIds(session) {
  if (!session || !Array.isArray(session.active_knowledge_skills)) return [];
  return session.active_knowledge_skills.filter(Boolean);
}

async function getChatActiveKnowledgeSkills(session) {
  const ids = getChatActiveKnowledgeSkillIds(session);
  if (ids.length === 0) return [];
  try {
    const all = await skillsStore.getSkills();
    return ids.map(id => all.find(s => s.filename === id)).filter(Boolean);
  } catch (e) {
    console.warn('Failed to resolve active chat knowledge skills:', e);
    return [];
  }
}

function buildKnowledgeToolsBarHtml(toolLog = []) {
  if (!Array.isArray(toolLog) || toolLog.length === 0) return '';
  return toolLog.map(item => {
    if (item.state === 'working') {
      return `<div class="chat-knowledge-tool-item"><span class="chat-knowledge-tool-working">${WRENCH_SVG}${escapeHtml(item.workingText || 'Knowledge · Working...')}</span></div>`;
    }
    return `<div class="chat-knowledge-tool-item">${item.badgeHtml || ''}</div>`;
  }).join('');
}

function renderChatKnowledgeToolsBar(msgElement, toolLog = []) {
  if (!msgElement) return;
  const bubbleEl = msgElement.querySelector('.message-content');
  if (!bubbleEl) return;
  let bar = bubbleEl.querySelector('.chat-knowledge-tools');
  if (!toolLog || toolLog.length === 0) {
    if (bar) bar.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'chat-knowledge-tools';
    const textEl = bubbleEl.querySelector('.message-text');
    if (textEl) bubbleEl.insertBefore(bar, textEl);
    else bubbleEl.prepend(bar);
  }
  bar.innerHTML = buildKnowledgeToolsBarHtml(toolLog);
}

function parseNativeKnowledgeCalls(rawToolCalls) {
  if (!Array.isArray(rawToolCalls) || rawToolCalls.length === 0) return [];
  const parsed = [];
  for (let i = 0; i < rawToolCalls.length; i++) {
    const tc = rawToolCalls[i];
    const fnName = tc?.function?.name || '';
    const { tool, action: subAction } = toolRegistry.sanitizeNativeToolName(fnName);
    if (tool !== 'knowledge') continue;

    let argsObj = {};
    const rawArgs = tc?.function?.arguments;
    if (typeof rawArgs === 'string' && rawArgs.trim()) {
      try {
        argsObj = JSON.parse(rawArgs);
      } catch {
        try {
          const fixed = rawArgs
            .replace(/'([^']*)'/g, '"$1"')
            .replace(/,[\s\n]*\}/g, '}')
            .replace(/,[\s\n]*\]/g, ']');
          argsObj = JSON.parse(fixed);
        } catch {
          argsObj = {};
        }
      }
    } else if (rawArgs && typeof rawArgs === 'object') {
      argsObj = rawArgs;
    }

    const call = normalizeToolCall({
      tool: 'knowledge',
      ...(subAction && !argsObj.action ? { action: subAction } : {}),
      ...argsObj
    });
    if (call && call.tool === 'knowledge') {
      const callId = tc.id || `chat_kb_${Date.now()}_${i}`;
      parsed.push({
        call,
        callId,
        rawToolCall: {
          id: callId,
          type: 'function',
          function: {
            name: 'knowledge',
            arguments: typeof rawArgs === 'string' ? rawArgs : JSON.stringify(argsObj)
          }
        }
      });
    }
  }
  return parsed;
}

async function runChatStreamWithKnowledge({
  session,
  settings,
  apiMessages,
  baseApiOptions,
  msgElement,
  contentEl,
  bubbleEl,
  getVisibleText,
  resetRoundState,
  onChunk,
  onThinkingChunk,
  onFinalDone,
  onFinalError,
}) {
  const activeKnowledgeSkills = await getChatActiveKnowledgeSkills(session);
  const activeFolderSkills = activeKnowledgeSkills.filter(s => s.is_folder);
  const activeSkillIds = activeKnowledgeSkills.map(s => s.filename);

  // Fast path: no active Folder Skills -> single direct streamChat call (zero overhead)
  if (activeFolderSkills.length === 0) {
    await api.streamChat(
      apiMessages,
      appState.abortController.signal,
      onChunk,
      (meta = {}) => onFinalDone(meta, []),
      onFinalError,
      baseApiOptions,
      onThinkingChunk
    );
    return;
  }

  const useNative = isChatNativeToolCallingEnabled(settings);
  const nativeTools = useNative ? buildChatKnowledgeOpenAITools(activeFolderSkills) : null;
  const workingMessages = apiMessages.map(m => ({ ...m }));
  const knowledgeToolLog = [];

  for (let round = 0; round <= MAX_CHAT_KNOWLEDGE_TOOL_ROUNDS; round++) {
    if (appState.abortController?.signal?.aborted) {
      onFinalError(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }

    const roundAbort = new AbortController();
    let midStreamToolCall = null;
    const onParentAbort = () => roundAbort.abort();
    appState.abortController?.signal?.addEventListener('abort', onParentAbort, { once: true });

    const roundApiOptions = {
      ...baseApiOptions,
      ...(nativeTools && round < MAX_CHAT_KNOWLEDGE_TOOL_ROUNDS
        ? {
            tools: nativeTools,
            tool_choice: 'auto',
            onToolCallDelta: () => {
              if (headerCharStatus) {
                headerCharStatus.classList.add('generating');
                headerCharStatus.textContent = 'Searching knowledge...';
              }
            }
          }
        : {})
    };

    const roundResult = await new Promise((resolve) => {
      api.streamChat(
        workingMessages,
        roundAbort.signal,
        (chunk) => {
          onChunk(chunk);
          if (round < MAX_CHAT_KNOWLEDGE_TOOL_ROUNDS && !midStreamToolCall) {
            const visible = getVisibleText();
            const detected = extractChatKnowledgeToolCall(visible);
            if (detected && detected.action) {
              midStreamToolCall = detected;
              roundAbort.abort();
            }
          }
        },
        (meta = {}) => {
          resolve({ status: 'done', meta });
        },
        (err) => {
          if (midStreamToolCall && !appState.abortController?.signal?.aborted) {
            resolve({ status: 'mid_tool', call: midStreamToolCall });
          } else {
            resolve({ status: 'error', err });
          }
        },
        roundApiOptions,
        onThinkingChunk
      );
    }).finally(() => {
      appState.abortController?.signal?.removeEventListener('abort', onParentAbort);
    });

    if (roundResult.status === 'error') {
      onFinalError(roundResult.err);
      return;
    }

    const meta = roundResult.meta || {};
    const nativeCalls = parseNativeKnowledgeCalls(meta.tool_calls);
    const promptCall = roundResult.status === 'mid_tool'
      ? roundResult.call
      : (nativeCalls.length === 0 ? extractChatKnowledgeToolCall(getVisibleText()) : null);

    const hasToolCalls = (nativeCalls.length > 0 || !!promptCall) && round < MAX_CHAT_KNOWLEDGE_TOOL_ROUNDS;

    if (!hasToolCalls) {
      await onFinalDone(meta, knowledgeToolLog);
      return;
    }

    // Stop any active reveal animation before switching to tool execution
    if (contentEl?._revealInterval) {
      cancelAnimationFrame(contentEl._revealInterval);
      contentEl._revealInterval = null;
    }
    removeChatCursor();

    // Remove trailing assistant prefill message from workingMessages before pushing tool call turn
    if (
      workingMessages.length > 0 &&
      workingMessages[workingMessages.length - 1].role === 'assistant' &&
      !workingMessages[workingMessages.length - 1].tool_calls
    ) {
      workingMessages.pop();
    }

    if (nativeCalls.length > 0) {
      const preText = stripJsonBlocks(getVisibleText(), false);
      workingMessages.push({
        role: 'assistant',
        content: preText || null,
        tool_calls: nativeCalls.map(n => n.rawToolCall)
      });

      for (const item of nativeCalls) {
        const logEntry = {
          action: item.call,
          state: 'working',
          workingText: knowledgeTool.formatWorking(item.call),
          badgeHtml: ''
        };
        knowledgeToolLog.push(logEntry);
        renderChatKnowledgeToolsBar(msgElement, knowledgeToolLog);
        if (headerCharStatus) {
          headerCharStatus.classList.add('generating');
          headerCharStatus.textContent = logEntry.workingText;
        }
        scrollToBottom(false);

        const execResult = await knowledgeTool.execute(item.call, {
          activeSkills: activeSkillIds,
          activeFolderSkills,
          forceKnowledgeTool: true
        });
        logEntry.state = 'done';
        logEntry.badgeHtml = execResult?.error
          ? toolRegistry.formatResultBadge(item.call, execResult)
          : knowledgeTool.formatBadge(item.call, execResult);
        renderChatKnowledgeToolsBar(msgElement, knowledgeToolLog);
        scrollToBottom(false);

        workingMessages.push({
          role: 'tool',
          tool_call_id: item.callId,
          name: 'knowledge',
          content: JSON.stringify(execResult)
        });
      }
    } else if (promptCall) {
      const logEntry = {
        action: promptCall,
        state: 'working',
        workingText: knowledgeTool.formatWorking(promptCall),
        badgeHtml: ''
      };
      knowledgeToolLog.push(logEntry);
      renderChatKnowledgeToolsBar(msgElement, knowledgeToolLog);
      if (headerCharStatus) {
        headerCharStatus.classList.add('generating');
        headerCharStatus.textContent = logEntry.workingText;
      }
      scrollToBottom(false);

      const execResult = await knowledgeTool.execute(promptCall, {
        activeSkills: activeSkillIds,
        activeFolderSkills,
        forceKnowledgeTool: true
      });
      logEntry.state = 'done';
      logEntry.badgeHtml = execResult?.error
        ? toolRegistry.formatResultBadge(promptCall, execResult)
        : knowledgeTool.formatBadge(promptCall, execResult);
      renderChatKnowledgeToolsBar(msgElement, knowledgeToolLog);
      scrollToBottom(false);

      workingMessages.push({
        role: 'assistant',
        content: JSON.stringify(promptCall)
      });
      workingMessages.push({
        role: 'user',
        content: `[KNOWLEDGE TOOL RESULT]\n${JSON.stringify(execResult)}\n\nContinue naturally in character using the retrieved information (or emit another {"tool":"knowledge",...} call on its own line if you need to read/update another file). Do not mention the tool unless speaking OOC.`
      });
    }

    // Prepare clean state for next streaming round
    resetRoundState();
    if (bubbleEl) bubbleEl.classList.add('thinking-only');
    if (contentEl) {
      contentEl.innerHTML = createThinkingBlockHTML('', true, false, 0, settings.reasoning_effort, settings.max_tokens);
    }
    if (headerCharStatus) {
      headerCharStatus.classList.add('generating');
      headerCharStatus.textContent = 'Generating...';
    }
  }
}

/**
 * Resolves active persona and user name for a given chat session.
 * If a custom persona preset is selected, its name and description take precedence.
 * If "Name only" ('default') is selected, falls back to session/global user_name.
 */
export function resolveChatPersona(session) {
  const settings = settingsStore.get();
  const personaId = session?.persona_id || 'default';
  const personas = settings.personas || [];
  const activePersona = personas.find(p => p.id === personaId);
  const isCustomPersona = Boolean(activePersona && activePersona.id !== 'default');
  return {
    personaId,
    activePersona: isCustomPersona ? activePersona : null,
    isCustomPersona,
    userName: isCustomPersona ? activePersona.name : (session?.user_name || settings.user_name || 'User')
  };
}

export function resolveChatUserName(session) {
  return resolveChatPersona(session).userName;
}

const ANIMA_BETTER_PROMPT_TEXT = `[IMAGE GENERATION RULES & GUIDELINES]
Prompting
The model is trained on Danbooru-style tags, natural language captions, and combinations of tags and captions.

Use lowercase for tags, and spaces instead of underscores. Score tags are the only tags that use underscores.
Recommended positive prefix: "masterpiece, best quality, score_7, [safety tag], "
Recommended negative: "worst quality, low quality, score_1, score_2, score_3, artist name"
When using a tag that is different between Danbooru and Gelbooru, prefer the Gelbooru version.
Prompt weighting works, but needs a weight higher than typically used for SDXL. Example: "(chibi:2)"
Tag order
[quality/meta/year/safety tags] [1girl/1boy/1other etc] [character] [series] [artist] [general tags]

Within each tag section, the tags can be in arbitrary order.

Quality tags
Human score based: masterpiece, best quality, good quality, normal quality, low quality, worst quality

PonyV7 aesthetic model based: score_9, score_8, ..., score_1

You can use either the human score quality tags, the aesthetic model tags, both together, or neither. All combinations work.

Time period tags
Specific year: year 2025, year 2024, ...

Period: newest, recent, mid, early, old

Meta tags
highres, absurdres, anime screenshot, jpeg artifacts, official art, etc

Safety tags
safe, sensitive, nsfw, explicit

MANDATORY RULE FOR SAFETY TAGS:
- You MUST select EXACTLY ONE safety tag based on the user's request.
- Use "safe" only for clean/SFW content.
- Use "nsfw" or "explicit" for adult, 18+, nudity, or NSFW requests.
- Replace the "[safety tag]" placeholder in the recommended positive prefix with your chosen tag (e.g., "masterpiece, best quality, score_7, nsfw, " for adult requests).
- NEVER use the "safe" tag if the user requests NSFW/explicit content, and never use "nsfw"/"explicit" if the user requests clean content.

Artist tags
Prefix artist with @. E.g. "@big chungus". You must put @ in front of the artist. The effect will be very weak if you don't.

Full tag example
year 2025, newest, normal quality, score_5, highres, safe, 1girl, oomuro sakurako, yuru yuri, @nnn yryr, smile, brown hair, hat, solo, fur-trimmed gloves, open mouth, long hair, gift box, fang, skirt, red gloves, blunt bangs, gloves, one eye closed, shirt, brown eyes, santa costume, red hat, skin fang, twitter username, white background, holding bag, fur trim, simple background, brown skirt, bag, gift bag, looking at viewer, santa hat, ;d, red shirt, box, gift, fur-trimmed headwear, holding, red capelet, holding box, capelet

Tag dropout
The model was trained with random tag dropout. You don't need to include every single relevant tag for the image.

Dataset tags
To improve style and content diversity, the model was additionally trained on two non-anime datasets: LAION-POP (specifically the ye-pop version) and DeviantArt. Both were filtered to exclude photos. Because these datasets are qualitatively different from anime datasets, captions from them have been labeled with a "dataset tag". This occurs at the very beginning of a prompt followed by a newline. Optionally, the second line can contain either the image alt-text (ye-pop) or the title of the work (DeviantArt). Examples:

ye-pop
For Sale: Others by Arun Prem
Abstract, oil painting of three faceless, blue-skinned figures. Left: white, draped figure; center: yellow-shirted, dark-haired figure; right: red-veiled, dark-haired figure carrying another. Bold, textured colors, minimalist style.

deviantart
Flame
Digital painting of a fiery dragon with glowing yellow eyes, black horns, and a long, sinuous tail, perched on a glowing, molten rock formation. The background is a gradient of dark purple to orange.

Natural language prompting tips
Follow standard English capitalization rules for character and series names.
If using pure natural langauge, more descriptive is better. Aim for at least 2 sentences. Extremely short prompts can give unexpected results.
You can mix tags and natural language in arbitrary order.
You can put quality / artist tags at the beginning of a natural language prompt.
"masterpiece, best quality, @big chungus. An anime girl with medium-length blonde hair is..."
Name a character, then describe their basic appearance.
"Digital artwork of Fern from Sousou no Frieren, with long purple hair and purple eyes, wearing a black coat over a white dress with puffy sleeves..."
This is extra important when prompting for multiple characters. If you just list off character names with no description of appearance, the model can get confused.`;

// ─── DOM Elements ───────────────────────────────────────────────────

let messagesContainer;
let messageInput;
let btnSend;
let btnStop;
let emptyState;
let headerCharName;
let headerCharStatus;
let headerAvatar;
let charMorphContainer;
let charMorphTrigger;
let btnCloseCharMorph;
let charMorphPhoto;
let charMorphName;
let charMorphNotesBox;
let charMorphNotesBadge;
let charMorphNotesPreview;
let charMorphNotesFull;
let btnCharMorphEdit;
let btnInputSettings;
let inputSettingsPopover;
let chatDiceContainer;
let chatDicePillText;
let chatDiceMaxSelect;
let btnCancelDice;
let pendingDiceRoll = null;

function getMessageTextForApi(msg) {
  if (!msg) return '';
  if (msg.role === 'user') {
    let text = msg.translated_content || msg.content || '';
    text = injectDiceReminderIntoUserMessage(text, msg.dice_roll);
    text = injectBtwReminderIntoUserMessage(text, !!msg.isBtw);
    return text;
  }
  return msg.original_text || msg.content || '';
}

function getResolvedDiceSystemPrompt(settings, character, userName) {
  const dicePrompt = getDiceSystemPromptAddition(settings);
  if (!dicePrompt) return '';
  return replaceCharUserMacros(dicePrompt, character?.name || 'Assistant', userName);
}

function syncPendingDiceUI() {
  if (!chatDiceContainer) return;
  if (!pendingDiceRoll) {
    chatDiceContainer.classList.add('hidden');
  } else {
    chatDiceContainer.classList.remove('hidden');
    if (chatDicePillText) {
      chatDicePillText.textContent = `Dice: ${pendingDiceRoll.value}`;
    }
    if (chatDiceMaxSelect) {
      chatDiceMaxSelect.value = String(clampDiceMaxSides(pendingDiceRoll.maxSides));
    }
  }
  if (window.updateFeaturesPodWidth) {
    window.updateFeaturesPodWidth();
  }
}

async function activatePendingDiceRoll(overrideSides = null) {
  const settings = settingsStore.get();
  const maxSides = overrideSides != null
    ? clampDiceMaxSides(overrideSides)
    : clampDiceMaxSides(settings.dice_max_sides);

  if (overrideSides != null && maxSides !== settings.dice_max_sides) {
    await settingsStore.save({ ...settings, dice_max_sides: maxSides });
  }

  pendingDiceRoll = rollDice(maxSides);
  syncPendingDiceUI();
  return pendingDiceRoll;
}

function clearPendingDiceRoll() {
  if (!pendingDiceRoll) return;
  pendingDiceRoll = null;
  syncPendingDiceUI();
}

export function getCharIdleStatus(character) {
  if (!character) return 'Click to expand';
  const notes = (character.creator_notes || character.authors_note || character.author_notes || character.comment || '').trim();
  if (notes) {
    const seen = localStorage.getItem('seen_an_hover_' + character.id);
    return seen ? 'Click to expand' : "Author's Notes available";
  }
  return 'Click to expand';
}

export function resetCharStatus() {
  if (!headerCharStatus) return;
  headerCharStatus.classList.remove('generating');
  headerCharStatus.textContent = getCharIdleStatus(appState.currentCharacter);
}

function extractPreviewNotes(text) {
  if (!text) return 'No author\'s notes available.';
  const trimmed = text.trim();
  const match = trimmed.match(/(?:.*?[.!?]+(?:\s+|$)){1,2}/s);
  if (match && match[0] && match[0].trim().length < trimmed.length) {
    return match[0].trim();
  }
  return trimmed;
}

export function updateCharMorphCard(character) {
  if (!charMorphContainer) return;

  if (!character) {
    if (charMorphPhoto) {
      charMorphPhoto.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
      </svg>`;
    }
    if (charMorphName) charMorphName.textContent = 'Select a character';
    if (charMorphNotesPreview) charMorphNotesPreview.textContent = 'No character selected.';
    if (charMorphNotesFull) charMorphNotesFull.textContent = 'No character selected.';
    if (charMorphNotesBadge) charMorphNotesBadge.style.display = 'none';
    return;
  }

  // Update photo
  if (charMorphPhoto) {
    if (character.avatar) {
      charMorphPhoto.innerHTML = `<img src="${character.avatar}" alt="${escapeHtml(character.name)}">`;
    } else {
      charMorphPhoto.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
      </svg>`;
    }
  }

  // Update name
  if (charMorphName) {
    charMorphName.textContent = character.name;
  }

  // Update Author's Notes preview & full
  const rawNotes = (character.creator_notes || character.authors_note || character.author_notes || character.comment || '').trim();
  if (rawNotes) {
    const userName = resolveChatUserName(appState.currentChat);
    const notes = replaceCharUserMacros(rawNotes, character.name || 'Assistant', userName);
    const previewNotes = extractPreviewNotes(notes);
    if (charMorphNotesPreview) charMorphNotesPreview.innerHTML = renderMarkdown(previewNotes);
    if (charMorphNotesFull) charMorphNotesFull.innerHTML = renderMarkdown(notes);
    if (charMorphNotesBadge) {
      charMorphNotesBadge.style.display = '';
      charMorphNotesBadge.textContent = charMorphContainer.classList.contains('stage-full') ? 'Click to collapse' : 'Click to enlarge';
    }
  } else {
    if (charMorphNotesPreview) charMorphNotesPreview.innerHTML = 'No author\'s notes available.';
    if (charMorphNotesFull) charMorphNotesFull.innerHTML = 'No author\'s notes available.';
    if (charMorphNotesBadge) {
      charMorphNotesBadge.style.display = 'none';
    }
  }

  // Measure text dimensions to accurately size collapsed pill without runaway growth
  requestAnimationFrame(() => {
    if (!charMorphContainer) return;
    const nameEl = document.getElementById('header-char-name');
    const statusEl = document.getElementById('header-char-status');
    const nameW = nameEl ? nameEl.scrollWidth : 60;
    const statusW = statusEl ? statusEl.scrollWidth : 60;
    const textW = Math.max(Math.min(160, nameW), Math.min(180, statusW));
    const collapsedWidth = Math.max(160, Math.min(270, textW + 74));
    charMorphContainer.style.setProperty('--char-morph-collapsed-width', `${collapsedWidth}px`);
  });
}
window.updateCharMorphCard = updateCharMorphCard;

export function openCharMorph() {
  if (!charMorphContainer || !appState.currentCharacter) return;
  charMorphContainer.classList.remove('stage-full');
  charMorphContainer.classList.add('open');
  if (charMorphNotesBadge) charMorphNotesBadge.textContent = 'Click to enlarge';

  if (appState.currentCharacter) {
    localStorage.setItem('seen_an_hover_' + appState.currentCharacter.id, 'true');
    if (headerCharStatus) {
      headerCharStatus.textContent = 'Click to expand';
    }
  }
}

export function closeCharMorph() {
  if (!charMorphContainer) return;
  charMorphContainer.classList.remove('open', 'stage-full');
  if (charMorphNotesBadge) charMorphNotesBadge.textContent = 'Click to enlarge';
}

export function toggleCharMorphFullStage() {
  if (!charMorphContainer || !charMorphContainer.classList.contains('open')) return;
  const rawNotes = (appState.currentCharacter?.creator_notes || appState.currentCharacter?.authors_note || appState.currentCharacter?.author_notes || appState.currentCharacter?.comment || '').trim();
  if (!rawNotes) return;
  const isFull = charMorphContainer.classList.contains('stage-full');
  if (isFull) {
    charMorphContainer.classList.remove('stage-full');
    if (charMorphNotesBadge) charMorphNotesBadge.textContent = 'Click to enlarge';
    if (charMorphNotesBox) charMorphNotesBox.title = 'Click to expand full Author\'s Notes';
  } else {
    charMorphContainer.classList.add('stage-full');
    if (charMorphNotesBadge) charMorphNotesBadge.textContent = 'Click to collapse';
    if (charMorphNotesBox) charMorphNotesBox.title = 'Click to collapse Author\'s Notes';
  }
}


// ─── Context Indicator & Breakdown Modal DOM Elements ───────────────
let contextIndicator;
let donutSegment;
let contextDetailsModal;
let contextModalBackdrop;
let btnCloseContextDetails;
let btnCloseContextModalFooter;
let contextTotalInfo;
let contextFreeInfo;
let barCharCard;
let barSystemPrompt;
let barMemoryContext;
let barChatHistory;
let legendCharCard;
let legendSystemPrompt;
let legendMemoryContext;
let legendAutoSummary;
let legendChatHistory;
let badgeDetailsChar;
let badgeDetailsSystem;
let badgeDetailsMemory;
let badgeDetailsSummary;
let badgeDetailsHistory;
let contentDetailsChar;
let contentDetailsSystem;
let contentDetailsMemory;
let contentDetailsSummary;
let contentDetailsHistory;
let barAutoSummary;
let btnSummarySettings;
let summarySettingsDropdown;
let chkSummaryThinking;
let selectSummaryLength;
let selectSummaryMode;
let btnAutoSummarizeAll;
let btnAddSummaryChunk;
let btnRevertAutoSummary;
let summaryChunksList;
let autoSummaryRecommendation;
let btnRecHide;
let btnRecEnable;

// In-memory caches for context calculation
const sessionBaseTokensCache = new Map();      // session.id -> { baseTokens, maxContext }
const sessionHistoryTokensCache = new Map();   // session.id::signature -> totalHistoryTokens
const sessionHistoryItemsCache = new Map();    // session.id::signature -> historyItemsArray
let currentIndicatorCalcId = 0; // Tracks active token calculation sequence ID to prevent overlapping API calls

function getHistorySignature(session) {
  if (!session || !session.messages) return '';

  const promptMessages = session.messages.filter(m => !m.isBtw);

  // History starts after the last summary chunk (or from msg index 3 if no chunks)
  const KEEP_FIRST = 3;
  const chunks = session.summaryChunks;
  let messagesToCount = promptMessages;
  if (chunks && chunks.length > 0) {
    const lastChunk = chunks[chunks.length - 1];
    const idx = promptMessages.findIndex(m => m.id === lastChunk.endMsgId);
    if (idx !== -1) {
      messagesToCount = promptMessages.slice(idx + 1);
    }
  } else {
    messagesToCount = promptMessages.slice(KEEP_FIRST);
  }

  return messagesToCount
    .filter(m => m.role !== 'system' && (m.role !== 'assistant' || m.content))
    .map(m => `${m.id}:${(m.role === 'user' ? (m.translated_content || m.content) : (m.original_text || m.content))?.length || 0}`)
    .join('|');
}

const tokenCountCache = new Map();
let contextDebounceTimer = null;
let activeContextCalculationController = null;
let contextRefreshPendingAfterGen = false;

function getCachedTokenCount(key) {
  const cached = tokenCountCache.get(key);
  if (cached === undefined) return undefined;
  // Never let an approximate estimate computed during generation stick once idle
  if (!cached.precise && !api.isBusy()) return undefined;
  return cached;
}

function setCachedTokenCount(key, obj) {
  if (!obj) return;
  const existing = tokenCountCache.get(key);
  // Never overwrite a precise count with an approximate fallback
  if (existing && existing.precise && !obj.precise) return;
  // Only persist precise counts into the cache (keep approximate values ephemeral)
  if (!obj.precise) return;
  tokenCountCache.set(key, obj);
}

if (typeof window !== 'undefined') {
  window.addEventListener('llm-queue-idle', () => {
    if (contextRefreshPendingAfterGen && !api.isBusy()) {
      contextRefreshPendingAfterGen = false;
      updateContextIndicator(false, false);
    }
  });
}

// ─── Suggestions Explorer State ──────────────────────────────────────
let moreSuggestionsAbortController = null;
let moreSuggestionsContext = { character: null, session: null, msgElement: null };
let generatedSuggestionsHistory = [];

// ─── Floating Streaming Cursor ───────────────────────────────────────
// A single absolutely-positioned cursor element that glides smoothly
// to the end of the last rendered word using CSS transition.

let _chatCursor = null;
let _chatCursorRafId = null;

function getOrCreateChatCursor() {
  if (!_chatCursor || !_chatCursor.isConnected) {
    _chatCursor = document.createElement('span');
    _chatCursor.className = 'streaming-cursor streaming-cursor--float';
    document.body.appendChild(_chatCursor);
  }
  return _chatCursor;
}

function repositionChatCursor(contentEl) {
  if (_chatCursorRafId) cancelAnimationFrame(_chatCursorRafId);
  _chatCursorRafId = requestAnimationFrame(() => {
    const cursor = _chatCursor;
    if (!cursor || !cursor.isConnected) return;

    // Walk the contentEl to find the last visible text node
    const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => node.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    });
    let lastTextNode = null;
    while (walker.nextNode()) lastTextNode = walker.currentNode;

    if (lastTextNode) {
      const range = document.createRange();
      range.setStart(lastTextNode, lastTextNode.length);
      range.setEnd(lastTextNode, lastTextNode.length);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return; // not in viewport yet
      const cursorH = cursor.offsetHeight || 16;
      // position:fixed uses viewport coordinates — no scroll offset needed
      cursor.style.transform = `translate(${rect.right}px, ${rect.top + (rect.height - cursorH) / 2}px)`;
    }
  });
}

function removeChatCursor() {
  if (_chatCursorRafId) { cancelAnimationFrame(_chatCursorRafId); _chatCursorRafId = null; }
  if (_chatCursor && _chatCursor.isConnected) _chatCursor.remove();
  _chatCursor = null;
}

// ─── Action Button States (Send / Stop / Skip) ───────────────────────

let chatButtonState = 'send';
let btnActionAnimTimeout = null;

export function setChatActionState(newState) {
  if (!btnSend) return;
  const oldState = chatButtonState;
  chatButtonState = newState;

  if (btnActionAnimTimeout) {
    clearTimeout(btnActionAnimTimeout);
    btnActionAnimTimeout = null;
  }

  if (btnStop) {
    btnStop.classList.add('hidden');
    btnStop.style.display = 'none';
  }

  btnSend.classList.remove('hidden');

  if (newState === 'stop') {
    btnSend.classList.remove('state-send', 'state-skip', 'anim-dip-skip', 'anim-skip-to-send');
    btnSend.classList.add('state-stop');
    btnSend.title = 'Stop generation';
  } else if (newState === 'skip') {
    btnSend.classList.remove('state-send', 'state-stop', 'anim-skip-to-send');
    btnSend.classList.add('state-skip');
    btnSend.title = 'Skip animation';

    if (oldState === 'stop') {
      // Single bounce press & release effect
      btnSend.classList.add('anim-dip-skip');
      btnActionAnimTimeout = setTimeout(() => {
        btnSend.classList.remove('anim-dip-skip');
        btnActionAnimTimeout = null;
      }, 400);
    }
  } else if (newState === 'send') {
    btnSend.classList.remove('state-stop', 'anim-dip-skip');

    if (oldState === 'skip') {
      // Smooth 180° rotation & color transition to Send
      btnSend.classList.remove('state-skip');
      btnSend.classList.add('state-send', 'anim-skip-to-send');
      btnSend.title = 'Send';
      btnActionAnimTimeout = setTimeout(() => {
        btnSend.classList.remove('anim-skip-to-send');
        btnActionAnimTimeout = null;
      }, 500);
    } else {
      btnSend.classList.remove('state-skip', 'anim-skip-to-send');
      btnSend.classList.add('state-send');
      btnSend.title = 'Send';
    }
  }
}

export function skipStreamingAnimation() {
  const assistantMsgs = messagesContainer ? messagesContainer.querySelectorAll('.message.assistant') : [];
  if (assistantMsgs.length > 0) {
    const lastMsgEl = assistantMsgs[assistantMsgs.length - 1];
    const contentEl = lastMsgEl.querySelector('.message-text');
    if (contentEl && contentEl._revealInterval) {
      contentEl._isFastForwarding = true;
      smoothScrollChatToBottom(350);
      return;
    }
    if (contentEl) {
      const rawLimit = contentEl._rawCharCount || 999999;
      contentEl._revealProgress = rawLimit + 20;
      contentEl.style.setProperty('--reveal-progress', (rawLimit + 20) + 'ch');
      contentEl.classList.add('stream-finished');
      const revealSpans = contentEl.querySelectorAll('.word-reveal');
      revealSpans.forEach(span => span.classList.add('revealed'));

      if (contentEl._onRevealFinish) {
        const onFinish = contentEl._onRevealFinish;
        contentEl._onRevealFinish = null;
        onFinish();
      }
    }
  }
  smoothScrollChatToBottom(350);
  setChatActionState('send');
}

// ─── Init ───────────────────────────────────────────────────────────

export function initChat() {
  messagesContainer = document.getElementById('chat-messages');

  window.addEventListener('local-sync-applied', async () => {
    chatStore.clearCache();
    memoryService.clearCache();
    noveltyLedgerService.clearCache();
    if (appState.currentCharacter) {
      await chatStore.loadForCharacter(appState.currentCharacter.id);
      try {
        await memoryService.loadForCharacter(appState.currentCharacter.id);
      } catch (err) {
        console.warn('Failed to reload character memories:', err);
      }
      try {
        await noveltyLedgerService.loadForCharacter(appState.currentCharacter.id, true);
      } catch (err) {
        console.warn('Failed to reload character novelty ledger:', err);
      }
      updateChatHistory();
  updateRegenerateVisibility();
  updateContinueVisibility();
      if (appState.currentChat) {
        const updatedSession = chatStore.getSessions(appState.currentCharacter.id)
          .find(s => s.id === appState.currentChat.id);
        if (updatedSession) {
          chatStore.setCurrentSession(updatedSession);
          loadChat(updatedSession);
        }
      }
    }
  });
  messageInput = document.getElementById('message-input');
  chatDiceContainer = document.getElementById('chat-dice-container');
  chatDicePillText = document.getElementById('chat-dice-pill-text');
  chatDiceMaxSelect = document.getElementById('chat-dice-max-select');
  btnCancelDice = document.getElementById('btn-cancel-dice');

  if (chatDiceMaxSelect) {
    chatDiceMaxSelect.innerHTML = '';
    for (let i = DICE_MIN_SIDES; i <= DICE_MAX_SIDES; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `1–${i}`;
      chatDiceMaxSelect.appendChild(opt);
    }
    chatDiceMaxSelect.value = String(clampDiceMaxSides(settingsStore.get().dice_max_sides));
    chatDiceMaxSelect.addEventListener('change', async (e) => {
      e.stopPropagation();
      const newMax = clampDiceMaxSides(chatDiceMaxSelect.value);
      await settingsStore.save({ ...settingsStore.get(), dice_max_sides: newMax });
      await activatePendingDiceRoll(newMax);
      messageInput?.focus();
    });
  }

  if (btnCancelDice) {
    btnCancelDice.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearPendingDiceRoll();
      messageInput?.focus();
    });
  }

  attachSlashCommandMenu(
    messageInput,
    () => getChatSlashCommands(settingsStore.get(), false),
    {
      onSelect: (cmd) => {
        if (cmd.command === DICE_COMMAND) {
          messageInput.value = '';
          autoResizeTextarea(messageInput);
          updateChatDockLayout();
          activatePendingDiceRoll();
          updateContextIndicator(true);
          return true;
        }
        return false;
      }
    }
  );

  window.addEventListener('settings-updated', () => {
    sessionBaseTokensCache.clear();
    tokenCountCache.clear();
    updateContextIndicator();
  });

  window.addEventListener('novelty-ledger-updated', () => {
    sessionBaseTokensCache.clear();
    tokenCountCache.clear();
    updateContextIndicator();
    if (inputSettingsPopover && !inputSettingsPopover.classList.contains('hidden')) {
      renderInputSettings();
    }
  });

  window.addEventListener('novelty-ledger-toggle-changed', () => {
    sessionBaseTokensCache.clear();
    tokenCountCache.clear();
    updateContextIndicator(true);
    if (inputSettingsPopover && !inputSettingsPopover.classList.contains('hidden')) {
      renderInputSettings();
    }
  });
  btnSend = document.getElementById('btn-send');
  btnStop = document.getElementById('btn-stop');
  emptyState = document.getElementById('empty-state');
  headerCharName = document.getElementById('header-char-name');
  headerCharStatus = document.getElementById('header-char-status');
  headerAvatar = document.getElementById('header-avatar');
  charMorphContainer = document.getElementById('current-character-info');
  charMorphTrigger = document.getElementById('char-morph-trigger');
  btnCloseCharMorph = document.getElementById('btn-close-char-morph');
  charMorphPhoto = document.getElementById('char-morph-photo');
  charMorphName = document.getElementById('char-morph-name');
  charMorphNotesBox = document.getElementById('char-morph-notes-box');
  charMorphNotesBadge = document.getElementById('char-morph-notes-badge');
  charMorphNotesPreview = document.getElementById('char-morph-notes-preview');
  charMorphNotesFull = document.getElementById('char-morph-notes-full');
  btnCharMorphEdit = document.getElementById('btn-char-morph-edit');

  if (charMorphTrigger) {
    charMorphTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!appState.currentCharacter) return;
      if (charMorphContainer?.classList.contains('open')) {
        closeCharMorph();
      } else {
        openCharMorph();
      }
    });
  }

  if (charMorphContainer) {
    charMorphContainer.addEventListener('mouseenter', () => {
      const char = appState.currentCharacter;
      if (char) {
        localStorage.setItem('seen_an_hover_' + char.id, 'true');
        if (headerCharStatus && headerCharStatus.textContent === "Author's Notes available") {
          headerCharStatus.textContent = 'Click to expand';
        }
      }
    });

    charMorphContainer.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  if (btnCloseCharMorph) {
    btnCloseCharMorph.addEventListener('click', (e) => {
      e.stopPropagation();
      closeCharMorph();
    });
  }

  if (charMorphNotesBox) {
    charMorphNotesBox.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleCharMorphFullStage();
    });
  }

  if (btnCharMorphEdit) {
    btnCharMorphEdit.addEventListener('click', async (e) => {
      e.stopPropagation();
      closeCharMorph();
      if (appState.currentCharacter) {
        const { openCharacterEditor } = await import('./character-panel.js');
        openCharacterEditor(appState.currentCharacter);
      }
    });
  }

  document.addEventListener('click', () => {
    if (charMorphContainer?.classList.contains('open')) {
      closeCharMorph();
    }
  });

  btnInputSettings = document.getElementById('btn-input-settings');
  inputSettingsPopover = document.getElementById('input-settings-popover');


  // Bind Context Indicator and Breakdown Modal Elements
  contextIndicator = document.getElementById('context-indicator');
  donutSegment = document.getElementById('donut-segment');
  contextDetailsModal = document.getElementById('context-details-modal');
  contextModalBackdrop = document.getElementById('context-modal-backdrop');
  btnCloseContextDetails = document.getElementById('btn-close-context-details');
  btnCloseContextModalFooter = document.getElementById('btn-close-context-modal-footer');
  contextTotalInfo = document.getElementById('context-total-info');
  contextFreeInfo = document.getElementById('context-free-info');
  barCharCard = document.getElementById('bar-char-card');
  barSystemPrompt = document.getElementById('bar-system-prompt');
  barMemoryContext = document.getElementById('bar-memory-context');
  barAutoSummary = document.getElementById('bar-auto-summary');
  barChatHistory = document.getElementById('bar-chat-history');
  legendCharCard = document.getElementById('legend-char-card');
  legendSystemPrompt = document.getElementById('legend-system-prompt');
  legendMemoryContext = document.getElementById('legend-memory-context');
  legendAutoSummary = document.getElementById('legend-auto-summary');
  legendChatHistory = document.getElementById('legend-chat-history');
  badgeDetailsChar = document.getElementById('badge-details-char');
  badgeDetailsSystem = document.getElementById('badge-details-system');
  badgeDetailsMemory = document.getElementById('badge-details-memory');
  badgeDetailsSummary = document.getElementById('badge-details-summary');
  badgeDetailsHistory = document.getElementById('badge-details-history');
  contentDetailsChar = document.getElementById('content-details-char');
  contentDetailsSystem = document.getElementById('content-details-system');
  contentDetailsMemory = document.getElementById('content-details-memory');
  contentDetailsSummary = document.getElementById('content-details-summary');
  contentDetailsHistory = document.getElementById('content-details-history');

  btnSummarySettings = document.getElementById('btn-summary-settings');
  summarySettingsDropdown = document.getElementById('summary-settings-dropdown');
  chkSummaryThinking = document.getElementById('chk-summary-thinking');
  selectSummaryLength = document.getElementById('select-summary-length');
  selectSummaryMode = document.getElementById('select-summary-mode');
  btnAutoSummarizeAll = document.getElementById('btn-auto-summarize-all');
  btnAddSummaryChunk = document.getElementById('btn-add-summary-chunk');
  btnRevertAutoSummary = document.getElementById('btn-revert-auto-summary');
  summaryChunksList = document.getElementById('summary-chunks-list');
  autoSummaryRecommendation = document.getElementById('auto-summary-recommendation');
  btnRecHide = document.getElementById('btn-rec-hide');
  btnRecEnable = document.getElementById('btn-rec-enable');

  // Context indicator click -> open modal
  if (contextIndicator) {
    contextIndicator.addEventListener('click', () => {
      const session = appState.currentChat;
      if (!session) return;
      populateContextDetailsModal(session);
      openWindow(contextDetailsModal);
    });
  }

  // Refresh context breakdown click -> force recalculate via API
  const btnRefreshContext = document.getElementById('btn-refresh-context');
  if (btnRefreshContext) {
    btnRefreshContext.addEventListener('click', async () => {
      const session = appState.currentChat;
      if (!session) return;

      const refreshIcon = btnRefreshContext.querySelector('svg');
      if (refreshIcon) refreshIcon.classList.add('spin-animation');
      btnRefreshContext.setAttribute('disabled', 'true');

      try {
        // Clear caches for this session
        sessionBaseTokensCache.delete(session.id);
        for (const key of sessionHistoryTokensCache.keys()) {
          if (key.startsWith(session.id + '::')) {
            sessionHistoryTokensCache.delete(key);
            sessionHistoryItemsCache.delete(key);
          }
        }

        // Force full recalculation
        await updateContextIndicator(false, true);

        // Re-populate modal contents
        populateContextDetailsModal(session);
      } catch (err) {
        console.error('Failed to refresh context breakdown:', err);
      } finally {
        if (refreshIcon) refreshIcon.classList.remove('spin-animation');
        btnRefreshContext.removeAttribute('disabled');
      }
    });
  }

  // Modal close handlers
  const closeContextModal = () => {
    if (summarySettingsDropdown) summarySettingsDropdown.classList.add('hidden');
    closeWindow(contextDetailsModal);
  };
  if (btnCloseContextDetails) btnCloseContextDetails.addEventListener('click', closeContextModal);
  if (btnCloseContextModalFooter) btnCloseContextModalFooter.addEventListener('click', closeContextModal);
  if (contextModalBackdrop) contextModalBackdrop.addEventListener('click', closeContextModal);

  // Escape key closes dropdown first, otherwise closes context modal
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && contextDetailsModal && !contextDetailsModal.classList.contains('hidden')) {
      if (summarySettingsDropdown && !summarySettingsDropdown.classList.contains('hidden')) {
        summarySettingsDropdown.classList.add('hidden');
      } else {
        closeContextModal();
      }
    }
  });

  // Left navigation tabs (matches GenAI Context Breakdown)
  const charCtxNav = document.getElementById('char-ctx-nav');
  if (charCtxNav && contextDetailsModal) {
    charCtxNav.addEventListener('click', (e) => {
      const btn = e.target.closest('.genai-ctx-nav-item');
      if (!btn || !btn.dataset.tab) return;
      const tabName = btn.dataset.tab;
      charCtxNav.querySelectorAll('.genai-ctx-nav-item').forEach(item => {
        item.classList.toggle('active', item.dataset.tab === tabName);
      });
      contextDetailsModal.querySelectorAll('.genai-ctx-tab').forEach(panel => {
        panel.classList.toggle('active', panel.id === `char-ctx-tab-${tabName}`);
      });
    });
  }

  // Accordion Expand/Collapse logic with chevron rotation
  const setupAccordion = (headerId, contentId) => {
    const header = document.getElementById(headerId);
    const content = document.getElementById(contentId);
    if (header && content) {
      const toggle = () => {
        const isHidden = content.classList.toggle('hidden');
        const panel = header.closest('.genai-ctx-panel');
        if (panel) panel.classList.toggle('is-open', !isHidden);
      };
      header.addEventListener('click', toggle);
      if (header.getAttribute('role') === 'button') {
        header.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggle();
          }
        });
      }
    }
  };
  setupAccordion('header-details-char', 'content-details-char');
  setupAccordion('header-details-system', 'content-details-system');
  setupAccordion('header-details-memory', 'content-details-memory');
  setupAccordion('header-details-summary', 'content-details-summary');
  setupAccordion('header-details-history', 'content-details-history');
  setupAccordion('header-details-lorebooks', 'content-details-lorebooks');

  // ─── Auto Summary: Settings & Add Chunks ──────────────────────────────
  if (btnSummarySettings && summarySettingsDropdown) {
    btnSummarySettings.addEventListener('click', (e) => {
      e.stopPropagation();
      summarySettingsDropdown.classList.toggle('hidden');
    });

    document.addEventListener('click', (e) => {
      if (summarySettingsDropdown && !summarySettingsDropdown.classList.contains('hidden')) {
        if (!summarySettingsDropdown.contains(e.target) && !btnSummarySettings.contains(e.target)) {
          summarySettingsDropdown.classList.add('hidden');
        }
      }
    });
  }

  const chkSummaryThinkingTab = document.getElementById('chk-summary-thinking-tab');
  const selectSummaryLengthTab = document.getElementById('select-summary-length-tab');
  const selectSummaryModeTab = document.getElementById('select-summary-mode-tab');

  const bindSummarySettingCheckbox = (el, mirror) => {
    if (!el) return;
    el.addEventListener('change', (e) => {
      settingsStore.set({ summary_thinking_enabled: e.target.checked });
      if (mirror) mirror.checked = e.target.checked;
    });
  };
  const bindSummarySettingSelect = (el, mirror, key) => {
    if (!el) return;
    el.addEventListener('change', (e) => {
      settingsStore.set({ [key]: e.target.value });
      if (mirror) mirror.value = e.target.value;
    });
  };
  bindSummarySettingCheckbox(chkSummaryThinking, chkSummaryThinkingTab);
  bindSummarySettingCheckbox(chkSummaryThinkingTab, chkSummaryThinking);
  bindSummarySettingSelect(selectSummaryLength, selectSummaryLengthTab, 'summary_length');
  bindSummarySettingSelect(selectSummaryLengthTab, selectSummaryLength, 'summary_length');
  bindSummarySettingSelect(selectSummaryMode, selectSummaryModeTab, 'summary_injection_mode');
  bindSummarySettingSelect(selectSummaryModeTab, selectSummaryMode, 'summary_injection_mode');

  // Helper: compute the next chunk window and generate a summary chunk
  async function addSummaryChunk(session, character, silent = false) {
    const settings = settingsStore.get();
    const userName = resolveChatUserName(session);
    const characterName = character.name;
    const chunkSize = settings.summary_chunk_size || 10;
    const summaryLength = settings.summary_length || 'default';
    const enableThinking = settings.summary_thinking_enabled ?? false;

    // First 3 messages are always kept verbatim — never summarized
    const KEEP_FIRST = 3;
    // Last 6 messages are always kept verbatim — never summarized
    const KEEP_LAST = 6;

    const promptMessages = (session.messages || []).filter(m => !m.isBtw);
    const chunks = session.summaryChunks || [];
    const lastChunk = chunks[chunks.length - 1];

    // Start of next chunk: right after the last summarized message, or from msg index 3
    let startIndex;
    if (lastChunk) {
      const idx = promptMessages.findIndex(m => m.id === lastChunk.endMsgId);
      startIndex = idx !== -1 ? idx + 1 : KEEP_FIRST;
    } else {
      startIndex = KEEP_FIRST;
    }

    // End of available window: exclude last 6 messages
    const maxEnd = promptMessages.length - KEEP_LAST;

    if (startIndex >= maxEnd) {
      if (!silent) showToast('Not enough new messages to summarize (last 6 are always kept).', 'info');
      return false;
    }

    // Take up to chunkSize messages
    const endIndex = Math.min(startIndex + chunkSize, maxEnd);
    const newMessages = promptMessages.slice(startIndex, endIndex);

    if (newMessages.length === 0) {
      if (!silent) showToast('No messages available for a new summary chunk.', 'info');
      return false;
    }

    const summaryText = await api.generateChatSummary('', newMessages, userName, characterName, {
      summaryLength,
      enableThinking
    });

    const newChunk = {
      id: Date.now().toString() + '_' + Math.random().toString(36).substring(2, 6),
      text: stripThinkingTags(summaryText).trim(),
      startMsgId: promptMessages[startIndex].id,
      endMsgId: promptMessages[endIndex - 1].id
    };

    if (!session.summaryChunks) session.summaryChunks = [];
    session.summaryChunks.push(newChunk);

    await chatStore.saveSession(session);
    return true;
  }

  const btnAutoSummarizeAllTab = document.getElementById('btn-auto-summarize-all-tab');
  const btnAddSummaryChunkTab = document.getElementById('btn-add-summary-chunk-tab');
  const btnRevertAutoSummaryTab = document.getElementById('btn-revert-auto-summary-tab');
  const btnRevertAutoSummaryFooter = document.getElementById('btn-revert-auto-summary-footer');

  const setSummaryButtonsDisabled = (disabled) => {
    [btnAutoSummarizeAll, btnAutoSummarizeAllTab, btnAddSummaryChunk, btnAddSummaryChunkTab, btnRevertAutoSummary, btnRevertAutoSummaryTab].forEach(btn => {
      if (btn) btn.disabled = disabled;
    });
    if (btnRevertAutoSummaryFooter) {
      const hasChunks = (appState.currentChat?.summaryChunks?.length || 0) > 0;
      btnRevertAutoSummaryFooter.disabled = disabled || !hasChunks;
    }
  };

  const handleAutoSummarizeAll = async (e) => {
    if (e) e.stopPropagation();
    const session = appState.currentChat;
    const character = appState.currentCharacter;
    if (!session || !character) return;

    if (!session.messages || session.messages.length === 0) {
      showToast('No messages to summarize.', 'info');
      return;
    }

    // Calculate context breakdown and summary needs based on 70% threshold
    const breakdown = await computeContextAndTrimHistory(character, session);
    let needs = calculateSummaryNeeds(session, breakdown.maxContext, breakdown.fullContextTokens, breakdown.unsummarizedMessages);

    if (!needs.needsMore) {
      const usedPct = Math.round(((breakdown.fullContextTokens || breakdown.baseTokens) / breakdown.maxContext) * 100);
      showToast(`Context usage is ${usedPct}% (below 70% threshold). No summary needed!`, 'info');
      return;
    }

    setSummaryButtonsDisabled(true);

    let createdCount = 0;
    try {
      while (needs.needsMore) {
        const progressText = `… ${needs.doneCount}/${needs.totalNeeded}`;
        if (btnAutoSummarizeAll) btnAutoSummarizeAll.textContent = progressText;
        if (btnAutoSummarizeAllTab) btnAutoSummarizeAllTab.textContent = progressText;
        const ok = await addSummaryChunk(session, character, true);
        if (!ok) break;
        createdCount++;

        const freshBreakdown = await computeContextAndTrimHistory(character, session);
        needs = calculateSummaryNeeds(session, freshBreakdown.maxContext, freshBreakdown.fullContextTokens, freshBreakdown.unsummarizedMessages);
        await updateContextIndicator(false, true);
        populateContextDetailsModal(session);
      }
      if (createdCount > 0) {
        showToast(`Generated ${createdCount} summary chunk(s)! Context usage reduced below 70%.`, 'success');
      }
    } catch (err) {
      console.error('Failed auto summarization loop:', err);
      showToast('Auto summarization failed: ' + err.message, 'error');
    } finally {
      setSummaryButtonsDisabled(false);
      populateContextDetailsModal(session);
    }
  };

  if (btnAutoSummarizeAll) btnAutoSummarizeAll.addEventListener('click', handleAutoSummarizeAll);
  if (btnAutoSummarizeAllTab) btnAutoSummarizeAllTab.addEventListener('click', handleAutoSummarizeAll);

  const handleAddSummaryChunk = async (e) => {
    if (e) e.stopPropagation();
    const session = appState.currentChat;
    const character = appState.currentCharacter;
    if (!session || !character) return;

    if (session.messages.length === 0) {
      showToast('No messages to summarize.', 'info');
      return;
    }

    const origOverviewText = btnAddSummaryChunk ? btnAddSummaryChunk.textContent : '+';
    const origTabText = btnAddSummaryChunkTab ? btnAddSummaryChunkTab.textContent : '+ Add Chunk';
    if (btnAddSummaryChunk) {
      btnAddSummaryChunk.disabled = true;
      btnAddSummaryChunk.textContent = '…';
    }
    if (btnAddSummaryChunkTab) {
      btnAddSummaryChunkTab.disabled = true;
      btnAddSummaryChunkTab.textContent = 'Summarizing…';
    }

    try {
      const ok = await addSummaryChunk(session, character, false);
      if (ok) {
        showToast('Summary chunk added!', 'success');
        await updateContextIndicator(false, true);
        populateContextDetailsModal(session);
      }
    } catch (err) {
      console.error('Failed to add summary chunk:', err);
      showToast('Summarization failed: ' + err.message, 'error');
    } finally {
      if (btnAddSummaryChunk) {
        btnAddSummaryChunk.disabled = false;
        btnAddSummaryChunk.textContent = origOverviewText;
      }
      if (btnAddSummaryChunkTab) {
        btnAddSummaryChunkTab.disabled = false;
        btnAddSummaryChunkTab.textContent = origTabText;
      }
    }
  };

  if (btnAddSummaryChunk) btnAddSummaryChunk.addEventListener('click', handleAddSummaryChunk);
  if (btnAddSummaryChunkTab) btnAddSummaryChunkTab.addEventListener('click', handleAddSummaryChunk);

  const handleRevertAutoSummary = async (e) => {
    if (e) e.stopPropagation();
    const session = appState.currentChat;
    if (!session || !(session.summaryChunks && session.summaryChunks.length > 0)) return;

    const confirmed = await showConfirm('Revert Auto Summary', 'Are you sure you want to delete all summary chunks and restore the full message history in context?');
    if (!confirmed) return;

    session.summaryChunks = [];
    await chatStore.saveSession(session);
    showToast('All summary chunks removed.', 'info');

    await updateContextIndicator(false, true);
    populateContextDetailsModal(session);
  };

  if (btnRevertAutoSummary) btnRevertAutoSummary.addEventListener('click', handleRevertAutoSummary);
  if (btnRevertAutoSummaryTab) btnRevertAutoSummaryTab.addEventListener('click', handleRevertAutoSummary);
  if (btnRevertAutoSummaryFooter) btnRevertAutoSummaryFooter.addEventListener('click', handleRevertAutoSummary);

  // Recommendation Popover Actions
  if (btnRecHide) {
    btnRecHide.addEventListener('click', () => {
      const session = appState.currentChat;
      if (session) {
        session._autoSummaryDismissed = true;
      }
      if (autoSummaryRecommendation) {
        autoSummaryRecommendation.classList.add('hidden');
      }
    });
  }

  if (btnRecEnable) {
    btnRecEnable.addEventListener('click', async () => {
      const session = appState.currentChat;
      const character = appState.currentCharacter;
      if (!session || !character) return;

      if (session.messages.length === 0) {
        showToast('No messages to summarize.', 'info');
        return;
      }

      if (autoSummaryRecommendation) {
        autoSummaryRecommendation.classList.add('hidden');
      }

      showToast('Summarizing chat history...', 'info');

      try {
        const ok = await addSummaryChunk(session, character);
        if (ok) {
          showToast('Auto Summary enabled!', 'success');
          await updateContextIndicator(false, true);
        }
      } catch (err) {
        console.error('Failed to enable auto summary:', err);
        showToast('Failed to generate summary: ' + err.message, 'error');
      }
    });
  }

  // Action button (Send / Stop / Skip)
  btnSend.addEventListener('click', () => {
    if (chatButtonState === 'skip') {
      skipStreamingAnimation();
    } else if (chatButtonState === 'stop') {
      stopGeneration();
    } else {
      sendMessage();
    }
  });

  messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (chatButtonState === 'skip') {
        skipStreamingAnimation();
      } else if (chatButtonState === 'stop') {
        // active generation, ignore or stop
      } else {
        sendMessage();
      }
    }
  });

  // Auto-resize input and update floating glass dock layout
  messageInput.addEventListener('input', () => {
    updateChatDockLayout();
    
    // Recount context tokens debounced on typing
    updateContextIndicator(true);

    // Abort pending suggestions generation if any
    if (appState.suggestionsAbortController) {
      appState.suggestionsAbortController.abort();
      appState.suggestionsAbortController = null;
    }

    // Fade out continuation options when typing
    if (messageInput.value.trim().length > 0) {
      const options = messagesContainer.querySelectorAll('.continuation-options:not(.fade-out)');
      options.forEach(opt => {
        opt.classList.add('fade-out');
        setTimeout(() => opt.remove(), 400); // match animation duration

        // Also clear options from the store for the corresponding message
        const msgEl = opt.closest('.message');
        if (msgEl) {
          const msgId = msgEl.dataset.messageId;
          const session = chatStore.getCurrentSession();
          if (session) {
            const msg = session.messages.find(m => m.id === msgId);
            if (msg) {
              delete msg.options;
              chatStore.saveCurrentSession();
            }
          }
        }
      });
    }
  });

  // Stop generation
  btnStop.addEventListener('click', stopGeneration);

  // Global click delegation for character mentions in chat
  messagesContainer.addEventListener('click', (e) => {
    const mention = e.target.closest('.char-mention');
    if (mention) {
      const charName = mention.getAttribute('data-char-name');
      const cleanedName = cleanCharacterName(charName);
      
      // 1. Look up in active game characters
      const game = gameStore.get();
      if (game && game.characters) {
        const char = game.characters.find(c => cleanCharacterName(c.name).toLowerCase() === cleanedName.toLowerCase());
        if (char) {
          showCharacterTooltip(mention, char);
          return;
        }
      }
      
      // 2. Fallback to global chatbot directory
      const globalChars = characterStore.getAll();
      const globalChar = globalChars.find(c => cleanCharacterName(c.name).toLowerCase() === cleanedName.toLowerCase());
      if (globalChar) {
        showCharacterTooltip(mention, globalChar);
      }
    }
  });

  // New chat button
  document.getElementById('btn-new-chat').addEventListener('click', () => {
    if (!appState.currentCharacter) {
      showToast('Select a character first', 'error');
      return;
    }
    startNewChat();
  });

  // Chat History Toggle
  const btnToggleHistory = document.getElementById('btn-toggle-history');
  if (btnToggleHistory) {
    let historyToggleSeq = 0;
    let historyAnimTimer = null;

    btnToggleHistory.addEventListener('click', () => {
      const section = btnToggleHistory.closest('.sidebar-section');
      if (!section) return;

      const seq = ++historyToggleSeq;
      if (historyAnimTimer) {
        clearTimeout(historyAnimTimer);
        historyAnimTimer = null;
      }

      const willCollapse = !section.classList.contains('collapsed');
      const startH = section.getBoundingClientRect().height;

      // Measure target height at rest without CSS transitions
      section.style.transition = 'none';
      section.style.height = '';
      section.style.flex = '';
      section.classList.remove('is-animating');
      section.classList.toggle('collapsed', willCollapse);
      const endH = section.getBoundingClientRect().height;

      // Restore starting visual state immediately before animating
      section.classList.toggle('collapsed', !willCollapse);
      section.classList.add('is-animating');
      section.style.flex = '0 0 auto';
      section.style.height = `${startH}px`;
      void section.offsetHeight;

      // Trigger smooth height + inner opacity/transform transition
      section.classList.toggle('collapsed', willCollapse);
      section.style.transition = 'height 0.34s cubic-bezier(0.16, 1, 0.3, 1)';
      section.style.height = `${endH}px`;

      const finish = () => {
        if (seq !== historyToggleSeq) return;
        if (historyAnimTimer) {
          clearTimeout(historyAnimTimer);
          historyAnimTimer = null;
        }
        section.removeEventListener('transitionend', onTransitionEnd);
        section.classList.remove('is-animating');
        section.style.transition = '';
        section.style.height = '';
        section.style.flex = '';
      };

      const onTransitionEnd = (e) => {
        if (e.target === section && e.propertyName === 'height') {
          finish();
        }
      };

      section.addEventListener('transitionend', onTransitionEnd);
      historyAnimTimer = setTimeout(finish, 400);
    });
  }

  // Input Settings Popover
  if (btnInputSettings) {
    btnInputSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleInputSettings();
      // Hide other popover
      const chatPlusPopover = document.getElementById('chat-plus-popover');
      if (chatPlusPopover) chatPlusPopover.classList.add('hidden');
    });
  }

  // Chat Plus Popover
  const btnChatPlus = document.getElementById('btn-chat-plus');
  const chatPlusPopover = document.getElementById('chat-plus-popover');
  const btnChatToggleImagegen = document.getElementById('btn-chat-toggle-imagegen');
  const chatImagegenToggleCheck = document.getElementById('chat-imagegen-toggle-check');
  const btnChatToggleNamegen = document.getElementById('btn-chat-toggle-namegen');
  const chatNamegenToggleCheck = document.getElementById('chat-namegen-toggle-check');

  if (btnChatPlus && chatPlusPopover) {
    const chatPlusSlider = document.getElementById('chat-plus-slider');
    const btnChatPlusLorebooks = document.getElementById('btn-chat-plus-lorebooks');
    const btnChatLorebooksBack = document.getElementById('btn-chat-lorebooks-back');
    const btnChatLorebooksManage = document.getElementById('btn-chat-lorebooks-manage');
    const btnChatPlusKnowledge = document.getElementById('btn-chat-plus-knowledge');
    const btnChatKnowledgeBack = document.getElementById('btn-chat-knowledge-back');
    const btnChatKnowledgeManage = document.getElementById('btn-chat-knowledge-manage');
    const lorebooksSubView = document.getElementById('chat-plus-lorebooks-view');
    const knowledgeSubView = document.getElementById('chat-plus-knowledge-view');

    btnChatPlus.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = chatPlusPopover.classList.contains('hidden');
      if (isHidden) {
        const enabled = settingsStore.get().comfyui_enabled;
        if (chatImagegenToggleCheck) chatImagegenToggleCheck.checked = !!enabled;
        const namegenEnabled = settingsStore.get().namegen_enabled;
        if (chatNamegenToggleCheck) chatNamegenToggleCheck.checked = !!namegenEnabled;
        if (chatPlusSlider) chatPlusSlider.style.transform = 'translateX(0)';
        chatPlusPopover.classList.remove('hidden');
        if (inputSettingsPopover) inputSettingsPopover.classList.add('hidden');
        
        // Calculate initial height based on main panel
        const mainPanel = document.getElementById('chat-plus-main');
        if (mainPanel) chatPlusPopover.style.height = mainPanel.offsetHeight + 'px';
      } else {
        chatPlusPopover.classList.add('hidden');
      }
    });

    document.addEventListener('click', (e) => {
      if (chatPlusPopover && !chatPlusPopover.contains(e.target) && (!btnChatPlus || !btnChatPlus.contains(e.target))) {
        chatPlusPopover.classList.add('hidden');
        if (chatPlusSlider) chatPlusSlider.style.transform = 'translateX(0)';
      }
    });

    const updateChatPlusHeight = (targetPageId) => {
      if (!chatPlusPopover) return;
      const targetEl = document.getElementById(targetPageId);
      if (targetEl) {
        chatPlusPopover.style.height = targetEl.offsetHeight + 'px';
      }
    };

    if (btnChatPlusLorebooks && chatPlusSlider) {
      btnChatPlusLorebooks.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (lorebooksSubView) lorebooksSubView.classList.remove('hidden');
        if (knowledgeSubView) knowledgeSubView.classList.add('hidden');
        chatPlusSlider.style.transform = 'translateX(-50%)';
        await window.renderChatLorebooksList();
        updateChatPlusHeight('chat-plus-lorebooks-view');
      });
    }
    
    if (btnChatLorebooksBack && chatPlusSlider) {
      btnChatLorebooksBack.addEventListener('click', (e) => {
        e.stopPropagation();
        chatPlusSlider.style.transform = 'translateX(0)';
        updateChatPlusHeight('chat-plus-main');
      });
    }

    if (btnChatPlusKnowledge && chatPlusSlider) {
      btnChatPlusKnowledge.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (lorebooksSubView) lorebooksSubView.classList.add('hidden');
        if (knowledgeSubView) knowledgeSubView.classList.remove('hidden');
        chatPlusSlider.style.transform = 'translateX(-50%)';
        await window.renderChatKnowledgeList();
        updateChatPlusHeight('chat-plus-knowledge-view');
      });
    }

    if (btnChatKnowledgeBack && chatPlusSlider) {
      btnChatKnowledgeBack.addEventListener('click', (e) => {
        e.stopPropagation();
        chatPlusSlider.style.transform = 'translateX(0)';
        updateChatPlusHeight('chat-plus-main');
      });
    }

    if (btnChatKnowledgeManage) {
      btnChatKnowledgeManage.addEventListener('click', (e) => {
        e.stopPropagation();
        chatPlusPopover.classList.add('hidden');
        if (window.renderSkills) window.renderSkills();
        openSettingsView('genai-skills', { fromExternal: true });
      });
    }

    if (btnChatLorebooksManage) {
      btnChatLorebooksManage.addEventListener('click', (e) => {
        e.stopPropagation();
        chatPlusPopover.classList.add('hidden');
        const modal = document.getElementById('lorebook-editor-modal');
        if (modal) {
          openWindow(modal);
          initLorebookButtons();
          renderLorebookEditorList();
        }
      });
    }

    const lorebookModal = document.getElementById('lorebook-editor-modal');
    const btnLorebookModalClose = document.getElementById('btn-lorebook-modal-close');
    if (btnLorebookModalClose && lorebookModal) {
      btnLorebookModalClose.addEventListener('click', () => {
        closeWindow(lorebookModal);
      });
    }
    lorebookModal?.querySelector('.modal-backdrop')?.addEventListener('click', () => {
      closeWindow(lorebookModal);
    });
  }

  // Define render functions on window so they can be called easily
  window.renderChatLorebooksList = async function() {
    const container = document.getElementById('chat-lorebooks-list');
    if (!container) return;
    
    const allBooks = await lorebookStore.load();
    const favBooks = allBooks.filter(b => b.favorite);
    
    container.innerHTML = '';
    
    if (favBooks.length === 0) {
      container.innerHTML = '<div style="padding: 12px; text-align: center; color: var(--text-tertiary); font-size: 12px;">No favorite lorebooks.</div>';
      return;
    }
    const activeSessionId = (typeof chatStore !== 'undefined' && chatStore.getCurrentSession()) ? chatStore.getCurrentSession().id : 'default';
    const activeState = await lorebookStore.getActiveLorebooksForSession(activeSessionId);
    
    favBooks.forEach(book => {
      const isActive = !!activeState[book.id];
      
      const btn = document.createElement('button');
      btn.className = 'dropdown-option';
      btn.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; border-radius: var(--radius-sm); border: none; background: transparent; cursor: pointer; width: 100%; text-align: left;';
      btn.innerHTML = `
        <span style="display: flex; flex-direction: column; align-items: flex-start; gap: 2px;">
          <span style="font-weight: 500; font-size: var(--text-sm); color: var(--text-primary);">${book.name}</span>
          <span style="font-size: 11px; color: var(--text-tertiary);">${book.entries?.length || 0} entries</span>
        </span>
        <label class="toggle-switch small" style="pointer-events: none; flex-shrink: 0;">
          <input type="checkbox" ${isActive ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      `;
      
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const activeSessionId = (typeof chatStore !== 'undefined' && chatStore.getCurrentSession()) ? chatStore.getCurrentSession().id : 'default';
        const newState = !isActive;
        activeState[book.id] = newState;
        try {
          await lorebookStore.setActiveLorebookForSession(activeSessionId, book.id, newState);
        } catch (e) {
          console.warn("Could not save active lorebooks", e);
        }
        window.renderChatLorebooksList();
        window.syncLorebookIndicators();
      });
      
      container.appendChild(btn);
    });
  };

  window.syncLorebookIndicators = async function() {
    const container = document.getElementById('active-lorebooks-container');
    if (!container) return;
    
    const allBooks = typeof lorebookStore !== 'undefined' ? lorebookStore.getAll() : [];
    const activeSessionId = (typeof chatStore !== 'undefined' && chatStore.getCurrentSession()) ? chatStore.getCurrentSession().id : 'default';
    const activeState = typeof lorebookStore !== 'undefined'
      ? await lorebookStore.getActiveLorebooksForSession(activeSessionId)
      : {};
    
    container.innerHTML = '';
    
    allBooks.forEach(book => {
      if (activeState[book.id]) {
        const el = document.createElement('div');
        // Wrap in a div that looks identical to thinking-effort-wrapper
        el.className = 'thinking-effort-wrapper'; 
        el.title = `Lorebook ON: ${book.name}`;
        el.innerHTML = `
          <button class="btn-thinking-effort" style="cursor: default; padding-right: 12px; display: flex; align-items: center; gap: 6px;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0;"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"></path><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"></path></svg>
            <span class="thinking-btn-label" style="display: block;">${escapeHtml(book.name)}</span>
          </button>
        `;
        container.appendChild(el);
      }
    });
  };

  window.renderChatKnowledgeList = async function() {
    const container = document.getElementById('chat-knowledge-list');
    if (!container) return;

    let allSkills = [];
    try {
      allSkills = await skillsStore.getSkills();
    } catch (e) {
      console.warn('Failed to load skills for Character Chat:', e);
    }

    const eligible = allSkills.filter(s => !s.is_default && !BUILTIN_GENAI_ONLY_SKILLS.has(s.filename));
    container.innerHTML = '';

    if (eligible.length === 0) {
      container.innerHTML = '<div style="padding: 12px; text-align: center; color: var(--text-tertiary); font-size: 12px;">No custom skills or knowledge folders yet.</div>';
      return;
    }

    const session = appState.currentChat || chatStore.getCurrentSession();
    const activeIds = getChatActiveKnowledgeSkillIds(session);

    eligible.forEach(skill => {
      const isActive = activeIds.includes(skill.filename);
      const subtitle = skill.is_folder
        ? `Folder · ${skill.file_count || 0} file${(skill.file_count || 0) === 1 ? '' : 's'}`
        : (skill.filename.toLowerCase().endsWith('.json') ? 'JSON skill' : 'Text skill');
      const iconSvg = skill.is_folder
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0;opacity:0.85;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0;opacity:0.75;"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>`;

      const btn = document.createElement('button');
      btn.className = 'dropdown-option';
      btn.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; border-radius: var(--radius-sm); border: none; background: transparent; cursor: pointer; width: 100%; text-align: left; gap: 8px;';
      btn.innerHTML = `
        <span style="display: flex; flex-direction: column; align-items: flex-start; gap: 2px; min-width: 0; flex: 1;">
          <span style="display: flex; align-items: center; gap: 6px; font-weight: 500; font-size: var(--text-sm); color: var(--text-primary); width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${iconSvg}<span style="overflow: hidden; text-overflow: ellipsis;">${escapeHtml(skill.name)}</span></span>
          <span style="font-size: 11px; color: var(--text-tertiary);">${escapeHtml(subtitle)}</span>
        </span>
        <label class="toggle-switch small" style="pointer-events: none; flex-shrink: 0;">
          <input type="checkbox" ${isActive ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      `;

      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const curSession = appState.currentChat || chatStore.getCurrentSession();
        if (!curSession) {
          showToast('Open a character chat first', 'info');
          return;
        }
        const curIds = getChatActiveKnowledgeSkillIds(curSession);
        const nextIds = isActive
          ? curIds.filter(id => id !== skill.filename)
          : [...curIds, skill.filename];
        curSession.active_knowledge_skills = nextIds;
        await chatStore.saveSession(curSession);
        await window.renderChatKnowledgeList();
        await window.syncKnowledgeIndicators();
        updateContextIndicator();
      });

      container.appendChild(btn);
    });
  };

  window.syncKnowledgeIndicators = async function() {
    const container = document.getElementById('active-knowledge-container');
    if (!container) return;

    const session = appState.currentChat || chatStore.getCurrentSession();
    const activeSkills = await getChatActiveKnowledgeSkills(session);
    container.innerHTML = '';

    activeSkills.forEach(skill => {
      const el = document.createElement('div');
      el.className = 'thinking-effort-wrapper';
      el.title = skill.is_folder
        ? `Knowledge Folder ON: ${skill.name} (${skill.file_count || 0} files · RAG Search)`
        : `Knowledge Skill ON: ${skill.name}`;
      const iconSvg = skill.is_folder
        ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0;"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`
        : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0;"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"/></svg>`;
      el.innerHTML = `
        <button class="btn-thinking-effort" style="cursor: default; padding-right: 12px; display: flex; align-items: center; gap: 6px;">
          ${iconSvg}
          <span class="thinking-btn-label" style="display: block;">${escapeHtml(skill.name)}</span>
        </button>
      `;
      container.appendChild(el);
    });

    if (window.updateFeaturesPodWidth) {
      window.updateFeaturesPodWidth();
    }
  };

  window.addEventListener('skills-updated', () => {
    if (window.syncKnowledgeIndicators) window.syncKnowledgeIndicators();
  });

    btnChatToggleImagegen.addEventListener('click', (e) => {
      e.stopPropagation();
      const current = settingsStore.get();
      const newVal = !current.comfyui_enabled;
      settingsStore.save({ ...current, comfyui_enabled: newVal });
      if (window.syncImageGenIndicators) {
        window.syncImageGenIndicators();
      } else {
        const chatInd = document.getElementById('chat-imagegen-indicator');
        const chatGear = document.getElementById('btn-imagegen-gear');
        if (chatInd) chatInd.classList.toggle('hidden', !newVal);
        if (chatGear) chatGear.classList.toggle('hidden', !newVal);
        if (chatImagegenToggleCheck) chatImagegenToggleCheck.checked = newVal;
      }
      setTimeout(() => chatPlusPopover.classList.add('hidden'), 350);
    });
    
    if (btnChatToggleNamegen) {
      btnChatToggleNamegen.addEventListener('click', (e) => {
        e.stopPropagation();
        const current = settingsStore.get();
        const newVal = !current.namegen_enabled;
        settingsStore.save({ ...current, namegen_enabled: newVal });
        if (chatNamegenToggleCheck) chatNamegenToggleCheck.checked = newVal;
        setTimeout(() => chatPlusPopover.classList.add('hidden'), 350);
      });
    }

  document.addEventListener('click', (e) => {
    if (inputSettingsPopover && !inputSettingsPopover.contains(e.target) && (!btnInputSettings || !btnInputSettings.contains(e.target))) {
      inputSettingsPopover.classList.add('hidden');
    }
  });

  // ─── Thinking Effort Button ──────────────────────────────────────────
  (function initThinkingEffortBtn() {
    const wrapper = document.getElementById('thinking-effort-wrapper');
    const btnMain = document.getElementById('btn-thinking-effort-main');
    const btnArrow = document.getElementById('btn-thinking-effort-arrow');
    const dropdown = document.getElementById('thinking-effort-dropdown');
    if (!wrapper || !btnArrow || !dropdown) return;

    function refreshThinkingEffortUI() {
      const settings = settingsStore.get();
      const isGlm53 = settings.selected_model_type === 'glm53';
      const isGlimmer15 = settings.selected_model_type === 'glimmer15';
      const isQwen4 = settings.selected_model_type === 'qwen4';
      const isPreserve = isGlm53 ? true : !!(settings.preserve_thinking ?? settings.genai_preserve_thinking);
      const preserveCheck = document.getElementById('chat-preserve-thinking-toggle-check');
      const preserveRow = document.getElementById('chat-preserve-thinking-toggle-row');
      if (preserveCheck) {
        preserveCheck.checked = isPreserve;
      }
      if (preserveRow) {
        preserveRow.classList.toggle('is-locked', isGlm53);
        preserveRow.title = isGlm53 ? 'Always enabled for GLM 5.3 (Preserved Thinking)' : '';
      }
      let effort = settings.reasoning_effort || 'none';
      const qwenEnabled = !isGlm53 && !isGlimmer15 && !isQwen4 && !!settings.qwen35_thinking_support;
      const gemmaStyleEnabled = !isGlm53 && !isGlimmer15 && !isQwen4 && !!((settings.selected_model_type === 'gemma4' || settings.gemma4_support) && settings.change_gemma4_thinking_style);
      const simplifiedEffort = qwenEnabled || gemmaStyleEnabled;

      if (isGlm53) {
        if (!['low', 'high', 'max'].includes(effort)) {
          effort = 'max';
          settingsStore.update('reasoning_effort', 'max');
        }
      } else if (isGlimmer15) {
        if (!['low', 'medium', 'high', 'xhigh'].includes(effort)) {
          effort = 'xhigh';
          settingsStore.update('reasoning_effort', 'xhigh');
        }
      } else if (isQwen4) {
        if (!['none', 'low', 'high', 'xhigh'].includes(effort)) {
          effort = 'high';
          settingsStore.update('reasoning_effort', 'high');
        }
      } else if (simplifiedEffort) {
        if (effort !== 'none' && effort !== 'medium' && effort !== 'high') {
          effort = 'none';
        }
      }

      const levelSpan = btnMain?.querySelector('.effort-level-label');
      if (!isGlm53 && !isGlimmer15 && effort === 'none') {
        wrapper.classList.remove('active');
        if (levelSpan) levelSpan.textContent = '';
      } else {
        wrapper.classList.add('active');
        if (levelSpan) {
          if (isGlm53) {
            levelSpan.textContent = effort === 'low' ? 'Low' : (effort === 'high' ? 'High' : 'Max');
          } else if (isGlimmer15 || isQwen4) {
            levelSpan.textContent = effort === 'xhigh' ? 'xHigh' : (effort.charAt(0).toUpperCase() + effort.slice(1));
          } else if (simplifiedEffort) {
            levelSpan.textContent = effort === 'medium' ? 'Lite' : 'High';
          } else {
            levelSpan.textContent = effort;
          }
        }
      }
      // Mark active option
      dropdown.querySelectorAll('.effort-option').forEach(opt => {
        const val = opt.dataset.value;
        if (isGlm53) {
          if (val === 'low') { opt.textContent = 'Low'; opt.style.display = ''; }
          else if (val === 'high') { opt.textContent = 'High'; opt.style.display = ''; }
          else if (val === 'max') { opt.textContent = 'Max'; opt.style.display = ''; }
          else { opt.style.display = 'none'; }
        } else if (isGlimmer15) {
          if (val === 'low') { opt.textContent = 'Low'; opt.style.display = ''; }
          else if (val === 'medium') { opt.textContent = 'Medium'; opt.style.display = ''; }
          else if (val === 'high') { opt.textContent = 'High'; opt.style.display = ''; }
          else if (val === 'xhigh') { opt.textContent = 'xHigh'; opt.style.display = ''; }
          else { opt.style.display = 'none'; }
        } else if (isQwen4) {
          if (val === 'none') { opt.textContent = 'Off'; opt.style.display = ''; }
          else if (val === 'low') { opt.textContent = 'Low'; opt.style.display = ''; }
          else if (val === 'high') { opt.textContent = 'High'; opt.style.display = ''; }
          else if (val === 'xhigh') { opt.textContent = 'xHigh'; opt.style.display = ''; }
          else { opt.style.display = 'none'; }
        } else if (simplifiedEffort) {
          if (val === 'none') { opt.textContent = 'Off'; opt.style.display = ''; }
          else if (val === 'medium') { opt.textContent = 'Lite'; opt.style.display = ''; }
          else if (val === 'high') { opt.textContent = 'High'; opt.style.display = ''; }
          else { opt.style.display = 'none'; }
        } else {
          if (val === 'none') opt.textContent = 'None';
          else if (val === 'minimal') opt.textContent = 'Minimal';
          else if (val === 'low') opt.textContent = 'Low';
          else if (val === 'medium') opt.textContent = 'Medium';
          else if (val === 'high') opt.textContent = 'High';
          else if (val === 'max') opt.textContent = 'Max';
          else if (val === 'xhigh') opt.textContent = 'xHigh';
          opt.style.display = '';
        }
        opt.classList.toggle('selected', val === effort);
      });
    }

    const preserveThinkingToggleRow = document.getElementById('chat-preserve-thinking-toggle-row');
    if (preserveThinkingToggleRow) {
      preserveThinkingToggleRow.addEventListener('click', (e) => {
        e.stopPropagation();
        const curSettings = settingsStore.get();
        const isGlm53 = curSettings.selected_model_type === 'glm53';
        if (isGlm53) return; // Cannot disable when GLM 5.3 is active
        const current = !!(curSettings.preserve_thinking ?? curSettings.genai_preserve_thinking);
        const nextPreserve = !current;
        settingsStore.save({
          ...curSettings,
          preserve_thinking: nextPreserve,
          genai_preserve_thinking: nextPreserve
        });
        const preserveSettingEl = document.getElementById('setting-preserve-thinking');
        if (preserveSettingEl) preserveSettingEl.checked = nextPreserve;
        refreshThinkingEffortUI();
        if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
      });
    }

    const toggleDropdown = (e) => {
      e.stopPropagation();
      const isHidden = dropdown.classList.contains('hidden');
      // Close other popovers
      if (inputSettingsPopover) inputSettingsPopover.classList.add('hidden');
      const chatPlusPopover = document.getElementById('chat-plus-popover');
      if (chatPlusPopover) chatPlusPopover.classList.add('hidden');
      dropdown.classList.toggle('hidden', !isHidden);
    };

    btnArrow.addEventListener('click', toggleDropdown);
    if (btnMain) {
      btnMain.addEventListener('click', (e) => {
        e.stopPropagation();
        const currentSettings = settingsStore.get();
        const currentEffort = currentSettings.reasoning_effort || 'none';
        const isGlm53 = currentSettings.selected_model_type === 'glm53';
        const isGlimmer15 = currentSettings.selected_model_type === 'glimmer15';
        const isQwen4 = currentSettings.selected_model_type === 'qwen4';
        const qwenEnabled = !isGlm53 && !isGlimmer15 && !isQwen4 && !!currentSettings.qwen35_thinking_support;
        const gemmaStyleEnabled = !isGlm53 && !isGlimmer15 && !isQwen4 && !!((currentSettings.selected_model_type === 'gemma4' || currentSettings.gemma4_support) && currentSettings.change_gemma4_thinking_style);
        const simplifiedEffort = qwenEnabled || gemmaStyleEnabled;

        if (isGlm53) {
          let nextEffort = 'max';
          if (currentEffort === 'low') nextEffort = 'high';
          else if (currentEffort === 'high') nextEffort = 'max';
          else nextEffort = 'low';
          settingsStore.save({ ...currentSettings, reasoning_effort: nextEffort, genai_reasoning_effort: nextEffort });
        } else if (isGlimmer15) {
          const order = ['low', 'medium', 'high', 'xhigh'];
          const idx = order.indexOf(currentEffort);
          const nextEffort = order[(idx + 1) % order.length];
          settingsStore.save({ ...currentSettings, reasoning_effort: nextEffort, genai_reasoning_effort: nextEffort });
        } else if (isQwen4) {
          const order = ['none', 'low', 'high', 'xhigh'];
          const idx = order.indexOf(currentEffort);
          const nextEffort = order[(idx + 1) % order.length];
          const updateData = { ...currentSettings, reasoning_effort: nextEffort, genai_reasoning_effort: nextEffort };
          if (currentEffort !== 'none') updateData.previous_reasoning_effort = currentEffort;
          settingsStore.save(updateData);
        } else if (currentEffort !== 'none') {
          settingsStore.save({ ...settingsStore.get(), reasoning_effort: 'none', previous_reasoning_effort: currentEffort });
        } else {
          let prev = settingsStore.get().previous_reasoning_effort || 'medium';
          if (simplifiedEffort && prev !== 'none' && prev !== 'medium' && prev !== 'high') {
            prev = 'medium';
          }
          settingsStore.save({ ...settingsStore.get(), reasoning_effort: prev });
        }
        if (dropdown) dropdown.classList.add('hidden');
        refreshThinkingEffortUI();
        if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
      });
    }

    dropdown.addEventListener('click', (e) => {
      const opt = e.target.closest('.effort-option');
      if (!opt) return;
      e.stopPropagation();
      const value = opt.dataset.value;
      if (!value || value === 'extended') return;
      const cur = settingsStore.get();
      const isGlm53 = cur.selected_model_type === 'glm53';
      const isGlimmer15 = cur.selected_model_type === 'glimmer15';
      const isQwen4 = cur.selected_model_type === 'qwen4';
      const updateData = { reasoning_effort: value };
      if (isGlm53 || isGlimmer15 || isQwen4) {
        updateData.genai_reasoning_effort = value;
      }
      if (value !== 'none') {
        updateData.previous_reasoning_effort = value;
      }
      settingsStore.save({ ...cur, ...updateData });
      dropdown.classList.add('hidden');
      refreshThinkingEffortUI();
      if (window.refreshGenAIThinkingEffortUI) window.refreshGenAIThinkingEffortUI();
    });

    document.addEventListener('click', (e) => {
      if (!wrapper.contains(e.target)) {
        dropdown.classList.add('hidden');
      }
    });

    refreshThinkingEffortUI();
    window.refreshThinkingEffortUI = refreshThinkingEffortUI;
  })();
  // ─────────────────────────────────────────────────────────────────────

  setupRightSidebarToggle();


  // Init Image Gen indicator based on saved settings and add click handler to open settings modal
  const _chatInd = document.getElementById('chat-imagegen-indicator');
  const _chatGear = document.getElementById('btn-imagegen-gear');
  if (_chatInd) {
    const _igEnabled = settingsStore.get().comfyui_enabled;
    _chatInd.classList.toggle('hidden', !_igEnabled);
    if (_chatGear) _chatGear.classList.toggle('hidden', !_igEnabled);
    
    _chatInd.addEventListener('click', (e) => {
      e.stopPropagation();
      openSettingsView('imagegen', { fromExternal: true });
    });

    if (_chatGear) {
      _chatGear.addEventListener('click', (e) => {
        e.stopPropagation();
        openSettingsView('imagegen', { fromExternal: true });
      });
    }
  }

  // ─── Floating Liquid Glass Dock (4 Pods) Engine ───────────────────
  function updateFeaturesPodWidth() {
    const pod = document.getElementById('chat-pod-features');
    const inner = document.getElementById('chat-pod-features-inner');
    if (!pod || !inner) return;

    // Measure visible in-flow children so open position:absolute dropdowns never inflate scrollWidth
    const style = getComputedStyle(pod);
    const horizontalInset =
      (parseFloat(style.paddingLeft) || 0) +
      (parseFloat(style.paddingRight) || 0) +
      (parseFloat(style.borderLeftWidth) || 0) +
      (parseFloat(style.borderRightWidth) || 0);

    const innerStyle = getComputedStyle(inner);
    const gap = parseFloat(innerStyle.columnGap || innerStyle.gap) || 0;
    let contentWidth = 0;
    let visibleCount = 0;
    for (const child of inner.children) {
      const cs = getComputedStyle(child);
      if (cs.display === 'none' || cs.position === 'absolute' || cs.position === 'fixed') continue;
      const childWidth = child.classList.contains('thinking-effort-wrapper')
        ? child.getBoundingClientRect().width
        : Math.max(child.getBoundingClientRect().width, child.scrollWidth);
      if (childWidth <= 0) continue;
      contentWidth += childWidth + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0);
      visibleCount++;
    }
    if (visibleCount > 1) contentWidth += gap * (visibleCount - 1);

    const measuredWidth = Math.ceil(contentWidth + horizontalInset);
    pod.style.setProperty('--features-pod-width', `${measuredWidth}px`);
  }
  window.updateFeaturesPodWidth = updateFeaturesPodWidth;

  // ─── Dock Stacking Logic with Robust Hysteresis ───────────────────
  function shouldDockStack() {
    const dock = document.getElementById('chat-input-dock');
    if (!dock || !messageInput) return false;

    const dockWidth = dock.clientWidth || 800;
    if (dockWidth < 580) return true; // Narrow container or GenAI panel open

    const val = messageInput.value || '';
    if (val.includes('\n')) return true; // Explicit newline always stacks

    if (!val.trim()) return false; // Completely empty input always returns to inline

    const currentlyStacked = dock.classList.contains('is-stacked');

    if (!currentlyStacked) {
      // INLINE -> STACKED:
      // In inline mode, the textarea is 24px high (single line).
      // Only stack if text wraps onto a second line (scrollHeight > 32px).
      return messageInput.scrollHeight > 32;
    } else {
      // STACKED -> INLINE:
      // Robust hysteresis: while the user is in stacked mode, stay stacked!
      // Only collapse back if text is deleted down below 15 characters without newlines,
      // which is guaranteed to fit comfortably inline without wrapping.
      return val.trim().length >= 15;
    }
  }

  // ─── Liquid Glass Dock Morphing Engine (Pure GPU FLIP Transform) ──
  function updateChatDockLayout(immediate = false) {
    const dock = document.getElementById('chat-input-dock');
    if (!dock || !messageInput) return;

    const shouldStack = shouldDockStack();
    const currentlyStacked = dock.classList.contains('is-stacked');

    // If state hasn't changed, just adjust textarea height in stacked mode
    if (shouldStack === currentlyStacked) {
      if (shouldStack) {
        messageInput.style.height = 'auto';
        messageInput.style.height = Math.min(messageInput.scrollHeight, 180) + 'px';
      } else {
        messageInput.style.height = '';
      }
      return;
    }

    if (immediate) {
      dock.classList.toggle('is-stacked', shouldStack);
      dock.classList.toggle('is-inline', !shouldStack);
      if (shouldStack) {
        messageInput.style.height = 'auto';
        messageInput.style.height = Math.min(messageInput.scrollHeight, 180) + 'px';
      } else {
        messageInput.style.height = '';
      }
      return;
    }

    // ─── Pure FLIP Animation (Zero Flex-Reflow, Zero Button Jitter) ───
    const pods = Array.from(dock.querySelectorAll('.chat-pod'));

    // 1. FIRST: Capture initial positions & dimensions
    const firstRects = new Map();
    pods.forEach(pod => {
      // Cancel any running animations to avoid accumulating intermediate offsets
      pod.getAnimations().forEach(a => a.cancel());
      firstRects.set(pod, pod.getBoundingClientRect());
    });
    messageInput.getAnimations().forEach(a => a.cancel());

    // 2. LAST: Apply class and let flexbox place elements in their resting positions
    dock.classList.toggle('is-stacked', shouldStack);
    dock.classList.toggle('is-inline', !shouldStack);

    if (shouldStack) {
      messageInput.style.height = 'auto';
      messageInput.style.height = Math.min(messageInput.scrollHeight, 180) + 'px';
    } else {
      messageInput.style.height = '';
    }

    // 3. INVERT & PLAY: Animate strictly using GPU compositor transforms!
    // NEVER animate width/height on in-flow flex children!
    pods.forEach(pod => {
      const first = firstRects.get(pod);
      const last = pod.getBoundingClientRect();
      if (!first || !last) return;

      const dx = first.left - last.left;
      const dy = first.top - last.top;

      if (pod.id === 'chat-pod-input') {
        const sx = first.width / (last.width || 1);
        const sy = first.height / (last.height || 1);

        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01) {
          pod.animate([
            {
              transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
              transformOrigin: 'top left'
            },
            {
              transform: 'none',
              transformOrigin: 'top left'
            }
          ], {
            duration: 260,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
          });

          // Counter-scale text content so font size stays 1:1 and crystal crisp!
          messageInput.animate([
            {
              transform: `scale(${1 / (sx || 1)}, ${1 / (sy || 1)})`,
              transformOrigin: 'top left'
            },
            {
              transform: 'none',
              transformOrigin: 'top left'
            }
          ], {
            duration: 260,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
          });
        }
      } else {
        // Neighbor pods (Tools, Features, Send) only translate their coordinates!
        // No width changes, no reflow squashing, 100% smooth GPU glide!
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          pod.animate([
            { transform: `translate(${dx}px, ${dy}px)` },
            { transform: 'none' }
          ], {
            duration: 260,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)'
          });
        }
      }
    });
  }
  window.updateChatDockLayout = updateChatDockLayout;

  function initFloatingGlassDock() {
    const dock = document.getElementById('chat-input-dock');
    const featuresInner = document.getElementById('chat-pod-features-inner');

    updateChatDockLayout(true);
    updateFeaturesPodWidth();

    if (window.ResizeObserver) {
      if (dock) {
        let dockRaf = null;
        const dockRo = new ResizeObserver(() => {
          if (dockRaf) cancelAnimationFrame(dockRaf);
          dockRaf = requestAnimationFrame(() => {
            dockRaf = null;
            updateChatDockLayout(true);
          });
        });
        dockRo.observe(dock);
      }
      if (featuresInner) {
        let featuresRaf = null;
        const featuresRo = new ResizeObserver(() => {
          if (featuresRaf) cancelAnimationFrame(featuresRaf);
          featuresRaf = requestAnimationFrame(() => {
            featuresRaf = null;
            updateFeaturesPodWidth();
          });
        });
        featuresRo.observe(featuresInner);
      }
    }

    window.addEventListener('resize', () => {
      updateChatDockLayout(true);
    });
  }

  initFloatingGlassDock();

  // Listen for GenAI programmatic message sends
  window.addEventListener('genai-send-chat-message', (e) => {
    if (appState.isGenerating) return;
    const { content } = e.detail;
    if (content) {
      messageInput.value = content;
      sendMessage();
    }
  });

  // Listen for GenAI programmatic chat management
  window.addEventListener('genai-create-new-chat', (e) => {
    const { character_id } = e.detail;
    const character = characterStore.getById(character_id);
    if (character) {
      selectCharacter(character, 'NEW');
    }
  });

  window.addEventListener('genai-switch-chat', (e) => {
    const { chat_id, character_id } = e.detail;
    const character = characterStore.getById(character_id);
    if (character) {
      selectCharacter(character, chat_id);
    }
  });

  window.addEventListener('genai-rename-chat', async (e) => {
    const { chat_id, character_id, new_title } = e.detail;
    if (!new_title) return;
    const charId = character_id || appState.currentCharacter?.id;
    const targetChatId = (chat_id && chat_id !== 'current') ? chat_id : appState.currentChat?.id;
    if (!charId || !targetChatId) return;

    await chatStore.renameSession(targetChatId, new_title, charId);
    if (appState.currentChat && appState.currentChat.id === targetChatId) {
      appState.currentChat.custom_title = new_title;
      appState.currentChat.title = new_title;
    }
    if (appState.currentCharacter?.id === charId) {
      updateChatHistory();
      updateChatBranchLinkTitles();
      updateRegenerateVisibility();
      updateContinueVisibility();
    }
  });

  if (!window._charChatContextMenuListenersAttached && window.__TAURI__ && window.__TAURI__.event) {
    window._charChatContextMenuListenersAttached = true;
    window.__TAURI__.event.listen('char_chat_context_rename', (event) => {
      renameCharacterChat(event.payload);
    });
    window.__TAURI__.event.listen('char_chat_context_ai_rename', (event) => {
      aiRenameCharacterChat(event.payload);
    });
  }

  // Make AI comment feature global
  window.requestAiComment = requestAiComment;

  // ─── Suggestions Explorer Modal Event Listeners ────────────────────
  const btnCloseMore = document.getElementById('btn-close-more-suggestions');
  if (btnCloseMore) {
    btnCloseMore.addEventListener('click', () => {
      closeWindow('more-suggestions-modal');
      abortMoreSuggestionsGeneration();
    });
  }

  const btnMoreRefresh = document.getElementById('btn-more-suggestions-refresh');
  if (btnMoreRefresh) {
    btnMoreRefresh.addEventListener('click', () => {
      generateMoreSuggestions();
    });
  }

  const btnMoreSendTopic = document.getElementById('btn-more-suggestions-send-topic');
  const inputMoreTopic = document.getElementById('more-suggestions-topic-input');
  if (btnMoreSendTopic && inputMoreTopic) {
    const handleSendTopic = () => {
      const topic = inputMoreTopic.value.trim();
      if (topic) {
        generateMoreSuggestions(topic);
        inputMoreTopic.value = '';
      }
    };
    btnMoreSendTopic.addEventListener('click', handleSendTopic);
    inputMoreTopic.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSendTopic();
      }
    });
  }
}

function toggleInputSettings() {
  const isHidden = inputSettingsPopover.classList.contains('hidden');
  if (isHidden) {
    renderInputSettings();
    inputSettingsPopover.classList.remove('hidden');
  } else {
    inputSettingsPopover.classList.add('hidden');
  }
}

function renderInputSettings() {
  const settings = settingsStore.get();
  const length = settings.response_length || 'auto';
  const depth = settings.description_depth || 0;
  const ledgerEnabled = Boolean(settings.novelty_ledger_enabled);
  const currentChar = appState.currentCharacter;
  const currentSessionId = appState.currentChat?.id || null;
  const ledgerStats = currentChar
    ? noveltyLedgerService.getStats(currentChar.id, currentSessionId)
    : { total: 0, activeForChat: 0, fromCurrentChat: 0 };

  let ledgerHint = 'Select a character to track explored plots & tropes.';
  if (currentChar) {
    if (ledgerEnabled) {
      ledgerHint = ledgerStats.total > 0
        ? `Active · ${ledgerStats.activeForChat} avoided here${ledgerStats.fromCurrentChat > 0 ? ` · ${ledgerStats.fromCurrentChat} logged this chat` : ''}`
        : 'Active · Archiving explored continuations for future chats.';
    } else {
      ledgerHint = ledgerStats.total > 0
        ? `Paused · ${ledgerStats.total} archived (not injected while off)`
        : 'Avoids repeating past continuations across chats.';
    }
  }

  inputSettingsPopover.innerHTML = `
    <div class="settings-group">
      <h4>Response Length</h4>
      <div class="response-length-selector">
        ${['auto', 'short', 'medium', 'long'].map(l => `
          <button class="length-option ${length === l ? 'active' : ''}" data-length="${l}">
            ${l}
          </button>
        `).join('')}
      </div>
    </div>
    <div class="settings-group">
      <h4>Description Depth</h4>
      <div class="description-depth-slider">
        <input type="range" id="input-depth-slider" min="0" max="4" step="1" value="${depth}">
        <div class="depth-labels">
          <span>Auto</span>
          <span>1</span>
          <span>2</span>
          <span>3</span>
          <span>Max</span>
        </div>
      </div>
    </div>

    <div class="settings-group">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: var(--space-2);">
        <h4 style="margin: 0;">Dice Range (/dice)</h4>
        <span id="input-dice-range-label" style="font-size: var(--text-xs); color: var(--text-secondary); font-weight: 600;">1–${clampDiceMaxSides(settings.dice_max_sides)}</span>
      </div>
      <div class="description-depth-slider">
        <input type="range" id="input-dice-max-slider" min="2" max="20" step="1" value="${clampDiceMaxSides(settings.dice_max_sides)}">
        <div class="depth-labels">
          <span>2</span>
          <span>6</span>
          <span>10</span>
          <span>15</span>
          <span>20</span>
        </div>
      </div>
    </div>

    <div class="novelty-ledger-section">
      <div class="novelty-ledger-header-row">
        <h4 style="margin: 0;">Novelty Ledger</h4>
        <label class="toggle-switch small">
          <input type="checkbox" id="toggle-novelty-ledger" ${ledgerEnabled ? 'checked' : ''}>
          <span class="toggle-slider"></span>
        </label>
      </div>
      <p class="novelty-ledger-hint">${escapeHtml(ledgerHint)}</p>
      <button id="btn-open-novelty-ledger" class="btn-novelty-ledger-archive" ${!currentChar ? 'disabled' : ''}>
        <span class="btn-novelty-ledger-archive-left">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 13px; height: 13px;">
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
          </svg>
          <span>Open Archive</span>
        </span>
        <span class="novelty-ledger-count-badge">${ledgerStats.total}</span>
      </button>
    </div>

    <div class="settings-group" style="margin-top: 12px; border-top: 1px solid var(--border-subtle); padding-top: 12px;">
      <button id="btn-open-advanced" class="btn-secondary btn-full" style="gap: 8px;">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px;">
          <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>
        </svg>
        <span>Advanced settings</span>
      </button>
    </div>
  `;

  // Handlers for length
  inputSettingsPopover.querySelectorAll('.length-option').forEach(btn => {
    btn.addEventListener('click', () => {
      const newLength = btn.dataset.length;
      settingsStore.save({ ...settingsStore.get(), response_length: newLength });
      renderInputSettings();
    });
  });

  // Handlers for depth
  const slider = inputSettingsPopover.querySelector('#input-depth-slider');
  slider.addEventListener('input', () => {
    const newDepth = parseInt(slider.value);
    settingsStore.save({ ...settingsStore.get(), description_depth: newDepth });
  });

  // Handler for /dice range
  const diceSlider = inputSettingsPopover.querySelector('#input-dice-max-slider');
  const diceRangeLabel = inputSettingsPopover.querySelector('#input-dice-range-label');
  diceSlider?.addEventListener('input', () => {
    const newMax = clampDiceMaxSides(diceSlider.value);
    if (diceRangeLabel) diceRangeLabel.textContent = `1–${newMax}`;
    settingsStore.save({ ...settingsStore.get(), dice_max_sides: newMax });
  });

  // Toggle Novelty Ledger
  const toggleLedger = inputSettingsPopover.querySelector('#toggle-novelty-ledger');
  toggleLedger?.addEventListener('change', async () => {
    const enabled = toggleLedger.checked;
    await settingsStore.save({ ...settingsStore.get(), novelty_ledger_enabled: enabled });
    if (enabled && appState.currentCharacter) {
      await noveltyLedgerService.loadForCharacter(appState.currentCharacter.id);
    }
    window.dispatchEvent(new CustomEvent('novelty-ledger-toggle-changed', { detail: { enabled } }));
  });

  // Open Novelty Ledger Archive modal
  const btnOpenLedger = inputSettingsPopover.querySelector('#btn-open-novelty-ledger');
  btnOpenLedger?.addEventListener('click', () => {
    if (!appState.currentCharacter) return;
    inputSettingsPopover.classList.add('hidden');
    openNoveltyLedgerModal();
  });

  const btnAdv = inputSettingsPopover.querySelector('#btn-open-advanced');
  btnAdv?.addEventListener('click', () => {
    inputSettingsPopover.classList.add('hidden');
    window.dispatchEvent(new CustomEvent('open-advanced-settings'));
  });

  const imageGenToggle = inputSettingsPopover.querySelector('#input-imagegen-toggle-check');
  imageGenToggle?.addEventListener('change', () => {
    const newVal = imageGenToggle.checked;
    settingsStore.save({ ...settingsStore.get(), comfyui_enabled: newVal });
    // Sync all indicators + genai popover toggle via global helper
    if (window.syncImageGenIndicators) window.syncImageGenIndicators();
    else {
      const chatInd = document.getElementById('chat-imagegen-indicator');
      const chatGear = document.getElementById('btn-imagegen-gear');
      if (chatInd) chatInd.classList.toggle('hidden', !newVal);
      if (chatGear) chatGear.classList.toggle('hidden', !newVal);
    }
  });
}

// ─── Start New Chat ─────────────────────────────────────────────────

export function startNewChat(character = null, greetingIndex = 0) {
  const char = character || appState.currentCharacter;
  if (!char) return;

  const session = chatStore.createSession(char.id);
  session.persona_id = 'default';
  delete session.user_name;

  // Only update global appState if this character is active
  if (appState.currentCharacter?.id === char.id) {
    if (appState.currentChat) clearPendingDiceRoll();
    appState.currentChat = session;
    clearMessages();
    if (window.syncLorebookIndicators) window.syncLorebookIndicators();
    if (window.syncKnowledgeIndicators) window.syncKnowledgeIndicators();
  }

  // Show selected greeting (0 = primary first_message, 1+ = alternate_greetings[idx - 1])
  const altGreetings = Array.isArray(char.alternate_greetings) ? char.alternate_greetings : [];
  let content = '';
  let resolvedIdx = 0;

  if (greetingIndex > 0 && altGreetings[greetingIndex - 1]) {
    content = altGreetings[greetingIndex - 1];
    resolvedIdx = greetingIndex;
  } else if (char.first_message) {
    content = char.first_message;
    resolvedIdx = 0;
  } else if (altGreetings.length > 0) {
    const safeAlt = Math.max(0, Math.min((greetingIndex || 1) - 1, altGreetings.length - 1));
    content = altGreetings[safeAlt];
    resolvedIdx = safeAlt + 1;
  }

  if (content) {
    const userName = resolveChatUserName(session);
    session.selected_greeting_index = resolvedIdx;

    let processedContent = replaceCharUserMacros(content, char.name, userName);

    const msg = chatStore.addMessage('assistant', processedContent, null, session);
    characterStore.updateLastChat(char.id);
    window.dispatchEvent(new CustomEvent('character-list-updated'));
    if (appState.currentCharacter?.id === char.id) {
      appendMessage(msg, false, char);
    }
  }

  chatStore.saveSession(session);
  if (appState.currentCharacter?.id === char.id) {
    updateChatHistory();
  updateRegenerateVisibility();
  updateContinueVisibility();
    updateContextIndicator();
    if (window.updateUserNameDisplay) {
      window.updateUserNameDisplay();
    }
    window.dispatchEvent(new CustomEvent('genai-active-skills-changed'));
  }
}

// ─── Load Existing Chat ─────────────────────────────────────────────

export function loadChat(session) {
  if (!session) return;
  if (appState.currentCharacter?.id !== session.character_id) return;
  if (appState.currentChat?.id !== session.id) {
    clearPendingDiceRoll();
  }
  if (!session.persona_id) {
    session.persona_id = 'default';
  }
  if (!session.summaryChunks && session.summary_chunks) {
    session.summaryChunks = session.summary_chunks;
  }
  if (!session.summary_chunks && session.summaryChunks) {
    session.summary_chunks = session.summaryChunks;
  }
  if (!session.summaryChunks) {
    session.summaryChunks = [];
    session.summary_chunks = [];
  }
  appState.currentChat = session;
  chatStore.setCurrentSession(session);
  clearMessages();

  if (window.updateUserNameDisplay) {
    window.updateUserNameDisplay();
  }

  let pendingBtwEls = [];
  for (const msg of session.messages) {
    if (msg.isBtw) {
      const el = appendMessage(msg);
      if (el) pendingBtwEls.push(el);
    } else {
      if (pendingBtwEls.length > 0) {
        createBtwCollapseGroup(messagesContainer, pendingBtwEls, {
          toggleClass: 'btw-collapse-toggle',
          groupClass: 'btw-branch-group',
          userSelector: '.message.user',
        });
        pendingBtwEls = [];
      }
      appendMessage(msg);
    }
  }
  if (pendingBtwEls.length > 0 && pendingBtwEls.some(el => el.dataset?.btwManual === '1')) {
    createBtwCollapseGroup(messagesContainer, pendingBtwEls, {
      toggleClass: 'btw-collapse-toggle',
      groupClass: 'btw-branch-group',
      userSelector: '.message.user',
    });
    pendingBtwEls = [];
  }

  const toggleBtn = document.getElementById('btn-toggle-right-sidebar');
  if (toggleBtn) {
    toggleBtn.classList.remove('hidden');
  }

  const settings = settingsStore.get();
  if (!settings.genai_mode_enabled) {
    renderAiCommentsHistory();
  }
  updateContextIndicator();
  scrollToBottom(true);
  updateChatHistory();
  updateRegenerateVisibility();
  updateContinueVisibility();
  window.dispatchEvent(new CustomEvent('genai-active-skills-changed'));
  if (window.syncLorebookIndicators) window.syncLorebookIndicators();
  if (window.syncKnowledgeIndicators) window.syncKnowledgeIndicators();
}

// ─── Select Character ───────────────────────────────────────────────

export async function selectCharacter(character, sessionId = null, options = null) {
  if (!character) {
    clearPendingDiceRoll();
    appState.currentCharacter = null;
    appState.currentChat = null;
    chatStore.setCurrentSession(null);

    // Update header
    if (headerCharName) headerCharName.textContent = 'Select a character';
    if (headerCharStatus) {
      headerCharStatus.textContent = 'Click to expand';
      headerCharStatus.classList.remove('generating');
    }
    if (headerAvatar) {
      headerAvatar.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
      </svg>`;
    }
    closeCharMorph();
    updateCharMorphCard(null);

    // Clear messages
    if (messagesContainer) {
      messagesContainer.innerHTML = `
        <div class="empty-state">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
            <circle cx="12" cy="12" r="10"/><path d="M8 12h8"/><path d="M12 8v8"/>
          </svg>
          <h3>No character selected</h3>
          <p>Select a character from the sidebar or create a new one to start chatting.</p>
        </div>
      `;
    }

    // Clear chat history list
    const historyList = document.getElementById('chat-history-list');
    if (historyList) {
      historyList.innerHTML = '';
    }

    // Update character list active states
    const list = document.getElementById('character-list');
    if (list) {
      const items = list.querySelectorAll('.character-item');
      items.forEach(item => item.classList.remove('active'));
    }

    window.dispatchEvent(new CustomEvent('character-selected', { detail: { id: null } }));
    return;
  }

  const charId = character.id;
  if (appState.currentCharacter?.id !== charId) {
    clearPendingDiceRoll();
  }
  appState.currentCharacter = character;

  // Update header
  headerCharName.textContent = character.name;
  headerCharStatus.textContent = getCharIdleStatus(character);
  headerCharStatus.classList.remove('generating');

  if (character.avatar) {
    headerAvatar.innerHTML = `<img src="${character.avatar}" alt="${escapeHtml(character.name)}">`;
  } else {
    headerAvatar.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
      <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
    </svg>`;
  }

  updateCharMorphCard(character);
  closeCharMorph();

  // 1. Clear history list immediately to provide instant feedback
  const list = document.getElementById('chat-history-list');
  if (list) {
    list.innerHTML = '<div style="padding: 20px; text-align: center; color: var(--text-tertiary); font-size: var(--text-sm);">Loading chats...</div>';
  }

  try {
    // 2. Load chats for this character
    try {
      await chatStore.loadForCharacter(charId);
    } catch (err) {
      console.warn('Failed to load chats:', err);
    }

    // 3. Load memory & novelty ledger (don't block UI for this)
    memoryService.loadForCharacter(charId).catch(err => console.warn('Memory load failed:', err));
    noveltyLedgerService.loadForCharacter(charId)
      .then(() => {
        if (appState.currentCharacter?.id === charId) {
          updateContextIndicator();
        }
      })
      .catch(err => console.warn('Novelty ledger load failed:', err));

    // Check if this character is still the active one
    if (appState.currentCharacter?.id !== charId) return;

    const sessions = chatStore.getSessions(charId);
    if (sessionId === 'NEW') {
      startNewChat(character, options?.greetingIndex || 0);
    } else if (sessionId) {
      const session = sessions.find(s => s.id === sessionId);
      if (session) {
        loadChat(session);
      } else {
        loadChat(sessions[0] || null);
      }
    } else if (sessions && sessions.length > 0) {
      loadChat(sessions[0]);
    } else {
      startNewChat(character);
    }
  } catch (err) {
    console.error('Critical switch error:', err);
  } finally {
    // 4. ENSURE UI updates even if something failed
    updateChatHistory(charId);
    updateContextIndicator();
    window.dispatchEvent(new CustomEvent('character-selected', { detail: { id: charId } }));
  }
}

// ─── Send Message ───────────────────────────────────────────────────

/**
 * Smoothly replaces text in an element with a translation from a stream
 * @param {HTMLElement} contentEl
 * @param {string} textToTranslate
 * @param {string} targetLang
 * @returns {Promise<string>}
 */
async function performStreamingTranslation(contentEl, textToTranslate, targetLang) {
  let fullTranslatedBuffer = '';

  await new Promise((resolve) => {
    api.streamTranslate(
      textToTranslate,
      targetLang,
      (chunk) => {
        fullTranslatedBuffer += chunk;

        const targetHtml = wrapWordsInSpans(renderMarkdown(fullTranslatedBuffer));
        const temp = document.createElement('div');
        temp.innerHTML = targetHtml;

        morphdom(contentEl, temp, {
          childrenOnly: true,
          getNodeKey: (node) => node.dataset?.wordIndex || node.id || null,
          onBeforeElUpdated: (from, to) => {
            if (from.nodeName === 'THINKING-SNIPPETS') {
              if (to.hasAttribute('thoughts')) {
                from.setAttribute('thoughts', to.getAttribute('thoughts'));
              }
              return false;
            }
            if (from.classList && from.classList.contains('word-blur') && from.textContent !== to.textContent) {
              from.classList.add('word-replacing-out');
              setTimeout(() => {
                from.textContent = to.textContent;
                from.classList.remove('word-replacing-out');
                from.classList.add('word-replacing-in');
                setTimeout(() => from.classList.remove('word-replacing-in'), 400);
              }, 120);
              return false;
            }
            return true;
          },
          onNodeAdded: (node) => {
            if (node.classList?.contains('word-blur')) {
              node.classList.add('word-replacing-in');
              setTimeout(() => node.classList.remove('word-replacing-in'), 400);
            }
          },
        });
      },
      () => resolve(),
      (err) => {
        console.error('Translation stream error:', err);
        resolve();
      }
    );
  });

  return fullTranslatedBuffer;
}

// ─── Send Message ───────────────────────────────────────────────────
let isPreparingChatSend = false;

async function sendMessage() {
  const parsedInput = parseChatSlashCommands(messageInput.value.trim());
  const content = parsedInput.text.trim();
  const isBtw = parsedInput.isBtw;
  const jailbreakOverride = parsedInput.jailbreakOverride;

  if (isPreparingChatSend) return;
  if (appState.isGenerating) {
    if (!appState.abortController) {
      console.warn('[Chat] Recovered from stale isGenerating state');
      appState.isGenerating = false;
    } else {
      return;
    }
  }

  // Abort pending suggestions generation if any
  if (appState.suggestionsAbortController) {
    appState.suggestionsAbortController.abort();
    appState.suggestionsAbortController = null;
  }

  // Abort any pending context calculations to prevent concurrent API requests
  if (activeContextCalculationController) {
    activeContextCalculationController.abort();
    activeContextCalculationController = null;
  }

  const settings = settingsStore.get();
  const character = appState.currentCharacter;
  if (!character) {
    showToast('Select a character first', 'error');
    return;
  }

  let session = appState.currentChat;

  if (parsedInput.hasDice && !content) {
    await activatePendingDiceRoll(parsedInput.diceSidesOverride);
    messageInput.value = '';
    autoResizeTextarea(messageInput);
    updateChatDockLayout();
    updateContextIndicator(true);
    messageInput.focus();
    return;
  }

  if (parsedInput.hasCommand && !content) {
    showToast(isBtw ? 'Type a question after /btw' : 'Type a message after the slash command', 'info');
    return;
  }

  if (!content) {
    // If input is empty, check if we should regenerate (last message is user)
    if (session && session.messages.length > 0) {
      const lastMsg = [...session.messages].reverse().find(m => !m.isBtw);
      if (lastMsg && lastMsg.role === 'user') {
        triggerAssistantGeneration();
        return;
      }
    }
    return;
  }

  let diceRollToAttach = null;
  if (!isBtw) {
    if (parsedInput.hasDice) {
      if (parsedInput.diceSidesOverride != null && parsedInput.diceSidesOverride !== settings.dice_max_sides) {
        await settingsStore.save({ ...settings, dice_max_sides: clampDiceMaxSides(parsedInput.diceSidesOverride) });
      }
      diceRollToAttach = rollDice(parsedInput.diceSidesOverride ?? settings.dice_max_sides);
      clearPendingDiceRoll();
    } else if (pendingDiceRoll) {
      diceRollToAttach = { ...pendingDiceRoll };
      clearPendingDiceRoll();
    }
  }

  if (!session) {
    startNewChat(character);
    session = appState.currentChat;
  }

  const btwTurnId = isBtw ? resolveBtwTurnId(session.messages) : null;
  const btwMeta = isBtw ? { isBtw: true, btw_turn_id: btwTurnId } : null;
  const userExtraMeta = {
    ...(btwMeta || {}),
    ...(diceRollToAttach ? { dice_roll: diceRollToAttach } : {}),
  };

  // Capture exact input text coordinates BEFORE clearing input or collapsing the dock
  const launchSnapshot = captureMessageLaunch(messageInput, {
    slotEl: document.getElementById('chat-pod-input'),
    scrollContainer: messagesContainer,
  });

  // Clear input immediately on Frame 0 so text hands off smoothly to the flying bubble
  messageInput.value = '';
  autoResizeTextarea(messageInput);
  updateChatDockLayout();

  if (!isBtw) {
    collapseTrailingBtwElements(messagesContainer, {
      btwSelector: '.message.btw-message',
      toggleClass: 'btw-collapse-toggle',
      groupClass: 'btw-branch-group',
      userSelector: '.message.user',
    });
  }

  // Add user message & mount immediately on Frame 0 (zero blocking storage I/O before paint!)
  const userMsg = chatStore.addMessage(
    'user',
    content,
    null,
    session,
    Object.keys(userExtraMeta).length > 0 ? userExtraMeta : null
  );
  const userMsgElement = appendMessage(userMsg, false, character, {
    skipEnterAnim: !!launchSnapshot,
    skipAutoScroll: !!launchSnapshot,
  });
  const userContentEl = userMsgElement.querySelector('.message-text');

  // Pre-mount the AI Processing... row on Frame 0 (hidden behind the launch gate, NOT yet in
  // session.messages) so the feed rises smoothly during the text flight to reserve its exact space
  // and reveals in place with zero post-landing teleportation.
  let preflightAssistantEl = null;
  let flightHandle = null;
  if (launchSnapshot && userMsgElement) {
    const draftAssistantMsg = {
      id: generateId(),
      role: 'assistant',
      content: '',
      thinking: null,
      timestamp: new Date().toISOString(),
      ...(btwMeta || {}),
    };
    preflightAssistantEl = appendMessage(draftAssistantMsg, true, character, {
      skipEnterAnim: true,
      skipAutoScroll: true,
    });
    const preBubbleEl = preflightAssistantEl?.querySelector('.message-content');
    const preContentEl = preflightAssistantEl?.querySelector('.message-text');
    if (preBubbleEl) {
      preBubbleEl.classList.add('thinking-only');
    }
    if (preContentEl) {
      preContentEl.innerHTML = createThinkingBlockHTML('', true, false, 0, settings.reasoning_effort, settings.max_tokens);
    }
    flightHandle = launchMessageFromInput(launchSnapshot, userMsgElement, {
      bubbleSelector: '.message-content',
      textSelector: '.message-text',
      scrollContainer: messagesContainer,
      useRisingArc: true,
      gatedEl: preflightAssistantEl,
    });
  }

  const sendSessionId = session.id;

  // Wait for the text-to-bubble flight to land cleanly BEFORE heavy persistence & local LLM generation
  isPreparingChatSend = true;
  try {
    if (flightHandle) {
      await flightHandle.settled;
    } else {
      await waitForNextPaint();
    }
  } finally {
    isPreparingChatSend = false;
  }

  // Persist session & update character sidebar asynchronously after landing
  setTimeout(() => {
    if (!isBtw) {
      characterStore.updateLastChat(character.id);
      window.dispatchEvent(new CustomEvent('character-list-updated'));
    }
    chatStore.saveSession(session);
  }, 0);

  if (appState.currentChat?.id !== sendSessionId) {
    preflightAssistantEl?.remove();
    return;
  }

  // If outgoing translation is enabled, translate first
  if (settings.translate_user_messages) {
    const target = settings.outgoing_target_language || 'English';
    const translated = await performStreamingTranslation(userContentEl, content, target);
    if (translated) {
      chatStore.updateMessage(userMsg.id, { translated_content: translated });
      await chatStore.saveSession(session);
    }
  }

  // Start generation
  appState.isGenerating = true;
  appState.abortController = new AbortController();
  setChatActionState('stop');

  // Build messages array for API (will use translated_content for user messages if available)
  let apiMessages;
  try {
    apiMessages = await buildApiMessages(character, session, {
      jailbreakOverride,
      activeBtwTurnId: btwTurnId
    });
  } catch (err) {
    preflightAssistantEl?.remove();
    appState.isGenerating = false;
    appState.abortController = null;
    setChatActionState('send');
    throw err;
  }

  // Update UI context indicator instantly using the now-warmed cache
  if (!isBtw) {
    updateContextIndicator(true);
  }

  // Add placeholder assistant message (adopt pre-mounted gated row in place to avoid any jump)
  const assistantMsg = chatStore.addMessage('assistant', '', null, session, btwMeta);
  let msgElement;
  if (preflightAssistantEl && preflightAssistantEl.isConnected) {
    msgElement = preflightAssistantEl;
    msgElement.dataset.messageId = assistantMsg.id;
    msgElement.classList.remove('is-launch-gated');
    populateChatActionsCloud(msgElement, assistantMsg, character);
    renderMessageSwipeControls(msgElement, assistantMsg, { isStreaming: true });
    updateRegenerateVisibility();
    updateContinueVisibility();
  } else {
    msgElement = appendMessage(assistantMsg, true, character);
  }
  const contentEl = msgElement.querySelector('.message-text');
  const bubbleEl = msgElement.querySelector('.message-content');
  if (bubbleEl) {
    bubbleEl.classList.add('thinking-only');
  }

  const assistantPrefill = (apiMessages.length > 0 && apiMessages[apiMessages.length - 1].role === 'assistant')
    ? buildCharacterAssistantPrefill(settings, jailbreakOverride)
    : '';
  let activePrefillForSend = assistantPrefill;
  let modelResponse = '';
  let fullResponse = activePrefillForSend;
  let thinkingText = '';    // accumulated thinking from delta.reasoning_content
  let isStreaming = true;   // true while generation is in progress
  let hasReceivedFirstChunk = false; // tracks if anything has arrived yet
  let thinkingActive = false; // true during thinking phase, false once content starts
  let thinkingStartTime = Date.now();
  let thinkingTime = 0;
  let thinkingActiveInline = false;

  const { isCustomPersona: curIsCustomPersona, activePersona: curActivePersona, userName: curUserName } = resolveChatPersona(session);

  // Dynamic options override
  let currentPromptProgress = null;
  const apiOptions = {
    userName: curUserName,
    persona: (curIsCustomPersona && curActivePersona?.description) ? curActivePersona.description : '',
    onPromptProgress: (data) => {
      currentPromptProgress = data;
      const snippet = contentEl?.querySelector('thinking-snippets');
      if (snippet && snippet.setPromptProgress) {
        snippet.setPromptProgress(data);
      }
    }
  };

  // Show Processing... immediately in sleek capsule while waiting for API response
  // (keep existing thinking-snippets node if already pre-mounted so shimmer sweep never resets)
  if (contentEl && !contentEl.querySelector('thinking-snippets')) {
    contentEl.innerHTML = createThinkingBlockHTML('', true, false, 0, settings.reasoning_effort, settings.max_tokens);
  }

  // Morphdom options — shared between stream and final renders
  const morphOptions = {
    childrenOnly: true,
    getNodeKey: (node) => node.dataset?.wordIndex || node.id || null,
    onBeforeElUpdated: (from, to) => {
      // Keep THINKING-SNIPPETS alive (let attributeChangedCallback handle updates)
      // BUT only when the replacement is ALSO THINKING-SNIPPETS — otherwise let morphdom replace it
      if (from.nodeName === 'THINKING-SNIPPETS' && to.nodeName === 'THINKING-SNIPPETS') {
        if (to.hasAttribute('thoughts')) {
          from.setAttribute('thoughts', to.getAttribute('thoughts'));
        }
        if (to.hasAttribute('effort')) {
          from.setAttribute('effort', to.getAttribute('effort'));
        }
        if (to.hasAttribute('max-tokens')) {
          from.setAttribute('max-tokens', to.getAttribute('max-tokens'));
        }
        if (to.hasAttribute('prompt-progress')) {
          from.setAttribute('prompt-progress', to.getAttribute('prompt-progress'));
        }
        return false;
      }
      // Force clearing of display: none style when elements should no longer be hidden
      if (from.style && from.style.display === 'none' && to.style.display !== 'none') {
        from.style.display = '';
      }
      // For table elements: replace innerHTML directly to avoid morphdom flickering
      if (from.nodeName === 'TABLE') {
        if (from.innerHTML !== to.innerHTML) {
          from.innerHTML = to.innerHTML;
        }
        return false;
      }
      return true;
    }
  };

  // Shared UI updater — called both from onChunk and onThinkingChunk
  function scheduleUpdate() {
    if (appState.updateScheduled) return;
    appState.updateScheduled = true;

    requestAnimationFrame(() => {
      appState.updateScheduled = false;
      if (!isStreaming) return;

      try {
        const isInlineThought = hasInlineThinkingTag(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
        const useGLM = settings.glm47_support && !isInlineThought;
        let displayContent, currentThinking, currentIsInThinking;
        if (thinkingText) {
          // delta.reasoning_content path: thinking comes separately
          const merged = mergePrefillWithReasoning(
            activePrefillForSend,
            thinkingText,
            modelResponse,
            settings.reasoning_tag_open,
            settings.reasoning_tag_close
          );
          currentThinking = merged.thinking;
          currentIsInThinking = thinkingActive;
          displayContent = merged.content;
        } else {
          // Inline tag or GLM 4.7 path
          const parsed = useGLM ? parseGLMThinking(fullResponse) : parseStreamThinking(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
          currentThinking = parsed.thinking;
          displayContent = parsed.content;
          currentIsInThinking = parsed.isInThinking;
          
          if (parsed.isInThinking && !thinkingActiveInline) {
            thinkingActiveInline = true;
            thinkingStartTime = Date.now();
          }

          // Detect thinking→done transition for inline tags
          if (thinkingActiveInline && !parsed.isInThinking && parsed.thinking !== null) {
            thinkingActiveInline = false;
            thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
          }
        }

        // Still waiting for first output — keep Working... visible
        if (!hasReceivedFirstChunk) return;

        if (!currentIsInThinking && displayContent.startsWith('*') && !displayContent.endsWith('*')) {
          displayContent += '*';
        }

        const isNewAnimation = settings.new_streaming_animation;
        const streamingSpeed = settings.streaming_speed || 45;

        const bubbleEl = msgElement.querySelector('.message-content');

        const renderChatContent = (dc, thinking, isInThinking, revealProgress) => {
          let html = '';
          const cleaned = stripJsonBlocks(dc, true);
          const hasText = cleaned.trim().length > 0;
          const isThinkingOnly = !hasText && (isInThinking || !hasReceivedFirstChunk);

          if (isThinkingOnly) {
            html += createThinkingBlockHTML(thinking || '', true, useGLM, typeof thinkingTime !== "undefined" ? thinkingTime : 0, settings.reasoning_effort, settings.max_tokens, '', currentPromptProgress);
          } else {
            if (isInThinking || thinking) {
              html += createThinkingBlockHTML(thinking, isInThinking, useGLM, typeof thinkingTime !== "undefined" ? thinkingTime : 0, settings.reasoning_effort, settings.max_tokens, '', currentPromptProgress);
            }
            let formatted = renderMarkdown(cleaned);
            formatted = processCharacterMentions(formatted);

            if (isNewAnimation) {
              html += wrapWordsInSpans(formatted, true, revealProgress, streamingSpeed);
              contentEl._rawCharCount = wrapWordsInSpans.lastTotalChars || 0;
            } else {
              html += wrapWordsInSpans(formatted);
            }
          }

          const temp = document.createElement('div');
          temp.className = contentEl.className;
          temp.innerHTML = html;

          smoothResize(bubbleEl, () => {
            if (isThinkingOnly) {
              if (bubbleEl) bubbleEl.classList.add('thinking-only');
            } else {
              if (bubbleEl) {
                bubbleEl.classList.remove('thinking-only');
              }
            }
            morphdom(contentEl, temp, morphOptions);

            if (!isInThinking && hasText) {
              getOrCreateChatCursor();
              repositionChatCursor(contentEl);
            } else {
              removeChatCursor();
            }
          });

          scrollToBottom(false);
        };

        if (isNewAnimation) {
          // Always store latest state so animateReveal can access fresh data
          contentEl._latestState = { displayContent, currentThinking, currentIsInThinking };

          if (!contentEl._revealInterval) {
            contentEl._revealProgress = contentEl._revealProgress || 0;
            contentEl._lastRevealTime = performance.now();
            contentEl.classList.remove('stream-finished');

            const animateReveal = () => {
              if (!contentEl || !contentEl.isConnected) {
                contentEl._revealInterval = null;
                return;
              }

              const rawLimit = contentEl._rawCharCount || 0;
              const isCurrentlyStreaming = isStreaming;

              const now = performance.now();
              const deltaMs = now - contentEl._lastRevealTime;
              contentEl._lastRevealTime = now;

              let spd = settings.streaming_speed || 45;
              if (contentEl._isFastForwarding) {
                const remaining = Math.max(1, rawLimit - contentEl._revealProgress);
                spd = Math.max(1500, remaining / 0.22);
              }
              const charsToAdd = deltaMs * (spd / 1000);
              const oldProgress = contentEl._revealProgress;
              contentEl._revealProgress = Math.min(rawLimit, contentEl._revealProgress + charsToAdd);

              contentEl.style.setProperty('--reveal-progress', contentEl._revealProgress + 'ch');

              if (Math.floor(contentEl._revealProgress) > Math.floor(oldProgress)) {
                // Re-render using the LATEST stored state (not stale closure)
                const state = contentEl._latestState;
                if (state) {
                  renderChatContent(state.displayContent, state.currentThinking, state.currentIsInThinking, contentEl._revealProgress);
                }
              }

              if (isCurrentlyStreaming || contentEl._revealProgress < rawLimit) {
                contentEl._revealInterval = requestAnimationFrame(animateReveal);
              } else {
                contentEl.style.setProperty('--reveal-progress', (rawLimit + 20) + 'ch');
                contentEl.classList.add('stream-finished');
                const revealSpans = contentEl.querySelectorAll('.word-reveal');
                revealSpans.forEach(span => span.classList.add('revealed'));
                contentEl.style.width = '';
                contentEl.style.minWidth = '';
                contentEl.style.maxWidth = '';
                if (bubbleEl) {
                  bubbleEl.style.width = '';
                  bubbleEl.style.height = '';
                  bubbleEl.style.transition = '';
                }
                contentEl._revealInterval = null;

                if (contentEl._onRevealFinish) {
                  contentEl._onRevealFinish();
                  contentEl._onRevealFinish = null;
                }
              }
            };
            contentEl._revealInterval = requestAnimationFrame(animateReveal);
          }

          // Render immediately with current progress
          renderChatContent(displayContent, currentThinking, currentIsInThinking, contentEl._revealProgress || 0);
        } else {
          renderChatContent(displayContent, currentThinking, currentIsInThinking, 0);
        }
      } catch (e) {
        console.error("Schedule update error:", e);
      }
    });
  }

  try {
    await runChatStreamWithKnowledge({
      session,
      settings,
      apiMessages,
      baseApiOptions: apiOptions,
      msgElement,
      contentEl,
      bubbleEl,
      getVisibleText: () => {
        const isInlineThought = hasInlineThinkingTag(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
        const useGLM = settings.glm47_support && !isInlineThought;
        if (thinkingText) {
          return mergePrefillWithReasoning(activePrefillForSend, thinkingText, modelResponse, settings.reasoning_tag_open, settings.reasoning_tag_close).content || '';
        }
        return (useGLM ? parseGLMThinking(fullResponse) : parseStreamThinking(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close)).content || '';
      },
      resetRoundState: () => {
        activePrefillForSend = '';
        modelResponse = '';
        fullResponse = '';
        thinkingText = '';
        isStreaming = true;
        hasReceivedFirstChunk = false;
        thinkingActive = false;
        thinkingStartTime = Date.now();
        thinkingTime = 0;
        thinkingActiveInline = false;
        if (contentEl) {
          contentEl._revealProgress = 0;
          contentEl._rawCharCount = 0;
          contentEl._latestState = null;
          contentEl._onRevealFinish = null;
        }
      },
      // onChunk (delta.content)
      onChunk: (chunk) => {
        modelResponse += chunk;
        fullResponse = activePrefillForSend + modelResponse;
        hasReceivedFirstChunk = true;
        // If thinking was active and we now have content, thinking phase is done
        if (thinkingActive) {
          thinkingActive = false;
          if (thinkingTime === 0) thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
        }
        scheduleUpdate();
      },
      // onFinalDone
      onFinalDone: async (meta = {}, knowledgeToolLog = []) => {
        const finishReason = meta?.finish_reason;
        isStreaming = false;
        if (thinkingActive) {
          thinkingActive = false;
          if (thinkingTime === 0) thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
        }

        const persistedKnowledgeTools = (knowledgeToolLog || [])
          .filter(t => t.state === 'done')
          .map(t => ({ action: t.action, badgeHtml: t.badgeHtml }));

        const finalizeUI = async () => {
          try {
            const isInlineThought = hasInlineThinkingTag(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
            const useGLM = settings.glm47_support && !isInlineThought;
            let parsedThinking, parsedContent;
            if (thinkingText) {
              const merged = mergePrefillWithReasoning(
                activePrefillForSend,
                thinkingText,
                modelResponse,
                settings.reasoning_tag_open,
                settings.reasoning_tag_close
              );
              parsedThinking = merged.thinking;
              parsedContent = merged.content;
            } else {
              const parsed = useGLM ? parseGLMThinking(fullResponse) : parseThinking(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
              parsedThinking = parsed.thinking;
              parsedContent = parsed.content;
            }

            removeChatCursor();
            let finalHtml = '';
            if (parsedThinking !== null && parsedThinking !== '') {
              if (thinkingTime === 0) thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
              finalHtml += createThinkingBlockHTML(parsedThinking, false, useGLM, thinkingTime, settings.reasoning_effort, settings.max_tokens);
            }
            const cleaned = stripJsonBlocks(parsedContent, false);
            let formatted = renderMarkdown(cleaned);
            formatted = processCharacterMentions(formatted);
            
            const isNewAnimation = settings.new_streaming_animation;
            if (isNewAnimation) {
              finalHtml += wrapWordsInSpans(formatted, true, Infinity, settings.streaming_speed || 45);
            } else {
              finalHtml += wrapWordsInSpans(formatted);
            }

            const tempFinal = document.createElement('div');
            tempFinal.className = contentEl.className;
            tempFinal.innerHTML = finalHtml;

            perf.start('morphdom-final-patch');
            morphdom(contentEl, tempFinal, morphOptions);
            perf.end('morphdom-final-patch');

            if (contentEl) {
              contentEl.style.width = '';
              contentEl.style.minWidth = '';
              contentEl.style.maxWidth = '';
            }
            if (bubbleEl) {
              bubbleEl.classList.remove('thinking-only');
              bubbleEl.style.width = '';
              bubbleEl.style.minHeight = '';
              bubbleEl.style.height = '';
              bubbleEl.style.transition = '';
            }

            let originalContent = parsedContent;
            let translatedContent = null;

            // Auto-translation (AI response)
            if (settings.auto_translate && originalContent) {
              translatedContent = await performStreamingTranslation(contentEl, originalContent, settings.target_language);
            }

            if (isBtw) {
              chatStore.updateMessage(assistantMsg.id, {
                content: originalContent,
                ...(parsedThinking !== null ? { thinking: parsedThinking } : {}),
                ...(thinkingTime !== null ? { thinking_time: thinkingTime } : {}),
                ...(translatedContent !== null ? { translated_content: translatedContent, show_original: false } : {}),
                ...(finishReason !== null ? { finish_reason: finishReason } : {}),
                ...(persistedKnowledgeTools.length > 0 ? { knowledge_tools: persistedKnowledgeTools } : {})
              }, session);
              await chatStore.saveSession(session);
            } else {
              chatStore.updateLastAssistantMessage(originalContent, parsedThinking, session, translatedContent, thinkingTime, finishReason);
              if (persistedKnowledgeTools.length > 0) {
                chatStore.updateMessage(assistantMsg.id, { knowledge_tools: persistedKnowledgeTools }, session);
              }
              await chatStore.saveSession(session);
              updateContextIndicator();
            }

            if (!isBtw && finishReason === 'length') {
              showLengthLimitNotice(assistantMsg, msgElement);
            } else if (!isBtw && originalContent) {
              // Strict sequential execution IIFE to respect single-concurrency LLM limits
              (async () => {
                try {
                  // 1. Generate continuation options replies first (High Priority UI)
                  await generateContinuationOptions(character, session, msgElement);
                } catch (e) {
                  console.warn('Failed to generate suggestions:', e);
                }

                try {
                  // 2. Process Image Gen suggestion popup (High Priority UI)
                  const freshSettings = settingsStore.get();
                  if (freshSettings.comfyui_enabled && freshSettings.comfyui_auto_chat) {
                    await triggerAutomaticImageGeneration(character, session, originalContent);
                  } else if (freshSettings.comfyui_enabled && !freshSettings.comfyui_auto_chat) {
                    await triggerImageGenerationSuggestion(character, session, originalContent, msgElement);
                  }
                } catch (e) {
                  console.warn('Failed to handle image generation:', e);
                }

                try {
                  // 3. Extract and save memory (Low Priority Background)
                  await extractAndShowMemory(character, session, content, originalContent, msgElement);
                } catch (e) {
                  console.warn('Failed to extract memory:', e);
                }

                try {
                  // 4. Archive explored beats to Novelty Ledger (Low Priority Background)
                  await recordAndShowNoveltyLedger(character, session, msgElement);
                } catch (e) {
                  console.warn('Failed to update Novelty Ledger:', e);
                }

                // 5. Notify GenAI (for vibe plot mode)
                notifyGenAI(originalContent, character.name);

                try {
                  // 6. Auto-naming
                  const freshSettings = settingsStore.get();
                  if (freshSettings.auto_naming_enabled) {
                    const chatMessages = session.messages.filter(m => m.role !== 'system' && !m.isBtw);
                    const msgCount = chatMessages.length;
                    const lastCount = session.last_auto_named_count || (session.custom_title ? 3 : 0);

                    if (lastCount === 0 && msgCount >= 3 && !session.custom_title) {
                      const newName = await api.generateChatName(chatMessages, true);
                      if (newName && newName !== 'New Chat') {
                        session.last_auto_named_count = msgCount;
                        await chatStore.renameSession(session.id, newName, session.character_id);
                        updateChatHistory();
                        updateChatBranchLinkTitles();
  updateRegenerateVisibility();
  updateContinueVisibility();
                      } else {
                        session.last_auto_named_count = msgCount;
                      }
                    } else if (lastCount > 0 && (msgCount - lastCount >= 6)) {
                      if (freshSettings.continuous_auto_naming_enabled) {
                        const newName = await api.generateChatName(chatMessages, true);
                        if (newName && newName !== 'New Chat') {
                          session.last_auto_named_count = msgCount;
                          await chatStore.renameSession(session.id, newName, session.character_id);
                          updateChatHistory();
                          updateChatBranchLinkTitles();
  updateRegenerateVisibility();
  updateContinueVisibility();
                        } else {
                          session.last_auto_named_count = msgCount;
                        }
                      }
                    }
                  }
                } catch (e) {
                  console.warn('Failed to auto-name chat:', e);
                }
              })();
            }

            window.dispatchEvent(new CustomEvent('genai-chat-response-finished'));
            checkConnection();
          } catch (err) {
            console.error("ON DONE ERROR:", err);
          } finally {
            appState.isGenerating = false;
            appState.abortController = null;
            setChatActionState('send');
            if (headerCharStatus) {
              resetCharStatus();
            }
            updateChatHistory();
            renderMessageSwipeControls(msgElement, assistantMsg, { isStreaming: false });
            updateRegenerateVisibility();
            updateContinueVisibility();
            updateContextIndicator();
            smoothScrollChatToBottom(350);
          }
        };

        if (settings.new_streaming_animation && contentEl._revealInterval && (contentEl._revealProgress < (contentEl._rawCharCount || 0))) {
          setChatActionState('skip');
          let finalized = false;
          const runFinalize = async () => {
            if (finalized) return;
            finalized = true;
            await finalizeUI();
          };
          contentEl._onRevealFinish = runFinalize;
          const remaining = (contentEl._rawCharCount || 0) - (contentEl._revealProgress || 0);
          const maxWaitMs = Math.max(1500, (remaining / (settings.streaming_speed || 45)) * 1000 + 1000);
          setTimeout(runFinalize, maxWaitMs);
        } else {
          await finalizeUI();
        }
      },
      // onFinalError
      onFinalError: (err) => {
        isStreaming = false;
        if (contentEl._revealInterval) {
          cancelAnimationFrame(contentEl._revealInterval);
          contentEl._revealInterval = null;
        }
        removeChatCursor();

        const isAborted = err?.name === 'AbortError' || err?.message?.includes('abort') || err?.message?.includes('Aborted');

        if (isAborted && (modelResponse || thinkingText)) {
          finalizeUI();
          return;
        }

        if (isAborted) {
          if (assistantMsg && session.messages.includes(assistantMsg)) {
            session.messages = session.messages.filter(m => m.id !== assistantMsg.id);
            chatStore.saveSession(session);
            msgElement.remove();
          }
        } else {
          console.error('Stream error:', err);
          contentEl.innerHTML = `<p style="color: var(--error)">Error: ${escapeHtml(err.message)}</p>`;
        }

        if (appState.currentCharacter?.id === character.id) {
          appState.isGenerating = false;
          appState.abortController = null;
          setChatActionState('send');
          resetCharStatus();
          updateContextIndicator();
        }
        window.dispatchEvent(new CustomEvent('genai-chat-response-finished', { detail: { error: err?.message } }));
      },
      // onThinkingChunk (delta.reasoning_content from KoboldCpp thinking models)
      onThinkingChunk: (thinkChunk) => {
        thinkingText += thinkChunk;
        thinkingActive = true;  // mark thinking phase as active
        hasReceivedFirstChunk = true;
        scheduleUpdate();
      }
    });
  } catch (err) {
    console.error('Send error:', err);
    showToast('Failed to send message', 'error');
    if (appState.currentCharacter?.id === character.id) {
      appState.isGenerating = false;
      updateContextIndicator();
    }
    window.dispatchEvent(new CustomEvent('genai-chat-response-finished', { detail: { error: err.message } }));
  }
}

// ─── Memory Extraction ──────────────────────────────────────────────

async function extractAndShowMemory(character, session, userMessage, assistantResponse, msgElement) {
  try {
    const newEntries = await memoryService.extractMemories(
      character.id,
      userMessage,
      assistantResponse
    );

    if (newEntries.length > 0) {
      // Show notification only if this message is still in the DOM
      if (msgElement.isConnected) {
        const notification = document.createElement('div');
        notification.className = 'memory-notification';
        notification.innerHTML = `
          <span class="memory-icon">📝</span>
          <span>${newEntries.length} memor${newEntries.length === 1 ? 'y' : 'ies'} saved</span>
        `;
        msgElement.querySelector('.message-body').appendChild(notification);
        scrollToBottom();
      }

      // Refresh memory panel if it belongs to the current character
      if (appState.currentCharacter?.id === character.id) {
        const event = new CustomEvent('memory-updated', {
          detail: { characterId: character.id },
        });
        window.dispatchEvent(event);
      }
    }
  } catch (e) {
    console.warn('Memory extraction background error:', e);
  }
}

// ─── Novelty Ledger Extraction ──────────────────────────────────────

async function recordAndShowNoveltyLedger(character, session, msgElement) {
  const settings = settingsStore.get();
  if (!settings.novelty_ledger_enabled) return;

  try {
    const res = await noveltyLedgerService.recordFromSession(character, session, {
      userName: resolveChatUserName(session),
      onSessionUpdated: (s) => chatStore.saveSession(s),
    });

    const addedCount = res?.added?.length || 0;
    const reinforcedCount = res?.reinforced?.length || 0;
    if ((addedCount > 0 || reinforcedCount > 0) && msgElement?.isConnected) {
      const parts = [];
      if (addedCount > 0) parts.push(`${addedCount} logged`);
      if (reinforcedCount > 0) parts.push(`${reinforcedCount} repeat${reinforcedCount === 1 ? '' : 's'} flagged`);

      const notification = document.createElement('button');
      notification.type = 'button';
      notification.className = 'novelty-ledger-notification';
      notification.title = 'Open Novelty Ledger Archive';
      notification.innerHTML = `
        <span>✦</span>
        <span>Novelty Ledger: ${parts.join(' · ')}</span>
      `;
      notification.addEventListener('click', (e) => {
        e.stopPropagation();
        openNoveltyLedgerModal();
      });
      msgElement.querySelector('.message-body')?.appendChild(notification);
      scrollToBottom();
    }
  } catch (e) {
    console.warn('Novelty Ledger background error:', e);
  }
}

// ─── Calculate Summary Needs Based on 70% Context Usage ──────────────

export function calculateSummaryNeeds(session, maxContext, fullContextTokens, unsummarizedMessages = []) {
  const settings = settingsStore.get();
  const chunkSize = settings.summary_chunk_size || 10;
  const summaryLength = settings.summary_length || 'default';
  const KEEP_LAST = 6;
  const doneCount = session.summaryChunks ? session.summaryChunks.length : 0;

  if (!session || !session.messages || session.messages.length === 0) {
    return { doneCount, totalNeeded: doneCount, needsMore: false, targetLimit: Math.round(0.70 * maxContext) };
  }

  const targetLimit = 0.70 * maxContext;

  // If full unsummarized context is ALREADY <= 70% of maxContext, no extra summaries needed!
  if (fullContextTokens <= targetLimit) {
    return { doneCount, totalNeeded: doneCount, needsMore: false, targetLimit: Math.round(targetLimit) };
  }

  // Calculate how many summary chunks are required to bring fullContextTokens <= 70%
  let simulatedTokens = fullContextTokens;
  let additionalChunks = 0;
  let currIdx = 0;
  const maxEndIdx = Math.max(0, unsummarizedMessages.length - KEEP_LAST);

  const estSummaryTokens = summaryLength === 'short' ? 120 : (summaryLength === 'long' ? 350 : 200);

  while (simulatedTokens > targetLimit && currIdx < maxEndIdx) {
    const endIdx = Math.min(currIdx + chunkSize, maxEndIdx);
    const batch = unsummarizedMessages.slice(currIdx, endIdx);
    if (batch.length === 0) break;

    // Calculate raw tokens of this batch of messages
    let batchRawTokens = 0;
    for (const m of batch) {
      const text = m.role === 'user' ? (m.translated_content || m.content) : (m.original_text || m.content);
      const msgKey = `msg_${m.id}_${(text || '').length}`;
      const cached = tokenCountCache.get(msgKey);
      batchRawTokens += (cached ? cached.value : Math.ceil((text || '').length / 3.3)) + 4;
    }

    // Token reduction for creating this summary chunk
    const netSavings = batchRawTokens - estSummaryTokens;
    if (netSavings <= 0) {
      // Summarizing doesn't save tokens, stop loop
      break;
    }

    simulatedTokens -= netSavings;
    additionalChunks++;
    currIdx = endIdx;
  }

  const totalNeeded = doneCount + additionalChunks;
  return {
    doneCount,
    totalNeeded,
    needsMore: doneCount < totalNeeded,
    targetLimit: Math.round(targetLimit)
  };
}

// ─── Build API Messages ─────────────────────────────────────────────

// ─── Compute Context And Trim History (Sliding Window) ──────────────

async function computeContextAndTrimHistory(character, session, signal = null, options = {}) {
  const settings = settingsStore.get();
  const { isCustomPersona, activePersona, userName } = resolveChatPersona(session);
  const activeBtwTurnId = options?.activeBtwTurnId || null;
  const excludeMsgId = options?.excludeMsgId || null;
  const promptMessages = (session.messages || []).filter(
    m => (!m.isBtw || (activeBtwTurnId && m.btw_turn_id === activeBtwTurnId)) && (!excludeMsgId || m.id !== excludeMsgId)
  );

  // 1. Get max context length and subtract response generation tokens
  const rawMaxContext = await api.getMaxContextLength();
  const maxTokensSetting = settings.max_tokens || 2048;
  const maxContext = Math.max(256, rawMaxContext - maxTokensSetting);

  // 2. Count tokens for Character Card (description + personality + scenario)
  const charData = {
    description: replaceCharUserMacros(character.description || '', character.name, userName),
    personality: character.personality ? `Personality: ${replaceCharUserMacros(character.personality, character.name, userName)}` : '',
    scenario: character.scenario ? `Scenario: ${replaceCharUserMacros(character.scenario, character.name, userName)}` : ''
  };
  const charText = [charData.description, charData.personality, charData.scenario].filter(Boolean).join('\n\n') || `You are ${character.name}.`;

  const charKey = `char_${character.id}_${userName}_${charText.length}`;
  let charTokensObj = getCachedTokenCount(charKey);
  if (charTokensObj === undefined) {
    charTokensObj = await api.countTokensDetailed(charText, signal);
    setCachedTokenCount(charKey, charTokensObj);
  }
  const charTokens = charTokensObj.value;

  // 3. Count tokens for Memory Context
  const memoryText = memoryService.getMemoryContext(character.id) || '';
  const memoryKey = `mem_${character.id}_${memoryText.length}`;
  let memoryTokensObj = getCachedTokenCount(memoryKey);
  if (memoryTokensObj === undefined) {
    if (memoryText) {
      memoryTokensObj = await api.countTokensDetailed(memoryText, signal);
    } else {
      memoryTokensObj = { value: 0, precise: true };
    }
    setCachedTokenCount(memoryKey, memoryTokensObj);
  }
  const memoryTokens = memoryTokensObj.value;

  // 4. Count tokens for System Prompt (Preset instructions, replaced placeholders, user persona, formatting, novelty ledger)
  let systemBasePure = '';
  if (character.system_prompt) {
    systemBasePure = character.system_prompt;
    // Replace placeholders with empty string to avoid double counting with Character Card tokens
    systemBasePure = systemBasePure.replace(/\{\{description\}\}/gi, '');
    systemBasePure = systemBasePure.replace(/\{\{personality\}\}/gi, '');
    systemBasePure = systemBasePure.replace(/\{\{scenario\}\}/gi, '');
  } else {
    const activePresetId = settings.active_system_prompt_preset_id;
    const presets = settings.system_prompt_presets || [];
    const activePreset = presets.find(p => p.id === activePresetId);

    if (activePreset) {
      systemBasePure = activePreset.content;
      systemBasePure = systemBasePure.replace(/\{\{description\}\}/gi, '');
      systemBasePure = systemBasePure.replace(/\{\{personality\}\}/gi, '');
      systemBasePure = systemBasePure.replace(/\{\{scenario\}\}/gi, '');
    }
  }

  const exMode = settings.example_messages_mode || 'chat';
  let exampleChatMsgs = [];
  let exampleSystemText = '';

  if (character.message_examples && character.message_examples.trim() && exMode !== 'off') {
    const parsedEx = parseMessageExamples(character.message_examples, userName, character.name);
    if (exMode === 'chat') {
      exampleChatMsgs = parsedEx.messages;
    } else if (exMode === 'system') {
      exampleSystemText = parsedEx.formattedSystemText;
    }
  }

  if (exampleSystemText) {
    systemBasePure += `\n\n${exampleSystemText}`;
  }

  systemBasePure = systemBasePure.replace(/\{\{user\}\}/gi, userName);
  systemBasePure = systemBasePure.replace(/\{\{char\}\}/gi, character.name);

  let systemContentPure = systemBasePure;
  if (isCustomPersona && activePersona && activePersona.description) {
    let personaStr = activePersona.description.replace(/\{\{user\}\}/gi, userName).replace(/\{\{char\}\}/gi, character.name);
    systemContentPure += `\n\n[USER PERSONA]\nThe user's persona is as follows. Treat the user as this persona:\n${personaStr}`;
  }

  if (settingsStore.get().namegen_enabled) {
    systemContentPure += `\n\n[NAME GENERATOR ACTIVE]\nIf the plot or the user's request requires introducing a new character, YOU MUST first call the name generator tool. To do this, you must output a JSON command specifying the gender and whether to use popular names only:\n{"genai_action":"generate_name", "gender": "boy" | "girl" | "neutral", "popular_only": true | false}\nOutput this on a new line and continue writing.`;
  }

  const formattingInstructions = [];
  if (settings.response_length === 'short') {
    formattingInstructions.push("Write extremely short, brief, and concise responses. Limit yourself to 1-2 sentences maximum. No fluff.");
  } else if (settings.response_length === 'medium') {
    formattingInstructions.push("Write balanced, moderately detailed responses. Strictly limit your response to about 650 characters (letters and spaces) maximum.");
  } else if (settings.response_length === 'long') {
    formattingInstructions.push("Write very long, detailed, and expansive responses. Elaborate on everything and be as verbose as possible.");
  }

  if (settings.description_depth > 0) {
    const depthPrompts = [
      "",
      "Add brief descriptions of the scene.",
      "Include vivid and clear descriptions of the environment and atmosphere.",
      "Provide highly detailed and immersive scene descriptions with sensory details.",
      "Describe every scene with extreme detail and atmosphere, focusing on deep sensory information, textures, sounds, and intense character introspection. Be extremely descriptive."
    ];
    formattingInstructions.push(depthPrompts[settings.description_depth]);
  }

  if (formattingInstructions.length > 0) {
    systemContentPure += `\n\n[MANDATORY FORMATTING RULES]\n${formattingInstructions.join("\n")}`;
  }

  const ledgerContext = noveltyLedgerService.getLedgerPromptContext(character.id, session.id, character.name, userName);
  if (ledgerContext) {
    systemContentPure += `\n\n${ledgerContext}`;
  }

  const resolvedDicePrompt = getResolvedDiceSystemPrompt(settings, character, userName);
  if (resolvedDicePrompt) {
    systemContentPure = systemContentPure ? `${resolvedDicePrompt}\n\n${systemContentPure}` : resolvedDicePrompt;
  }

  const systemKey = `sys_${character.id}_${session.id}_${systemContentPure.length}`;
  let systemTokensObj = getCachedTokenCount(systemKey);
  if (systemTokensObj === undefined) {
    systemTokensObj = await api.countTokensDetailed(systemContentPure, signal);
    setCachedTokenCount(systemKey, systemTokensObj);
  }
  const systemTokens = systemTokensObj.value;

  // 5. Count tokens for Summary Chunks + pinned first 3 messages
  const KEEP_FIRST = 3;
  const summaryChunks = session.summaryChunks || [];
  const injectionMode = settings.summary_injection_mode || 'system';

  let summaryText = "";
  if (summaryChunks.length > 0 && injectionMode === 'system') {
    const lines = summaryChunks.map((c, idx) => `Event ${idx + 1}: ${c.text}`);
    summaryText = `[Chat Summary]\n${lines.join('\n\n')}`;
  }

  // Count tokens for summary chunks
  let summaryTokens = 0;
  let summaryTokensPrecise = true;
  if (summaryChunks.length > 0) {
    if (injectionMode === 'system') {
      const chunkKey = `summary_sys_${session.id}_${summaryText.length}`;
      let tokenObj = getCachedTokenCount(chunkKey);
      if (tokenObj === undefined) {
        tokenObj = await api.countTokensDetailed(`\n\n${summaryText}`, signal);
        setCachedTokenCount(chunkKey, tokenObj);
      }
      summaryTokens = tokenObj.value;
      if (!tokenObj.precise) summaryTokensPrecise = false;
    } else {
      for (let idx = 0; idx < summaryChunks.length; idx++) {
        const chunk = summaryChunks[idx];
        const chunkContent = `[Chat Summary - Event ${idx + 1}:\n${chunk.text}]`;
        const chunkKey = `chunk_hist_${chunk.id}_${chunk.text.length}`;
        let chunkTokensObj = getCachedTokenCount(chunkKey);
        if (chunkTokensObj === undefined) {
          chunkTokensObj = await api.countTokensDetailed(chunkContent, signal);
          setCachedTokenCount(chunkKey, chunkTokensObj);
        }
        summaryTokens += chunkTokensObj.value + 4;
        if (!chunkTokensObj.precise) summaryTokensPrecise = false;
      }
    }
  }
  const summaryTokensObj = { value: summaryTokens, precise: summaryTokensPrecise };

  // Count tokens for pinned first 3 messages
  const pinnedMessages = promptMessages.slice(0, KEEP_FIRST).filter(
    m => m.role !== 'system' && (m.role !== 'assistant' || m.content)
  );
  let pinnedTokens = 0;
  let pinnedTokensPrecise = true;
  for (const msg of pinnedMessages) {
    const contentText = getMessageTextForApi(msg);
    const msgKey = `msg_${msg.id}_${contentText.length}`;
    let tokenObj = getCachedTokenCount(msgKey);
    if (tokenObj === undefined) {
      tokenObj = await api.countTokensDetailed(contentText, signal);
      setCachedTokenCount(msgKey, tokenObj);
    }
    pinnedTokens += tokenObj.value + 4;
    if (!tokenObj.precise) pinnedTokensPrecise = false;
  }

  // 5b. Count tokens for Post-History Instructions (PHI)
  const rawPhi = character.post_history_instructions || character.post_history_instruction || '';
  let phiTokens = 0;
  let phiText = '';
  let phiTokensPrecise = true;
  if (rawPhi && rawPhi.trim()) {
    phiText = replaceCharUserMacros(rawPhi.trim(), character.name || 'Assistant', userName);
    const phiKey = `phi_${character.id}_${phiText.length}`;
    let phiTokensObj = getCachedTokenCount(phiKey);
    if (phiTokensObj === undefined) {
      phiTokensObj = await api.countTokensDetailed(phiText, signal);
      setCachedTokenCount(phiKey, phiTokensObj);
    }
    phiTokens = phiTokensObj.value;
    if (!phiTokensObj.precise) phiTokensPrecise = false;
  }

  // 6. Sliding Window Calculation
  const safetyBuffer = 100;
  const totalBasePromptTokens = charTokens + systemTokens + memoryTokens + summaryTokens + phiTokens;
  const basePromptTokens = totalBasePromptTokens + pinnedTokens;
  const totalPromptBudget = maxContext - safetyBuffer;

  // Determine sliding window start: after last chunk's endMsgId, or from index KEEP_FIRST
  let historyStartIdx = KEEP_FIRST;
  if (summaryChunks.length > 0) {
    const lastChunk = summaryChunks[summaryChunks.length - 1];
    const idx = promptMessages.findIndex(m => m.id === lastChunk.endMsgId);
    if (idx !== -1) {
      historyStartIdx = idx + 1;
    }
  }

  // Filter messages for sliding window (messages after summaries, excluding pinned first 3)
  const messagesToCount = promptMessages.slice(historyStartIdx);

  const messagesMeta = [];
  for (const msg of messagesToCount) {
    if (msg.role === 'system') continue;
    if (msg.role === 'assistant' && !msg.content) continue;

    const contentText = getMessageTextForApi(msg);
    const msgKey = `msg_${msg.id}_${contentText.length}`;
    messagesMeta.push({ msg, contentText, msgKey });
  }

  // Count uncached messages (concurrency limit = 4)
  const localMsgTokens = new Map();
  const uncachedList = messagesMeta.filter(item => {
    const cached = getCachedTokenCount(item.msgKey);
    if (cached !== undefined) {
      localMsgTokens.set(item.msgKey, cached);
      return false;
    }
    return true;
  });
  const batchSize = 4;
  for (let i = 0; i < uncachedList.length; i += batchSize) {
    const batch = uncachedList.slice(i, i + batchSize);
    await Promise.all(batch.map(async (item) => {
      const res = await api.countTokensDetailed(item.contentText, signal);
      localMsgTokens.set(item.msgKey, res);
      setCachedTokenCount(item.msgKey, res);
    }));
  }

  // Go backward to fit within budget (estimate first using local token counts)
  let estimatedHistoryTokens = 0;
  const trimmedMessages = [];
  const estimatedBudget = maxContext - 15; // Leave at least 15 tokens free

  for (let i = messagesMeta.length - 1; i >= 0; i--) {
    const item = messagesMeta[i];
    const cachedItem = localMsgTokens.get(item.msgKey) || tokenCountCache.get(item.msgKey);
    const tokens = cachedItem ? cachedItem.value : 0;
    const tokensWithOverhead = tokens + 4; // Add message wrapper overhead (~4 tokens)

    const isLastMessage = (i === messagesMeta.length - 1);
    if (isLastMessage || (basePromptTokens + estimatedHistoryTokens + tokensWithOverhead <= estimatedBudget)) {
      estimatedHistoryTokens += tokensWithOverhead;
      trimmedMessages.unshift(item.msg);
    } else {
      break;
    }
  }

  // Construct the exact messages array template to count exact tokens on the server
  const buildTestMessages = (trimmed) => {
    const msgs = [];
    let systemPromptContent = [charText, systemContentPure, memoryText].filter(Boolean).join('\n\n');
    if (injectionMode === 'system' && summaryText) {
      systemPromptContent += `\n\n${summaryText}`;
    }
    msgs.push({ role: 'system', content: systemPromptContent });

    // Insert separate example chat messages if in 'chat' mode
    for (const exMsg of exampleChatMsgs) {
      msgs.push({ role: exMsg.role, content: exMsg.content });
    }

    // Insert pinned first 3 messages
    for (const msg of pinnedMessages) {
      const contentText = getMessageTextForApi(msg);
      msgs.push({ role: msg.role, content: contentText });
    }

    if (injectionMode === 'history' && summaryChunks.length > 0) {
      for (let idx = 0; idx < summaryChunks.length; idx++) {
        msgs.push({ role: 'system', content: `[Chat Summary - Event ${idx + 1}:\n${summaryChunks[idx].text}]` });
      }
    }

    for (const msg of trimmed) {
      const contentText = getMessageTextForApi(msg);
      msgs.push({ role: msg.role, content: contentText });
    }

    if (phiText) {
      msgs.push({ role: 'system', content: phiText });
    }

    return msgs;
  };

  // Call the precise token counting endpoint on the constructed message list
  let testMsgs = buildTestMessages(trimmedMessages);
  let exactTokensObj = await api.countMessagesTokensDetailed(testMsgs, signal);

  // Prune further if the server token count exceeds the limit (leaving 15 tokens free),
  // but always keep at least the latest user message so current prompts (including /btw) are never dropped.
  while (exactTokensObj.value > maxContext - 15 && trimmedMessages.length > 1) {
    trimmedMessages.shift(); // Remove the oldest message
    testMsgs = buildTestMessages(trimmedMessages);
    exactTokensObj = await api.countMessagesTokensDetailed(testMsgs, signal);
  }

  // Calculate tokens of ALL unsummarized history messages
  let fullHistoryMetaTokens = 0;
  for (const item of messagesMeta) {
    const cachedItem = localMsgTokens.get(item.msgKey) || tokenCountCache.get(item.msgKey);
    const tokens = cachedItem ? cachedItem.value : 0;
    fullHistoryMetaTokens += tokens + 4;
  }
  const fullHistoryTokens = pinnedTokens + fullHistoryMetaTokens;
  const fullContextTokens = totalBasePromptTokens + fullHistoryTokens;
  const inWindowHistoryTokens = pinnedTokens + Math.max(0, exactTokensObj.value - basePromptTokens);

  const trimmedIds = new Set(trimmedMessages.map(m => m.id));
  const historyItems = [];

  // 1. Add pinned messages (first KEEP_FIRST messages)
  for (const msg of pinnedMessages) {
    const contentText = getMessageTextForApi(msg);
    const cachedItem = tokenCountCache.get(`msg_${msg.id}_${contentText.length}`);
    const tokens = cachedItem ? cachedItem.value : 0;
    const msgIndex = session.messages.findIndex(m => m.id === msg.id);
    historyItems.push({
      id: msg.id,
      index: msgIndex !== -1 ? msgIndex + 1 : historyItems.length + 1,
      role: msg.role,
      text: contentText,
      tokens: tokens,
      inWindow: true,
      isPinned: true
    });
  }

  // 2. Add unsummarized messages (both excluded and in-window)
  for (const item of messagesMeta) {
    const cachedItem = localMsgTokens.get(item.msgKey) || tokenCountCache.get(item.msgKey);
    const tokens = cachedItem ? cachedItem.value : 0;
    const inWin = trimmedIds.has(item.msg.id);
    const msgIndex = session.messages.findIndex(m => m.id === item.msg.id);
    historyItems.push({
      id: item.msg.id,
      index: msgIndex !== -1 ? msgIndex + 1 : historyItems.length + 1,
      role: item.msg.role,
      text: item.contentText,
      tokens: tokens,
      inWindow: inWin,
      isPinned: false
    });
  }

  const allPrecise = charTokensObj.precise &&
                     memoryTokensObj.precise &&
                     systemTokensObj.precise &&
                     summaryTokensObj.precise &&
                     pinnedTokensPrecise &&
                     phiTokensPrecise &&
                     trimmedMessages.every(msg => {
                       const contentText = getMessageTextForApi(msg);
                       const cachedItem = tokenCountCache.get(`msg_${msg.id}_${contentText.length}`);
                       return cachedItem ? cachedItem.precise : false;
                     }) &&
                     exactTokensObj.precise;

  return {
    maxContext,
    rawMaxContext,
    reservedTokens: maxTokensSetting,
    charTokens,
    charText,
    systemTokens,
    systemText: systemContentPure,
    phiTokens,
    phiText,
    memoryTokens,
    memoryText,
    summaryTokens,
    summaryChunks,
    pinnedMessages,
    fullHistoryTokens,
    fullContextTokens,
    historyTokens: inWindowHistoryTokens,
    historyItems,
    trimmedMessages,
    unsummarizedMessages: messagesMeta.map(m => m.msg),
    baseTokens: exactTokensObj.value,
    precise: allPrecise
  };
}

// ─── Build API Messages ─────────────────────────────────────────────

function buildCharacterAssistantPrefill(settings, jailbreakOverride = null) {
  let prefill = '';
  if (settings.force_reasoning && settings.reasoning_tag_open) {
    prefill += unescapeString(settings.reasoning_tag_open);
  } else if (settings.gemma4_support && (!settings.reasoning_effort || settings.reasoning_effort === 'none')) {
    let openTag = settings.reasoning_tag_open || '<|think|>';
    let closeTag = settings.reasoning_tag_close || '</|think|>';
    if (settings.change_gemma4_thinking_style) {
      openTag = '<|channel|>thought';
      closeTag = '<channel|>';
    }
    prefill += `${openTag}\n${closeTag}`;
  }

  const jailbreakPrefill = resolveJailbreakPrefill(settings, jailbreakOverride, false);
  if (jailbreakPrefill) {
    const jb = unescapeString(jailbreakPrefill);
    // Avoid duplicating the opening tag when both sources provide it (ignoring trailing whitespace/case).
    if (prefill && (
      jb.startsWith(prefill) ||
      (settings.force_reasoning && settings.reasoning_tag_open && prefill.trim() && jb.trimStart().toLowerCase().startsWith(prefill.trim().toLowerCase()))
    )) {
      prefill = jb;
    } else {
      prefill += jb;
    }
  }
  return prefill;
}

async function buildApiMessages(character, session, options = {}) {
  if (!character || !session) return [];

  const result = await computeContextAndTrimHistory(character, session, null, options);
  const settings = settingsStore.get();
  const { isCustomPersona, activePersona, userName } = resolveChatPersona(session);

  const messages = [];

  // Re-build systemContent with appropriate replacements and memory injection
  let systemContent = '';
  const charData = {
    description: replaceCharUserMacros(character.description || '', character.name, userName),
    personality: character.personality ? `Personality: ${replaceCharUserMacros(character.personality, character.name, userName)}` : '',
    scenario: character.scenario ? `Scenario: ${replaceCharUserMacros(character.scenario, character.name, userName)}` : ''
  };

  if (character.system_prompt) {
    systemContent = character.system_prompt;

    // Check if any standard placeholders are used
    const hasPlaceholders = /\{\{description\}\}/gi.test(systemContent) ||
      /\{\{personality\}\}/gi.test(systemContent) ||
      /\{\{scenario\}\}/gi.test(systemContent);

    // Replace placeholders
    systemContent = systemContent.replace(/\{\{description\}\}/gi, charData.description);
    systemContent = systemContent.replace(/\{\{personality\}\}/gi, charData.personality);
    systemContent = systemContent.replace(/\{\{scenario\}\}/gi, charData.scenario);

    // If no placeholders were used, prepend character info automatically to ensure context
    if (!hasPlaceholders) {
      const parts = [charData.description, charData.personality, charData.scenario].filter(Boolean);
      if (parts.length > 0) {
        systemContent = parts.join('\n\n') + '\n\n' + systemContent;
      }
    }
  } else {
    // Use active preset if available, otherwise build from fields
    const activePresetId = settings.active_system_prompt_preset_id;
    const presets = settings.system_prompt_presets || [];
    const activePreset = presets.find(p => p.id === activePresetId);

    if (activePreset) {
      systemContent = activePreset.content;

      // Check if any standard placeholders are used
      const hasPlaceholders = /\{\{description\}\}/gi.test(systemContent) ||
        /\{\{personality\}\}/gi.test(systemContent) ||
        /\{\{scenario\}\}/gi.test(systemContent);

      // Replace placeholders
      systemContent = systemContent.replace(/\{\{description\}\}/gi, charData.description);
      systemContent = systemContent.replace(/\{\{personality\}\}/gi, charData.personality);
      systemContent = systemContent.replace(/\{\{scenario\}\}/gi, charData.scenario);

      // If no placeholders were used, prepend character info automatically to ensure context
      if (!hasPlaceholders) {
        const parts = [charData.description, charData.personality, charData.scenario].filter(Boolean);
        if (parts.length > 0) {
          systemContent = parts.join('\n\n') + '\n\n' + systemContent;
        }
      }
    } else {
      // Fallback to building from fields
      const parts = [charData.description, charData.personality, charData.scenario].filter(Boolean);
      systemContent = parts.join('\n\n') || `You are ${character.name}.`;
    }
  }

  const exMode = settings.example_messages_mode || 'chat';
  let exampleChatMsgs = [];
  let exampleSystemText = '';

  if (character.message_examples && character.message_examples.trim() && exMode !== 'off') {
    const parsedEx = parseMessageExamples(character.message_examples, userName, character.name);
    if (exMode === 'chat') {
      exampleChatMsgs = parsedEx.messages;
    } else if (exMode === 'system') {
      exampleSystemText = parsedEx.formattedSystemText;
    }
  }

  if (exampleSystemText) {
    systemContent += `\n\n${exampleSystemText}`;
  }

  // Replace placeholders
  systemContent = replaceCharUserMacros(systemContent, character.name, userName);

  // Inject persona description if active
  if (isCustomPersona && activePersona && activePersona.description) {
    let personaStr = replaceCharUserMacros(activePersona.description, character.name, userName);
    systemContent += `\n\n[USER PERSONA]\nThe user's persona is as follows. Treat the user as this persona:\n${personaStr}`;
  }

  // Add formatting instructions based on settings
  const formattingInstructions = [];

  // Response Length
  if (settings.response_length === 'short') {
    formattingInstructions.push("Write extremely short, brief, and concise responses. Limit yourself to 1-2 sentences maximum. No fluff.");
  } else if (settings.response_length === 'medium') {
    formattingInstructions.push("Write balanced, moderately detailed responses. Strictly limit your response to about 650 characters (letters and spaces) maximum.");
  } else if (settings.response_length === 'long') {
    formattingInstructions.push("Write very long, detailed, and expansive responses. Elaborate on everything and be as verbose as possible.");
  }

  // Description Depth
  if (settings.description_depth > 0) {
    const depthPrompts = [
      "",
      "Add brief descriptions of the scene.",
      "Include vivid and clear descriptions of the environment and atmosphere.",
      "Provide highly detailed and immersive scene descriptions with sensory details.",
      "Describe every scene with extreme detail and atmosphere, focusing on deep sensory information, textures, sounds, and intense character introspection. Be extremely descriptive."
    ];
    formattingInstructions.push(depthPrompts[settings.description_depth]);
  }

  if (formattingInstructions.length > 0) {
    systemContent += `\n\n[MANDATORY FORMATTING RULES]\n${formattingInstructions.join("\n")}`;
  }

  // Inject Novelty Ledger (explored continuations from previous chats) if enabled
  const ledgerContext = noveltyLedgerService.getLedgerPromptContext(character.id, session.id, character.name, userName);
  if (ledgerContext) {
    systemContent += `\n\n${ledgerContext}`;
  }

  // Apply Gemma 4 thinking style directive if experimental toggle is enabled and reasoning effort is Lite (medium)
  if (settings.gemma4_support && settings.change_gemma4_thinking_style && settings.reasoning_effort === 'medium') {
    systemContent += `\n\nCORE INSTRUCTION:
Before answering, you must use your internal monologue channel.
1. When you enter the <|channel|>thought channel, think in the first person ("I"). Think like a curious, analytical researcher. 
2. Do NOT use bullet points or asterisks (*) for every line. Write in natural, cohesive paragraphs.
3. Structure your logic, verify assumptions, and prepare the response.
4. After closing the thought channel with <channel|>, provide your final response.
5. Think extremely concise and briefly.`;
  }

  const injectionMode = settings.summary_injection_mode || 'system';

  // Append summary chunks directly to the end of main system message if in system mode
  if (injectionMode === 'system' && result.summaryChunks && result.summaryChunks.length > 0) {
    const lines = result.summaryChunks.map((c, idx) => `Event ${idx + 1}: ${c.text}`);
    systemContent += `\n\n[Chat Summary]\n${lines.join('\n\n')}`;
  }

  // Prepend tool prompt (e.g. /dice <system-reminder> guidance) at the very beginning of the system prompt
  const resolvedDicePrompt = getResolvedDiceSystemPrompt(settings, character, userName);
  if (resolvedDicePrompt) {
    systemContent = systemContent ? `${resolvedDicePrompt}\n\n${systemContent}` : resolvedDicePrompt;
  }

  if (options.activeBtwTurnId) {
    const btwGuidance = 'Note: The user message may begin with a <system-reminder> notice for a /btw side question. Follow it silently without quoting the tag, and answer the user question directly.';
    systemContent = systemContent ? `${systemContent}\n\n${btwGuidance}` : btwGuidance;
  }

  // Prepend <|think|> for Gemma 4 thinking models when reasoning effort is active and Google's thinking preset is enabled
  if (settings.gemma4_support && settings.gemma4_google_thinking_preset && settings.reasoning_effort && settings.reasoning_effort !== 'none') {
    systemContent = '<|think|>\n' + systemContent;
  }

  messages.push({ role: 'system', content: systemContent });

  // Inject separate example chat messages if in 'chat' mode
  for (const exMsg of exampleChatMsgs) {
    messages.push({ role: exMsg.role, content: exMsg.content });
  }

  // ─── LOREBOOK INJECTION ───────────────────────────────────────────
  try {
    const activeSessionId = (typeof chatStore !== 'undefined' && chatStore.getCurrentSession()) ? chatStore.getCurrentSession().id : 'default';
    const savedState = await idbGet(`llmchat_active_lorebooks_${activeSessionId}`);
    const activeLorebookState = savedState ? JSON.parse(savedState) : {};
    const allLorebooks = typeof lorebookStore !== 'undefined' ? lorebookStore.getAll() : [];
    const activeBooks = allLorebooks.filter(b => activeLorebookState[b.id]);
    
    if (activeBooks.length > 0 && result.trimmedMessages) {
      // Scan the last few messages for keywords
      const recentMessages = result.trimmedMessages.slice(-3);
      const textToScan = recentMessages.map(m => m.role === 'user' ? (m.translated_content || m.content) : (m.original_text || m.content)).join('\n');
      
      const matchedEntries = lorebookStore.scanText(textToScan, activeBooks);
      if (matchedEntries.length > 0) {
        console.log(`[Lorebooks] Activated ${matchedEntries.length} entries.`);
        const lorebookText = matchedEntries.map(e => replaceCharUserMacros(e.content, character.name || 'Assistant', userName)).join('\n\n');
        messages.push({ role: 'system', content: `[World Info / Lorebook Context]\n${lorebookText}` });
      }
    }
  } catch (e) {
    console.error('Failed to inject Lorebooks', e);
  }

  // ─── KNOWLEDGE SKILLS / AGENTIC RAG INJECTION ─────────────────────
  let activeChatFolderSkills = [];
  try {
    const activeKnowledgeSkills = await getChatActiveKnowledgeSkills(session);
    if (activeKnowledgeSkills.length > 0) {
      activeChatFolderSkills = activeKnowledgeSkills.filter(s => s.is_folder);
      const kbParts = ['[ACTIVE KNOWLEDGE SKILLS]'];
      for (const skill of activeKnowledgeSkills) {
        if (skill.is_folder) {
          const manifest = await skillsStore.buildFolderSkillManifest(skill);
          kbParts.push(`### Knowledge Folder: ${skill.name}\n${skill.content || '(No overview content yet)'}\n\n${manifest}`);
        } else {
          kbParts.push(`### Skill: ${skill.name}\n${skill.content || ''}`);
        }
      }
      if (activeChatFolderSkills.length > 0) {
        const useNativeKnowledge = isChatNativeToolCallingEnabled(settings);
        const directive = buildChatKnowledgeToolDirective(activeChatFolderSkills, { useNativeTools: useNativeKnowledge });
        if (directive) kbParts.push(directive);
      }
      messages.push({ role: 'system', content: kbParts.join('\n\n') });
    }
  } catch (e) {
    console.error('Failed to inject Knowledge Skills', e);
  }

  const isGlm53 = settings.selected_model_type === 'glm53';
  const isGlimmer15 = settings.selected_model_type === 'glimmer15';
  const glimmerPreserve = !!(settings.preserve_thinking ?? settings.genai_preserve_thinking);
  const shouldClearGlmThinking = (isGlm53 && (settings.glm53_clear_thinking !== false))
    || (isGlimmer15 && !glimmerPreserve);
  const shouldPreserveGlmThinking = (isGlm53 && (settings.glm53_clear_thinking === false))
    || (isGlimmer15 && glimmerPreserve);

  const formatAssistantMsg = (msg) => {
    let content = msg.original_text || msg.content || '';
    if (shouldClearGlmThinking) {
      content = stripThinkingTags(content);
      return { role: 'assistant', content };
    }
    if (shouldPreserveGlmThinking) {
      content = stripThinkingTags(content);
      const res = { role: 'assistant', content };
      if (msg.thinking) {
        res.reasoning_content = msg.thinking;
      }
      return res;
    }
    if (settings.preserve_thinking || settings.genai_preserve_thinking) {
      const openTag = (settings.reasoning_tag_open || '<think>').trim();
      const closeTag = (settings.reasoning_tag_close || '</think>').trim();
      if (msg.thinking && typeof content === 'string' && !content.includes(openTag)) {
        content = `${openTag}\n${msg.thinking.trim()}\n${closeTag}\n\n${content}`.trim();
      }
    }
    return { role: 'assistant', content };
  };

  // Inject pinned first 3 messages (always present, before summaries)
  for (const msg of result.pinnedMessages) {
    if (msg.role === 'assistant') {
      messages.push(formatAssistantMsg(msg));
    } else {
      const content = msg.role === 'user' ? getMessageTextForApi(msg) : (msg.translated_content || msg.content);
      messages.push({ role: msg.role, content });
    }
  }
  /* dead code
  if (false) {
  for (const msg of result.pinnedMessages) {
    if (msg.role === 'assistant') {
      messages.push(formatAssistantMsg(msg));
    } else {
      const content = msg.translated_content || msg.content;
      messages.push({ role: msg.role, content });
    }
  }
    /* dead code
      let content = '';
    if (msg.role === 'assistant' && (settings.preserve_thinking || settings.genai_preserve_thinking)) {
      const openTag = (settings.reasoning_tag_open || '<think>').trim();
      const closeTag = (settings.reasoning_tag_close || '</think>').trim();
      if (msg.thinking && typeof content === 'string' && !content.includes(openTag)) {
        content = `${openTag}\n${msg.thinking.trim()}\n${closeTag}\n\n${content}`.trim();
      }
    }
    messages.push({ role: msg.role, content: content });
  }
  }

  */

  // Inject summary chunks in history if mode is 'history'
  if (injectionMode === 'history' && result.summaryChunks && result.summaryChunks.length > 0) {
    for (let idx = 0; idx < result.summaryChunks.length; idx++) {
      const chunk = result.summaryChunks[idx];
      messages.push({ role: 'system', content: `[Chat Summary - Event ${idx + 1}:\n${chunk.text}]` });
    }
  }

  // Append trimmed messages (sliding window after last chunk)
  for (let i = 0; i < result.trimmedMessages.length; i++) {
    const msg = result.trimmedMessages[i];
    const isLast = (i === result.trimmedMessages.length - 1);
    if (isLast && options.isContinuation && msg.role === 'assistant') {
      const assistantMsg = {
        role: 'assistant',
        content: msg.original_text || msg.content || ''
      };
      if (msg.thinking) {
        assistantMsg.reasoning_content = msg.thinking;
      }
      messages.push(assistantMsg);
      continue;
    }

    if (msg.role === 'assistant') {
      messages.push(formatAssistantMsg(msg));
    } else {
      const content = msg.role === 'user' ? getMessageTextForApi(msg) : (msg.translated_content || msg.content);
      messages.push({ role: msg.role, content });
    }
  }
    /* dead code
      let content = '';
    if (msg.role === 'assistant' && (settings.preserve_thinking || settings.genai_preserve_thinking)) {
      const openTag = (settings.reasoning_tag_open || '<think>').trim();
      const closeTag = (settings.reasoning_tag_close || '</think>').trim();
      if (msg.thinking && typeof content === 'string' && !content.includes(openTag)) {
        content = `${openTag}\n${msg.thinking.trim()}\n${closeTag}\n\n${content}`.trim();
      }
    }
    messages.push({ role: msg.role, content: content });
  }
  }

  */
  // Ensure that in continuation mode, the target assistant message is at the end of messages
  if (options.isContinuation) {
    const lastMsg = messages[messages.length - 1];
    if (!lastMsg || lastMsg.role !== 'assistant') {
      const targetMsg = options.targetAssistantMsg || session.messages.slice().reverse().find(m => m.role === 'assistant' && !m.isBtw);
      if (targetMsg) {
        const assistantMsg = {
          role: 'assistant',
          content: targetMsg.original_text || targetMsg.content || ''
        };
        if (targetMsg.thinking) {
          assistantMsg.reasoning_content = targetMsg.thinking;
        }
        messages.push(assistantMsg);
      }
    }
  }

  // Inject character memory context into the latest user message
  const memoryContext = memoryService.getMemoryContext(character.id);
  if (memoryContext) {
    let lastUserIdx = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx !== -1) {
      messages[lastUserIdx].content = `${memoryContext}\n\n${messages[lastUserIdx].content}`;
    } else {
      messages.push({ role: 'user', content: memoryContext });
    }
  }

  // Apply RAG context retention depth across past user messages
  const depthSetting = settings.genai_rag_context_depth !== undefined ? settings.genai_rag_context_depth : 1;
  if (depthSetting < 10) {
    let userMsgCount = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user') {
        userMsgCount++;
        if (userMsgCount > depthSetting) {
          if (typeof messages[i].content === 'string') {
            messages[i].content = messages[i].content.replace(
              /<context>[\s\S]*?<\/context>/gi,
              '<context>\n[RAG context was removed to save tokens]\n</context>'
            );
          }
        }
      }
    }
  }
  // ─── POST-HISTORY INSTRUCTIONS (PHI) ──────────────────────────────
  // Injected after history at depth 0, right before generation / reasoning prefill
  const phiContent = (result && result.phiText) ? result.phiText : (character.post_history_instructions ? replaceCharUserMacros(character.post_history_instructions.trim(), character.name || 'Assistant', userName) : '');
  if (phiContent) {
    messages.push({ role: 'system', content: phiContent });
  }

  // ASSISTANT PREFILL (reasoning + jailbreak) — single assistant message
  // When native Knowledge RAG tools are active and no explicit jailbreak prefill is configured,
  // omit automatic empty assistant prefill so OpenAI-compatible backends can emit native tool_calls cleanly.
  if (!options.isContinuation) {
    const hasExplicitJailbreak = !!resolveJailbreakPrefill(settings, options.jailbreakOverride ?? null, false);
    const deferPrefillForNativeKb = activeChatFolderSkills.length > 0 && isChatNativeToolCallingEnabled(settings) && !hasExplicitJailbreak;
    const prefill = deferPrefillForNativeKb ? '' : buildCharacterAssistantPrefill(settings, options.jailbreakOverride ?? null);
    if (prefill) {
      messages.push({ role: 'assistant', content: prefill });
    }
  }

  return messages;
}

// ─── Stop Generation ────────────────────────────────────────────────

function stopGeneration() {
  if (chatButtonState === 'skip') {
    skipStreamingAnimation();
    return;
  }
  if (appState.abortController) {
    appState.abortController.abort();
  }
}

// ─── DOM Helpers ────────────────────────────────────────────────────

function clearMessages() {
  settleAllMessageFlights();
  userHasScrolledUp = false;
  cancelPendingChatScroll();
  messagesContainer.innerHTML = '';
  emptyState = null;
}

const CHAT_BTW_OFF_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`;
const CHAT_BTW_RESTORE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
const CHAT_BENTO_TRIGGER_ICON = `<svg class="chat-trigger-grid-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><rect x="1.5" y="1.5" width="5" height="5" rx="1.4"/><rect x="9.5" y="1.5" width="5" height="5" rx="1.4" opacity="0.65"/><rect x="1.5" y="9.5" width="5" height="5" rx="1.4" opacity="0.65"/><rect x="9.5" y="9.5" width="5" height="5" rx="1.4"/></svg>`;

function closeChatActionsCloud(el) {
  const anchor = el?.querySelector('.chat-actions-anchor');
  const cloud = el?.querySelector('.chat-actions-cloud');
  if (!anchor || !cloud) return;
  document.getElementById('global-custom-tooltip')?.classList.add('hidden');
  if (anchor._closeTimer) {
    clearTimeout(anchor._closeTimer);
    anchor._closeTimer = null;
  }
  cloud.classList.remove('is-expanded');
  if (anchor._elevateTimer) clearTimeout(anchor._elevateTimer);
  anchor._elevateTimer = setTimeout(() => {
    anchor._elevateTimer = null;
    if (!cloud.classList.contains('is-expanded')) {
      el.classList.remove('has-elevated-actions');
      el.closest('.btw-branch-group')?.classList.remove('has-elevated-actions');
      cloud.classList.remove('open-upward');
      cloud.style.removeProperty('--bento-shift-x');
    }
  }, 460);
}

async function toggleChatMessageBtw(msg, el, character) {
  if (!msg || !el || !appState.currentChat) return;
  if (appState.isGenerating) {
    showToast('Please wait for generation to finish', 'warning');
    return;
  }

  const nextIsBtw = !msg.isBtw;
  document.getElementById('global-custom-tooltip')?.classList.add('hidden');
  msg.isBtw = nextIsBtw;
  delete msg.btw_turn_id;

  chatStore.updateMessage(msg.id, { isBtw: nextIsBtw, btw_turn_id: null });
  await chatStore.saveCurrentSession();

  el.classList.toggle('btw-message', nextIsBtw);
  if (nextIsBtw) {
    el.dataset.btwManual = '1';
  } else {
    delete el.dataset.btwManual;
  }

  if (nextIsBtw) {
    el.querySelectorAll('.length-limit-notice').forEach(n => n.remove());
    el.querySelectorAll('.continuation-options').forEach(o => o.remove());
  }

  populateChatActionsCloud(el, msg, character);
  renderMessageSwipeControls(el, msg);

  syncBtwCollapseGroups(messagesContainer, {
    messageSelector: '.message',
    btwSelector: '.message.btw-message',
    toggleClass: 'btw-collapse-toggle',
    groupClass: 'btw-branch-group',
    userSelector: '.message.user',
    keepExpandedEl: nextIsBtw ? el : null,
  });

  updateRegenerateVisibility();
  updateContinueVisibility();
  updateContextIndicator(false, true);

  showToast(
    nextIsBtw ? 'Moved to /btw — excluded from prompt' : 'Restored to prompt history',
    'info'
  );
}

function populateChatActionsCloud(el, msg, character = null) {
  const anchorEl = el.querySelector('.chat-actions-anchor');
  if (!anchorEl) return;

  const isUser = msg.role === 'user';
  const isBtw = !!msg.isBtw;
  const isShowingTranslation = !!(msg.translated_content && !msg.show_original);

  // Clean up previous listeners/timers when re-rendering (e.g., after /btw toggle)
  if (anchorEl._bentoAbortController) {
    anchorEl._bentoAbortController.abort();
  }
  if (anchorEl._closeTimer) {
    clearTimeout(anchorEl._closeTimer);
    anchorEl._closeTimer = null;
  }
  if (anchorEl._elevateTimer) {
    clearTimeout(anchorEl._elevateTimer);
    anchorEl._elevateTimer = null;
  }
  el.classList.remove('has-elevated-actions');
  el.closest('.btw-branch-group')?.classList.remove('has-elevated-actions');

  const ac = new AbortController();
  anchorEl._bentoAbortController = ac;

  anchorEl.classList.toggle('is-btw', isBtw);

  const chevronSvg = isUser
    ? `<svg class="chat-trigger-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`
    : `<svg class="chat-trigger-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;

  const triggerGlyph = isBtw
    ? `<span class="chat-trigger-btw-tag">/btw</span>`
    : CHAT_BENTO_TRIGGER_ICON;

  const triggerInner = isUser
    ? `${chevronSvg}${triggerGlyph}`
    : `${triggerGlyph}${chevronSvg}`;

  anchorEl.innerHTML = `
    <div class="chat-actions-cloud ${isUser ? 'is-user' : 'is-assistant'}${isBtw ? ' is-btw' : ''}">
      <div class="chat-actions-trigger" aria-hidden="true">${triggerInner}</div>
      <div class="chat-actions-bento" role="toolbar" aria-label="Message actions">
        ${(!isBtw && !isUser) ? `
        <button class="chat-bento-btn btn-regenerate hidden" type="button" data-custom-tooltip="Regenerate response" data-tooltip-delay="2000" aria-label="Regenerate">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1 4v6h6M23 20v-6h-6"/><path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4l-4.64 4.36A9 9 0 0 1 3.51 15"/>
          </svg>
          <span class="bento-label">Regenerate</span>
        </button>
        <button class="chat-bento-btn btn-continue-msg hidden ${msg.finish_reason === 'length' ? 'highlight' : ''}" type="button" data-custom-tooltip="Continue generation" data-tooltip-delay="2000" aria-label="Continue">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="5 3 19 12 5 21 5 3"/>
            <line x1="19" y1="5" x2="19" y2="19"/>
          </svg>
          <span class="bento-label">Continue</span>
        </button>
        ` : ''}
        ${isBtw ? '' : `
        <button class="chat-bento-btn btn-edit-msg" type="button" data-custom-tooltip="Edit message" data-tooltip-delay="2000" aria-label="Edit">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
          <span class="bento-label">Edit</span>
        </button>
        <button class="chat-bento-btn btn-branch-msg" type="button" data-custom-tooltip="Branch from this message" data-tooltip-delay="2000" aria-label="Branch">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="6" y1="3" x2="6" y2="15"/>
            <circle cx="18" cy="6" r="3"/>
            <circle cx="6" cy="18" r="3"/>
            <path d="M18 9a9 9 0 0 1-9 9"/>
          </svg>
          <span class="bento-label">Branch</span>
        </button>
        `}
        <button class="chat-bento-btn btn-translate-msg${isShowingTranslation ? ' is-active' : ''}" type="button" data-custom-tooltip="${isShowingTranslation ? 'Show original text' : 'Translate message'}" data-tooltip-delay="2000" aria-label="${isShowingTranslation ? 'Original' : 'Translate'}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
            <text x="12" y="15" font-family="sans-serif" font-size="10" font-weight="bold" text-anchor="middle" stroke="none" fill="currentColor">あ</text>
          </svg>
          <span class="bento-label">${isShowingTranslation ? 'Original' : 'Translate'}</span>
        </button>
        <button class="chat-bento-btn btn-copy" type="button" data-custom-tooltip="Copy" data-tooltip-delay="2000" aria-label="Copy">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          <span class="bento-label">Copy</span>
        </button>
        ${isBtw ? '' : `
        <button class="chat-bento-btn btn-ai-comment" type="button" data-custom-tooltip="AI Comment" data-tooltip-delay="2000" aria-label="AI Comment">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
            <path d="M12 7l1.5 3 3.5.5-2.5 2.5.5 3.5-3-1.5-3 1.5.5-3.5-2.5-2.5 3.5-.5z"/>
          </svg>
          <span class="bento-label">Comment</span>
        </button>
        ${isUser ? '' : `
        <button class="chat-bento-btn btn-illustrate-msg" type="button" data-custom-tooltip="Generate Illustration" data-tooltip-delay="2000" aria-label="Generate Illustration">
          <svg viewBox="0 0 512 512" fill="currentColor" class="bento-brush-icon">
            <g transform="translate(0.000000,512.000000) scale(0.100000,-0.100000)">
              <path d="M4903 4956 c-305 -96 -1216 -820 -2401 -1909 l-292 -269 79 -87 c44 -47 212 -217 373 -378 l293 -291 140 155 c835 927 1486 1719 1807 2198 157 234 229 397 214 479 -9 48 -49 93 -94 106 -47 13 -67 12 -119 -4z"/>
              <path d="M1830 2414 c-107 -104 -195 -192 -195 -195 0 -3 173 -181 384 -395 l383 -389 129 135 c71 74 156 164 188 200 l59 65 -377 384 -377 384 -194 -189z"/>
              <path d="M1320 2019 c-344 -73 -553 -224 -685 -494 -59 -119 -90 -222 -136 -440 -93 -441 -157 -541 -369 -576 -39 -7 -82 -20 -95 -31 -52 -41 -39 -125 25 -158 60 -31 288 -97 426 -124 490 -95 935 -24 1229 198 238 179 415 463 491 788 l18 78 -385 387 c-221 223 -392 389 -404 390 -11 1 -63 -7 -115 -18z"/>
            </g>
          </svg>
        </button>
        `}
        `}
        <button class="chat-bento-btn btn-toggle-btw${isBtw ? ' is-active' : ''}" type="button" data-custom-tooltip="${isBtw ? 'Restore from /btw to prompt' : 'Move to /btw (exclude from prompt)'}" data-tooltip-delay="2000" aria-label="${isBtw ? 'Restore from /btw' : 'Move to /btw'}">
          ${isBtw ? CHAT_BTW_RESTORE_ICON : CHAT_BTW_OFF_ICON}
          <span class="bento-label">${isBtw ? 'Restore' : '/btw'}</span>
        </button>
        <button class="chat-bento-btn btn-delete-msg delete" type="button" data-custom-tooltip="Delete message" data-tooltip-delay="2000" aria-label="Delete">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
          <span class="bento-label">Delete</span>
        </button>
      </div>
    </div>
  `;

  const cloudEl = anchorEl.querySelector('.chat-actions-cloud');
  const openCloud = () => {
    if (!cloudEl) return;
    if (anchorEl._closeTimer) {
      clearTimeout(anchorEl._closeTimer);
      anchorEl._closeTimer = null;
    }
    if (anchorEl._elevateTimer) {
      clearTimeout(anchorEl._elevateTimer);
      anchorEl._elevateTimer = null;
    }

    if (!cloudEl.classList.contains('is-expanded')) {
      const scrollRect = messagesContainer?.getBoundingClientRect();
      const anchorRect = anchorEl.getBoundingClientRect();
      const computed = getComputedStyle(cloudEl);
      const bentoW = parseFloat(computed.getPropertyValue('--bento-w')) || 284;
      const bentoH = parseFloat(computed.getPropertyValue('--bento-h')) || 122;

      if (scrollRect) {
        const dockEl = document.querySelector('#chat-input-area .chat-input-dock') || document.getElementById('chat-input-area');
        const headerBtn = document.getElementById('btn-toggle-sidebar');
        const dockTop = dockEl ? dockEl.getBoundingClientRect().top : scrollRect.bottom;
        const headerBottom = headerBtn ? headerBtn.getBoundingClientRect().bottom + 8 : scrollRect.top + 68;

        const bottomBound = Math.min(scrollRect.bottom, dockTop - 8, window.innerHeight);
        const topBound = Math.max(scrollRect.top, headerBottom);
        const spaceBelow = bottomBound - anchorRect.top;
        const spaceAbove = anchorRect.bottom - topBound;
        cloudEl.classList.toggle('open-upward', spaceBelow < bentoH + 6 && spaceAbove > spaceBelow);

        let shiftX = 0;
        if (isUser) {
          const leftOverflow = (scrollRect.left + 12) - (anchorRect.right - bentoW);
          if (leftOverflow > 0) shiftX = -Math.min(leftOverflow, bentoW - 52);
        } else {
          const rightOverflow = (anchorRect.left + bentoW) - (scrollRect.right - 12);
          if (rightOverflow > 0) shiftX = -Math.min(rightOverflow, bentoW - 52);
        }
        cloudEl.style.setProperty('--bento-shift-x', `${shiftX}px`);
      }

      el.classList.add('has-elevated-actions');
      el.closest('.btw-branch-group')?.classList.add('has-elevated-actions');
      cloudEl.classList.add('is-expanded');
    }
  };

  const scheduleCloseCloud = () => {
    if (anchorEl._closeTimer) clearTimeout(anchorEl._closeTimer);
    anchorEl._closeTimer = setTimeout(() => {
      anchorEl._closeTimer = null;
      if (!anchorEl.matches(':hover')) {
        closeChatActionsCloud(el);
      }
    }, 115);
  };

  anchorEl.addEventListener('pointerenter', openCloud, { signal: ac.signal });
  anchorEl.addEventListener('pointerleave', scheduleCloseCloud, { signal: ac.signal });
  cloudEl?.querySelector('.chat-actions-trigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openCloud();
  }, { signal: ac.signal });

  // Translate button
  const translateBtn = anchorEl.querySelector('.btn-translate-msg');
  translateBtn?.addEventListener('click', async () => {
    const settings = settingsStore.get();
    const contentEl = el.querySelector('.message-text');
    const target = msg.role === 'user' ? (settings.outgoing_target_language || 'English') : (settings.target_language || 'Russian');

    const syncTranslateBtnLabel = () => {
      const showingTrans = !!(msg.translated_content && !msg.show_original);
      translateBtn.classList.toggle('is-active', showingTrans);
      translateBtn.setAttribute('data-custom-tooltip', showingTrans ? 'Show original text' : 'Translate message');
      const lbl = translateBtn.querySelector('.bento-label');
      if (lbl) lbl.textContent = showingTrans ? 'Original' : 'Translate';
    };

    // If already translated, toggle between original and translated
    if (msg.translated_content) {
      msg.show_original = !msg.show_original;
      chatStore.updateMessage(msg.id, { show_original: msg.show_original });
      await chatStore.saveCurrentSession();
      syncTranslateBtnLabel();

      const newDisplayContent = msg.show_original ? msg.content : msg.translated_content;

      contentEl.classList.add('block-replacing-out');
      setTimeout(() => {
        let html = '';
        if (msg.thinking) html += createThinkingBlockHTML(msg.thinking, false, settings.glm47_support, msg.thinking_time || 0, settings.reasoning_effort, settings.max_tokens);
        const cleaned = stripJsonBlocks(newDisplayContent, false);
        let formatted = renderMarkdown(cleaned);
        formatted = processCharacterMentions(formatted);
        html += formatted;
        contentEl.innerHTML = html;
        contentEl.classList.remove('block-replacing-out');
        contentEl.classList.add('block-replacing-in');
        setTimeout(() => contentEl.classList.remove('block-replacing-in'), 400);
      }, 300);
      return;
    }

    // Ensure spans exist for the replacement effect
    if (!contentEl.querySelector('.word-blur')) {
      const displayContent = (msg.translated_content && !msg.show_original) ? msg.translated_content : msg.content;
      const cleaned = stripJsonBlocks(displayContent, false);
      let formatted = renderMarkdown(cleaned);
      formatted = processCharacterMentions(formatted);
      contentEl.innerHTML = wrapWordsInSpans(formatted);
    }

    const translated = await performStreamingTranslation(contentEl, msg.content, target);
    if (translated) {
      msg.translated_content = translated;
      msg.show_original = false;
      chatStore.updateMessage(msg.id, { translated_content: translated, show_original: false });
      await chatStore.saveSession(appState.currentChat);
      syncTranslateBtnLabel();
    }
  });

  // Copy button
  anchorEl.querySelector('.btn-copy')?.addEventListener('click', () => {
    const copyContent = (msg.translated_content && !msg.show_original) ? msg.translated_content : msg.content;
    navigator.clipboard.writeText(copyContent);
    showToast('Copied to clipboard');
  });

  // /btw toggle button
  anchorEl.querySelector('.btn-toggle-btw')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleChatMessageBtw(msg, el, character);
  });

  // Delete button
  anchorEl.querySelector('.btn-delete-msg')?.addEventListener('click', () => {
    if (el.classList.contains('is-deleting')) return;
    closeChatActionsCloud(el);
    const btwGroup = el.closest('.btw-branch-group');
    chatStore.deleteMessage(msg.id);

    if (appState.suggestionsAbortController) {
      appState.suggestionsAbortController.abort();
      appState.suggestionsAbortController = null;
    }

    const options = messagesContainer.querySelectorAll('.continuation-options');
    options.forEach(opt => opt.remove());

    if (Array.isArray(el._branchMarkers) && el._branchMarkers.length > 0) {
      el._branchMarkers.forEach(marker => {
        if (marker && marker.isConnected) {
          animateRemoveMessage(marker);
        }
      });
    }

    animateRemoveMessage(el, () => {
      if (btwGroup && btwGroup.isConnected) {
        const remaining = btwGroup.querySelectorAll('.message');
        const toggleEl = btwGroup.previousElementSibling;
        if (remaining.length === 0) {
          if (toggleEl?.classList.contains('btw-collapse-toggle')) toggleEl.remove();
          btwGroup.remove();
        } else if (toggleEl?.classList.contains('btw-collapse-toggle')) {
          const qCount = countBtwGroupItems(btwGroup, '.message.user');
          const expanded = btwGroup.dataset.collapsed !== '1' && !btwGroup.classList.contains('is-collapsed');
          toggleEl.textContent = formatBtwCollapseText(qCount, expanded);
        }
      }
      updateRegenerateVisibility();
      updateContinueVisibility();
    });

    chatStore.saveCurrentSession();
    updateRegenerateVisibility();
    updateContinueVisibility();
    updateContextIndicator();
  });

  // Edit button
  anchorEl.querySelector('.btn-edit-msg')?.addEventListener('click', () => {
    closeChatActionsCloud(el);
    enterEditMode(msg, el);
  });

  // Branch button
  anchorEl.querySelector('.btn-branch-msg')?.addEventListener('click', () => {
    closeChatActionsCloud(el);
    branchCharacterChat(msg);
  });

  // AI Comment button
  anchorEl.querySelector('.btn-ai-comment')?.addEventListener('click', () => {
    closeChatActionsCloud(el);
    requestAiComment(msg, character || appState.currentCharacter);
  });

  // Paintbrush (manual illustration) button
  anchorEl.querySelector('.btn-illustrate-msg')?.addEventListener('click', () => {
    closeChatActionsCloud(el);
    const activeChar = appState.currentCharacter;
    const session = appState.currentChat;
    if (!activeChar || !session) {
      showToast('Please select a character first', 'error');
      return;
    }

    const freshSettings = settingsStore.get();
    if (!freshSettings.comfyui_enabled) {
      showToast('ComfyUI is disabled in settings', 'warning');
      return;
    }

    showToast('Starting manual image generation...', 'success');
    triggerAutomaticImageGeneration(activeChar, session, msg.content, msg);
  });

  // Regenerate button
  anchorEl.querySelector('.btn-regenerate')?.addEventListener('click', () => {
    closeChatActionsCloud(el);
    regenerateResponse(msg, el);
  });

  // Continue button
  anchorEl.querySelector('.btn-continue-msg')?.addEventListener('click', () => {
    closeChatActionsCloud(el);
    continueAssistantMessage(msg, el);
  });
}

function extractSwipeSnapshot(msg) {
  return {
    content: msg.content ?? '',
    thinking: msg.thinking ?? null,
    thinking_time: msg.thinking_time || 0,
    translated_content: msg.translated_content ?? null,
    show_original: !!msg.show_original,
    original_text: msg.original_text ?? null,
    finish_reason: msg.finish_reason ?? null,
    options: Array.isArray(msg.options) ? [...msg.options] : null,
    timestamp: msg.timestamp || new Date().toISOString(),
  };
}

function applySwipeSnapshotToMsg(msg, snap) {
  if (!msg || !snap) return;
  msg.content = snap.content ?? '';
  msg.thinking = snap.thinking ?? null;
  msg.thinking_time = snap.thinking_time || 0;
  msg.translated_content = snap.translated_content ?? null;
  msg.show_original = !!snap.show_original;
  msg.original_text = snap.original_text ?? null;
  msg.finish_reason = snap.finish_reason ?? null;
  msg.options = Array.isArray(snap.options) ? [...snap.options] : null;
  msg.knowledge_tools = Array.isArray(snap.knowledge_tools) && snap.knowledge_tools.length > 0 ? [...snap.knowledge_tools] : undefined;
  if (snap.timestamp) msg.timestamp = snap.timestamp;
}

function buildMessageDisplayHtml(msg, isStreaming = false) {
  const settings = settingsStore.get();
  let contentHtml = '';
  let msgThinking = msg.thinking;
  let msgContent = (msg.translated_content && !msg.show_original) ? msg.translated_content : msg.content;

  if (!msgThinking && msgContent && hasInlineThinkingTag(msgContent, settings.reasoning_tag_open, settings.reasoning_tag_close)) {
    const parsed = parseThinking(msgContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
    if (parsed.thinking) {
      msgThinking = parsed.thinking;
      msgContent = parsed.content;
    }
  }

  if (msgThinking) {
    msgContent = stripLeadingThinkingTags(msgContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
    contentHtml += createThinkingBlockHTML(msgThinking, false, false, msg.thinking_time || 0, settings.reasoning_effort, settings.max_tokens);
  }

  const cleanedContent = stripJsonBlocks(msgContent, isStreaming);
  let formatted = renderMarkdown(cleanedContent);
  formatted = processCharacterMentions(formatted);
  contentHtml += formatted;
  return contentHtml;
}

function renderMessageSwipeControls(msgEl, msg, { isStreaming = false } = {}) {
  const metaEl = msgEl?.querySelector('.message-meta');
  if (!metaEl) return;

  const existing = metaEl.querySelector('.msg-swipe-controls');
  const shouldShow = !msg.isBtw && msg.role === 'assistant' && Array.isArray(msg.swipes) && msg.swipes.length > 1;

  if (!shouldShow) {
    existing?.remove();
    return;
  }

  const total = msg.swipes.length;
  const current = Math.max(0, Math.min(Number.isInteger(msg.swipe_index) ? msg.swipe_index : total - 1, total - 1));
  const atStart = current <= 0;
  const atEnd = current >= total - 1;

  let controls = existing;
  if (!controls) {
    controls = document.createElement('div');
    controls.className = 'msg-swipe-controls';
    controls.innerHTML = `
      <button class="btn-msg-swipe btn-msg-swipe-prev" type="button" aria-label="Previous version" data-custom-tooltip="Previous version" data-tooltip-delay="1200">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
      </button>
      <span class="msg-swipe-counter"></span>
      <button class="btn-msg-swipe btn-msg-swipe-next" type="button" aria-label="Next version" data-custom-tooltip="Next version" data-tooltip-delay="1200">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
    `;
    controls.querySelector('.btn-msg-swipe-prev')?.addEventListener('click', (e) => {
      e.stopPropagation();
      switchMessageSwipe(msg, msgEl, -1);
    });
    controls.querySelector('.btn-msg-swipe-next')?.addEventListener('click', (e) => {
      e.stopPropagation();
      switchMessageSwipe(msg, msgEl, 1);
    });
    metaEl.appendChild(controls);
  }

  controls.classList.toggle('is-streaming', isStreaming);
  const counterEl = controls.querySelector('.msg-swipe-counter');
  if (counterEl) counterEl.textContent = `${current + 1} / ${total}`;

  const prevBtn = controls.querySelector('.btn-msg-swipe-prev');
  const nextBtn = controls.querySelector('.btn-msg-swipe-next');
  if (prevBtn) prevBtn.disabled = isStreaming || atStart;
  if (nextBtn) nextBtn.disabled = isStreaming || atEnd;
}

async function switchMessageSwipe(msg, msgEl, direction) {
  if (!msg || !msgEl || appState.isGenerating) return;
  if (!Array.isArray(msg.swipes) || msg.swipes.length <= 1) return;

  const currentIdx = Number.isInteger(msg.swipe_index) ? msg.swipe_index : msg.swipes.length - 1;
  const nextIdx = currentIdx + direction;
  if (nextIdx < 0 || nextIdx >= msg.swipes.length) return;

  document.getElementById('global-custom-tooltip')?.classList.add('hidden');
  closeChatActionsCloud(msgEl);

  // Persist any latest state of the outgoing swipe before switching
  chatStore.syncActiveSwipe(msg);

  msg.swipe_index = nextIdx;
  applySwipeSnapshotToMsg(msg, msg.swipes[nextIdx]);
  if (appState.currentChat) {
    appState.currentChat.updated_at = new Date().toISOString();
  }

  const contentEl = msgEl.querySelector('.message-text');
  const bubbleEl = msgEl.querySelector('.message-content');
  if (contentEl) {
    const newHtml = buildMessageDisplayHtml(msg, false);
    const swapClass = direction < 0 ? 'swipe-swap-prev' : 'swipe-swap-next';
    const updateDom = () => {
      contentEl.innerHTML = newHtml;
      contentEl.classList.remove('swipe-swap-prev', 'swipe-swap-next');
      void contentEl.offsetWidth;
      contentEl.classList.add(swapClass);
      clearTimeout(contentEl._swipeSwapTimer);
      contentEl._swipeSwapTimer = setTimeout(() => {
        contentEl.classList.remove('swipe-swap-prev', 'swipe-swap-next');
      }, 260);
    };

    if (bubbleEl) {
      bubbleEl.classList.remove('thinking-only');
      smoothResize(bubbleEl, updateDom);
    } else {
      updateDom();
    }
  }

  // Sync Knowledge RAG tool badges for this swipe
  renderChatKnowledgeToolsBar(msgEl, msg.knowledge_tools || []);

  // Update timestamp display for this swipe
  const timeEl = msgEl.querySelector('.message-time');
  if (timeEl && msg.timestamp) {
    timeEl.dataset.timestamp = msg.timestamp;
    timeEl.setAttribute('data-custom-tooltip', formatExactTime(msg.timestamp));
    timeEl.textContent = formatTime(msg.timestamp);
  }

  // Sync Translate & Continue button states inside Bento
  const translateBtn = msgEl.querySelector('.btn-translate-msg');
  if (translateBtn) {
    const showingTrans = !!(msg.translated_content && !msg.show_original);
    translateBtn.classList.toggle('is-active', showingTrans);
    translateBtn.setAttribute('data-custom-tooltip', showingTrans ? 'Show original text' : 'Translate message');
    const lbl = translateBtn.querySelector('.bento-label');
    if (lbl) lbl.textContent = showingTrans ? 'Original' : 'Translate';
  }
  const continueBtn = msgEl.querySelector('.btn-continue-msg');
  if (continueBtn) {
    continueBtn.classList.toggle('highlight', msg.finish_reason === 'length');
  }

  // Refresh length-limit notice and continuation options for the selected swipe
  msgEl.querySelectorAll('.length-limit-notice').forEach(n => n.remove());
  msgEl.querySelectorAll('.continuation-options').forEach(o => o.remove());
  const promptMsgs = (appState.currentChat?.messages || []).filter(m => !m.isBtw);
  const isLastMsg = promptMsgs[promptMsgs.length - 1]?.id === msg.id;
  if (isLastMsg && msg.finish_reason === 'length') {
    showLengthLimitNotice(msg, msgEl);
  } else if (isLastMsg && msg.options && msg.options.length > 0) {
    renderContinuationOptions(msgEl, msg.options);
  }

  renderMessageSwipeControls(msgEl, msg);
  await chatStore.saveCurrentSession();
  updateContextIndicator();
}

function appendMessage(msg, isStreaming = false, character = null, { skipEnterAnim = false, skipAutoScroll = false } = {}) {
  const settings = settingsStore.get();
  // Remove empty state if present
  const empty = messagesContainer.querySelector('.empty-state');
  if (empty) empty.remove();

  const isBtw = !!msg.isBtw;
  const el = document.createElement('div');
  el.className = `message ${msg.role}${skipEnterAnim ? '' : ' message-enter'}${isBtw ? ' btw-message' : ''}`;
  el.dataset.messageId = msg.id;
  if (isBtw && !msg.btw_turn_id) {
    el.dataset.btwManual = '1';
  }
  if (!skipEnterAnim) {
    const clearEnterClass = () => el.classList.remove('message-enter');
    el.addEventListener('animationend', clearEnterClass, { once: true });
    setTimeout(clearEnterClass, 420);
  }

  const isUser = msg.role === 'user';
  // Use passed character or fallback to global (not ideal but safe for non-leaking cases)
  const char = character || appState.currentCharacter;

  let avatarHtml;
  if (isUser) {
    avatarHtml = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
      <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
    </svg>`;
  } else if (char?.avatar) {
    avatarHtml = `<img src="${char.avatar}" alt="${escapeHtml(char.name)}">`;
  } else {
    avatarHtml = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
      <circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/>
    </svg>`;
  }

  let contentHtml = '';
  let msgThinking = msg.thinking;
  let msgContent = (msg.translated_content && !msg.show_original) ? msg.translated_content : msg.content;

  // Auto-recovery: if the message has no thinking block saved, but the content contains tags, parse them!
  if (!msgThinking && msgContent && hasInlineThinkingTag(msgContent, settings.reasoning_tag_open, settings.reasoning_tag_close)) {
    const parsed = parseThinking(msgContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
    if (parsed.thinking) {
      msgThinking = parsed.thinking;
      msgContent = parsed.content;
    }
  }

  if (msgThinking) {
    msgContent = stripLeadingThinkingTags(msgContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
    contentHtml += createThinkingBlockHTML(msgThinking, false, false, msg.thinking_time || 0, settings.reasoning_effort, settings.max_tokens);
  }

  const cleanedContent = stripJsonBlocks(msgContent, isStreaming);
  let formatted = renderMarkdown(cleanedContent);
  formatted = processCharacterMentions(formatted);
  contentHtml += formatted;

  // Swipe Greetings UI for the first message
  const firstNonBtw = appState.currentChat?.messages?.find(m => !m.isBtw);
  const isFirstMessage = !isBtw && firstNonBtw?.id === msg.id;
  const greetings = char?.alternate_greetings || [];
  const hasAltGreetings = greetings.length > 0;
  const currentIdx = appState.currentChat?.selected_greeting_index || 0;
  const totalGreetings = greetings.length + 1;

  const swipeHtml = (isFirstMessage && hasAltGreetings) ? `
    <div class="swipe-greetings">
      <button class="btn-swipe btn-swipe-left" title="Previous Greeting">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
      </button>
      <span class="swipe-index">${currentIdx + 1} / ${totalGreetings}</span>
      <button class="btn-swipe btn-swipe-right" title="Next Greeting">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
    </div>
  ` : '';

  const diceRollHtml = (isUser && msg.dice_roll && msg.dice_roll.value != null)
    ? `<div class="dice-roll-banner" title="Rolled 1–${clampDiceMaxSides(msg.dice_roll.maxSides)}">Dice rolled: ${Number.parseInt(msg.dice_roll.value, 10)}</div>`
    : '';

  const knowledgeToolsHtml = (!isUser && Array.isArray(msg.knowledge_tools) && msg.knowledge_tools.length > 0)
    ? `<div class="chat-knowledge-tools">${buildKnowledgeToolsBarHtml(msg.knowledge_tools)}</div>`
    : '';

  el.innerHTML = `
    <div class="message-avatar">${avatarHtml}</div>
    <div class="message-body">
      <div class="message-content">
        ${diceRollHtml}
        ${knowledgeToolsHtml}
        <div class="message-text">${contentHtml || (isStreaming ? '<span class="streaming-cursor"></span>' : '')}</div>
      </div>
      ${swipeHtml}
      <div class="message-meta">
        <span class="message-time" data-timestamp="${msg.timestamp || ''}" data-custom-tooltip="${formatExactTime(msg.timestamp)}">${formatTime(msg.timestamp)}</span>
        <div class="chat-actions-anchor"></div>
      </div>
    </div>
  `;

  populateChatActionsCloud(el, msg, character);
  renderMessageSwipeControls(el, msg, { isStreaming });

  // Swipe listeners
  if (isFirstMessage && hasAltGreetings) {
    el.querySelector('.btn-swipe-left')?.addEventListener('click', () => swipeGreeting(msg.id, -1));
    el.querySelector('.btn-swipe-right')?.addEventListener('click', () => swipeGreeting(msg.id, 1));
  }

  messagesContainer.appendChild(el);

  // Render branch markers (from original chat / to branched chats)
  const branchMarkers = [];
  if (msg.branched_from) {
    const marker = createChatBranchMarkerEl('from', msg.branched_from.sessionId);
    if (marker) {
      messagesContainer.appendChild(marker);
      branchMarkers.push(marker);
    }
  }
  if (Array.isArray(msg.branches) && msg.branches.length > 0) {
    for (const b of msg.branches) {
      const marker = createChatBranchMarkerEl('to', b.sessionId);
      if (marker) {
        messagesContainer.appendChild(marker);
        branchMarkers.push(marker);
      }
    }
  }
  if (branchMarkers.length > 0) {
    el._branchMarkers = branchMarkers;
  }

  updateRegenerateVisibility();
  updateContinueVisibility();
  if (!skipAutoScroll) {
    scrollToBottom(true);
  }

  // Render length limit notice if stopped by length and is latest
  if (!isBtw && !isUser && msg.finish_reason === 'length') {
    const promptMsgs = (appState.currentChat?.messages || []).filter(m => !m.isBtw);
    const isLastMsg = promptMsgs[promptMsgs.length - 1]?.id === msg.id;
    if (isLastMsg) {
      showLengthLimitNotice(msg, el);
    }
  }

  // Render continuation options if they exist
  if (!isBtw && msg.options && msg.options.length > 0 && msg.finish_reason !== 'length') {
    renderContinuationOptions(el, msg.options);
  }

  return el;
}

async function swipeGreeting(messageId, direction) {
  if (!appState.currentChat || appState.isGenerating) return;
  const char = appState.currentCharacter;
  if (!char) return;

  const greetings = [char.first_message, ...(char.alternate_greetings || [])];
  if (greetings.length <= 1) return;

  let currentIdx = appState.currentChat.selected_greeting_index || 0;
  currentIdx = (currentIdx + direction + greetings.length) % greetings.length;
  appState.currentChat.selected_greeting_index = currentIdx;

  const newContent = greetings[currentIdx];
  const userName = resolveChatUserName(appState.currentChat);
  let processedContent = replaceCharUserMacros(newContent, char.name, userName);

  // Update store
  chatStore.updateMessage(messageId, { content: processedContent, translated_content: null });
  await chatStore.saveCurrentSession();

  // Re-render chat
  loadChat(appState.currentChat);
}

let userHasScrolledUp = false;
let isProgrammaticScrolling = false;
let chatScrollRafId = null;
let lastChatScrollTop = 0;

function cancelPendingChatScroll() {
  if (chatScrollRafId) {
    cancelAnimationFrame(chatScrollRafId);
    chatScrollRafId = null;
  }
}

function setupScrollListener() {
  if (!messagesContainer || messagesContainer._scrollListenerAttached) return;
  messagesContainer._scrollListenerAttached = true;

  // 1. Wheel event — zero-latency detection on upward scroll
  messagesContainer.addEventListener('wheel', (e) => {
    if (e.deltaY < 0) {
      userHasScrolledUp = true;
      cancelPendingChatScroll();
      isProgrammaticScrolling = false;
    } else if (e.deltaY > 0) {
      const dist = messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight;
      if (dist <= 12) {
        userHasScrolledUp = false;
      }
    }
  }, { passive: true });

  // 2. Touch event tracking
  let touchStartY = 0;
  messagesContainer.addEventListener('touchstart', (e) => {
    if (e.touches && e.touches.length > 0) {
      touchStartY = e.touches[0].clientY;
    }
  }, { passive: true });

  messagesContainer.addEventListener('touchmove', (e) => {
    if (e.touches && e.touches.length > 0) {
      const currentY = e.touches[0].clientY;
      const deltaY = currentY - touchStartY;
      if (deltaY > 2) {
        // Dragging down = scrolling up
        userHasScrolledUp = true;
        cancelPendingChatScroll();
        isProgrammaticScrolling = false;
      } else if (deltaY < -2) {
        const dist = messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight;
        if (dist <= 12) {
          userHasScrolledUp = false;
        }
      }
    }
  }, { passive: true });

  // 3. Scroll event listener
  messagesContainer.addEventListener('scroll', () => {
    const currentScrollTop = messagesContainer.scrollTop;
    const dist = messagesContainer.scrollHeight - currentScrollTop - messagesContainer.clientHeight;

    if (isProgrammaticScrolling) {
      lastChatScrollTop = currentScrollTop;
      return;
    }

    if (currentScrollTop < lastChatScrollTop - 0.5) {
      // User moved UP -> detach immediately
      userHasScrolledUp = true;
      cancelPendingChatScroll();
    } else if (currentScrollTop > lastChatScrollTop + 0.5 && dist <= 12) {
      // User moved DOWN and reached the bottom -> re-engage
      userHasScrolledUp = false;
    }

    lastChatScrollTop = currentScrollTop;
  }, { passive: true });
}

export function smoothScrollChatToBottom(duration = 350) {
  if (!messagesContainer) return;
  setupScrollListener();
  cancelPendingChatScroll();
  userHasScrolledUp = false;

  const startScrollTop = messagesContainer.scrollTop;
  const targetScrollTop = messagesContainer.scrollHeight - messagesContainer.clientHeight;
  const distance = targetScrollTop - startScrollTop;
  if (distance <= 0) return;

  const startTime = performance.now();
  const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

  const step = (now) => {
    if (userHasScrolledUp || !messagesContainer) {
      isProgrammaticScrolling = false;
      chatScrollRafId = null;
      return;
    }
    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / duration);
    const ease = easeOutCubic(progress);

    const currentTarget = messagesContainer.scrollHeight - messagesContainer.clientHeight;
    const currentDist = currentTarget - startScrollTop;

    isProgrammaticScrolling = true;
    messagesContainer.scrollTop = startScrollTop + currentDist * ease;
    lastChatScrollTop = messagesContainer.scrollTop;

    if (progress < 1) {
      chatScrollRafId = requestAnimationFrame(step);
    } else {
      messagesContainer.scrollTop = currentTarget;
      lastChatScrollTop = currentTarget;
      isProgrammaticScrolling = false;
      chatScrollRafId = null;
    }
  };
  chatScrollRafId = requestAnimationFrame(step);
}
window.smoothScrollChatToBottom = smoothScrollChatToBottom;

function scrollToBottom(force = false) {
  if (!messagesContainer) return;
  setupScrollListener();

  if (force) {
    userHasScrolledUp = false;
    cancelPendingChatScroll();
    const maxScrollTop = messagesContainer.scrollHeight - messagesContainer.clientHeight;
    if (maxScrollTop > 0) {
      isProgrammaticScrolling = true;
      messagesContainer.scrollTop = maxScrollTop;
      lastChatScrollTop = maxScrollTop;
      queueMicrotask(() => {
        isProgrammaticScrolling = false;
      });
    }
    return;
  }

  if (userHasScrolledUp) return;

  // Smooth follow during streaming without jumping
  cancelPendingChatScroll();

  chatScrollRafId = requestAnimationFrame(() => {
    chatScrollRafId = null;
    if (!messagesContainer || userHasScrolledUp) return;

    const maxScrollTop = messagesContainer.scrollHeight - messagesContainer.clientHeight;
    if (maxScrollTop <= 0) return;

    const currentScrollTop = messagesContainer.scrollTop;
    const diff = maxScrollTop - currentScrollTop;

    if (Math.abs(diff) < 1) {
      lastChatScrollTop = maxScrollTop;
      return;
    }

    isProgrammaticScrolling = true;
    const stepRatio = diff > 200 ? 0.45 : 0.35;
    messagesContainer.scrollTop = currentScrollTop + Math.max(1, diff * stepRatio);
    lastChatScrollTop = messagesContainer.scrollTop;

    queueMicrotask(() => {
      isProgrammaticScrolling = false;
    });

    if (diff > 1.5 && !userHasScrolledUp) {
      chatScrollRafId = requestAnimationFrame(() => {
        scrollToBottom(false);
      });
    }
  });
}
window.scrollToBottom = scrollToBottom;

// ─── Edit & Regenerate Logic ────────────────────────────────────────

function updateRegenerateVisibility() {
  // Only the last non-/btw assistant message should have the regenerate button (3x2 Bento hero)
  messagesContainer.querySelectorAll('.chat-actions-cloud.has-latest-actions').forEach(c => {
    c.classList.remove('has-latest-actions');
  });
  const allMessages = messagesContainer.querySelectorAll('.message:not(.btw-message):not(.is-deleting)');
  allMessages.forEach(m => m.querySelector('.btn-regenerate')?.classList.add('hidden'));

  const lastMsg = allMessages[allMessages.length - 1];
  if (lastMsg && lastMsg.classList.contains('assistant') && !appState.isGenerating) {
    lastMsg.querySelector('.btn-regenerate')?.classList.remove('hidden');
    lastMsg.querySelector('.chat-actions-cloud')?.classList.add('has-latest-actions');
  }
}

export function updateContinueVisibility() {
  const allMessages = messagesContainer.querySelectorAll('.message:not(.btw-message):not(.is-deleting)');
  allMessages.forEach(m => m.querySelector('.btn-continue-msg')?.classList.add('hidden'));

  const lastMsg = allMessages[allMessages.length - 1];
  if (lastMsg && lastMsg.classList.contains('assistant') && !appState.isGenerating) {
    lastMsg.querySelector('.btn-continue-msg')?.classList.remove('hidden');
    lastMsg.querySelector('.chat-actions-cloud')?.classList.add('has-latest-actions');
  }
}

export function showLengthLimitNotice(msg, msgElement) {
  if (!msgElement || !msgElement.isConnected) return;
  msgElement.querySelector('.btn-continue-msg')?.classList.add('highlight');
  if (msgElement.querySelector('.length-limit-notice')) return;

  const notice = document.createElement('div');
  notice.className = 'length-limit-notice';
  notice.dataset.forMsgId = msg.id;
  notice.innerHTML = `
    <div class="length-limit-icon">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10"/>
        <line x1="12" y1="8" x2="12" y2="12"/>
        <line x1="12" y1="16" x2="12.01" y2="16"/>
      </svg>
    </div>
    <span class="length-limit-text">Generation was stopped by length limit. Continue?</span>
    <button class="btn-continue-generation" type="button">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 14px; height: 14px; margin-right: 4px;">
        <polygon points="5 3 19 12 5 21 5 3"/>
      </svg>
      Continue
    </button>
  `;

  notice.querySelector('.btn-continue-generation')?.addEventListener('click', (e) => {
    e.stopPropagation();
    notice.remove();
    continueAssistantMessage(msg, msgElement);
  });

  const bodyEl = msgElement.querySelector('.message-body');
  if (bodyEl) {
    const metaEl = bodyEl.querySelector('.message-meta');
    if (metaEl) {
      bodyEl.insertBefore(notice, metaEl);
    } else {
      bodyEl.appendChild(notice);
    }
  }
}

export async function continueAssistantMessage(msg, msgElement) {
  if (appState.isGenerating) {
    if (!appState.abortController) {
      console.warn('[Chat] Recovered from stale isGenerating state');
      appState.isGenerating = false;
    } else {
      return;
    }
  }

  const character = appState.currentCharacter;
  const session = appState.currentChat;
  if (!character || !session || !msg) return;

  // Remove existing notices or options from this message element
  msgElement.querySelectorAll('.length-limit-notice').forEach(n => n.remove());
  msgElement.querySelectorAll('.continuation-options').forEach(o => o.remove());
  msgElement.querySelector('.btn-continue-msg')?.classList.remove('highlight');

  // Abort any pending background tasks
  if (appState.suggestionsAbortController) {
    appState.suggestionsAbortController.abort();
    appState.suggestionsAbortController = null;
  }
  if (activeContextCalculationController) {
    activeContextCalculationController.abort();
    activeContextCalculationController = null;
  }

  const settings = settingsStore.get();
  appState.isGenerating = true;
  appState.abortController = new AbortController();

  characterStore.updateLastChat(character.id);
  window.dispatchEvent(new CustomEvent('character-list-updated'));
  setChatActionState('stop');

  // Build messages array for API with continuation flag
  const apiMessages = await buildApiMessages(character, session, {
    isContinuation: true,
    targetAssistantMsg: msg
  });

  const contentEl = msgElement.querySelector('.message-text');
  const bubbleEl = msgElement.querySelector('.message-content');
  if (bubbleEl) {
    bubbleEl.classList.remove('thinking-only');
  }

  const initialContent = (msg.original_text || msg.content || '').replace(/\n\n\*\*(?:Continuation error|Error):[\s\S]*$/i, '').trim();
  const initialThinking = msg.thinking || '';
  const initialThinkingTime = msg.thinking_time || 0;

  let continuedContent = initialContent;
  let isStreaming = true;
  let hasReceivedFirstChunk = false;

  const { isCustomPersona, activePersona, userName } = resolveChatPersona(session);
  const isGlm53 = settings.selected_model_type === 'glm53';

  // Elevate max_tokens for continuation and clamp to available context window
  const promptTokens = await api.countMessagesTokens(apiMessages);
  const maxContext = Math.max(await api.getMaxContextLength(), settings.context_size || settings.prompt_token_limit || 20480);
  const availableTokens = Math.max(256, maxContext - promptTokens - 32);
  const desiredMaxTokens = Math.max(6000, Math.min(16384, (settings.max_tokens || 4000) + 4000));
  const continueMaxTokens = Math.min(desiredMaxTokens, availableTokens);

  const apiOptions = {
    userName,
    persona: (isCustomPersona && activePersona?.description) ? activePersona.description : '',
    isContinuation: true,
    max_tokens: continueMaxTokens,
    model: isGlm53 ? 'glm-5.3-flash-uncensored' : (settings.model_name || undefined),
    onPromptProgress: (data) => {
      const snippet = contentEl?.querySelector('thinking-snippets');
      if (snippet && snippet.setPromptProgress) {
        snippet.setPromptProgress(data);
      }
    }
  };

  const morphOptions = {
    childrenOnly: true,
    getNodeKey: (node) => node.dataset?.wordIndex || node.id || null,
    onBeforeElUpdated: (from, to) => {
      if (from.nodeName === 'THINKING-SNIPPETS' && to.nodeName === 'THINKING-SNIPPETS') {
        if (to.hasAttribute('thoughts')) from.setAttribute('thoughts', to.getAttribute('thoughts'));
        if (to.hasAttribute('effort')) from.setAttribute('effort', to.getAttribute('effort'));
        if (to.hasAttribute('max-tokens')) from.setAttribute('max-tokens', to.getAttribute('max-tokens'));
        if (to.hasAttribute('prompt-progress')) from.setAttribute('prompt-progress', to.getAttribute('prompt-progress'));
        return false;
      }
      if (from.style && from.style.display === 'none' && to.style.display !== 'none') {
        from.style.display = '';
      }
      if (from.nodeName === 'TABLE') {
        if (from.innerHTML !== to.innerHTML) from.innerHTML = to.innerHTML;
        return false;
      }
      return true;
    }
  };

  function scheduleUpdate() {
    if (appState.updateScheduled) return;
    appState.updateScheduled = true;
    requestAnimationFrame(() => {
      appState.updateScheduled = false;
      if (!isStreaming) return;

      try {
        const isInlineThought = hasInlineThinkingTag(continuedContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
        const useGLM = settings.glm47_support && !isInlineThought;

        let displayContent = continuedContent;
        let thinkingToDisplay = initialThinking;

        if (!thinkingToDisplay && isInlineThought) {
          const parsed = useGLM ? parseGLMThinking(continuedContent) : parseStreamThinking(continuedContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
          thinkingToDisplay = parsed.thinking;
          displayContent = parsed.content;
        }

        const isNewAnimation = settings.new_streaming_animation;
        const streamingSpeed = settings.streaming_speed || 45;

        const renderChatContent = (dc, thinking, revealProgress) => {
          let html = '';
          if (thinking) {
            html += createThinkingBlockHTML(thinking, false, useGLM, initialThinkingTime, settings.reasoning_effort, settings.max_tokens);
          }
          const cleaned = stripJsonBlocks(dc, true);
          let formatted = renderMarkdown(cleaned);
          formatted = processCharacterMentions(formatted);

          if (isNewAnimation) {
            html += wrapWordsInSpans(formatted, true, revealProgress, streamingSpeed);
            contentEl._rawCharCount = wrapWordsInSpans.lastTotalChars || 0;
          } else {
            html += wrapWordsInSpans(formatted);
          }

          const temp = document.createElement('div');
          temp.className = contentEl.className;
          temp.innerHTML = html;

          smoothResize(bubbleEl, () => {
            if (bubbleEl) bubbleEl.classList.remove('thinking-only');
            morphdom(contentEl, temp, morphOptions);

            getOrCreateChatCursor();
            repositionChatCursor(contentEl);
          });

          scrollToBottom(false);
        };

        if (isNewAnimation) {
          contentEl._latestState = { displayContent, thinkingToDisplay };
          if (!contentEl._revealInterval) {
            contentEl._revealProgress = contentEl._revealProgress || initialContent.length;
            contentEl._lastRevealTime = performance.now();
            contentEl.classList.remove('stream-finished');

            const animateReveal = () => {
              if (!contentEl || !contentEl.isConnected) {
                contentEl._revealInterval = null;
                return;
              }
              const rawLimit = contentEl._rawCharCount || 0;
              const isCurrentlyStreaming = isStreaming;
              const now = performance.now();
              const deltaMs = now - contentEl._lastRevealTime;
              contentEl._lastRevealTime = now;

              let spd = settings.streaming_speed || 45;
              if (contentEl._isFastForwarding) {
                const remaining = Math.max(1, rawLimit - contentEl._revealProgress);
                spd = Math.max(1500, remaining / 0.22);
              }
              const charsToAdd = deltaMs * (spd / 1000);
              const oldProgress = contentEl._revealProgress;
              contentEl._revealProgress = Math.min(rawLimit, contentEl._revealProgress + charsToAdd);
              contentEl.style.setProperty('--reveal-progress', contentEl._revealProgress + 'ch');

              if (Math.floor(contentEl._revealProgress) > Math.floor(oldProgress)) {
                const state = contentEl._latestState;
                if (state) {
                  renderChatContent(state.displayContent, state.thinkingToDisplay, contentEl._revealProgress);
                }
              }

              if (isCurrentlyStreaming || contentEl._revealProgress < rawLimit) {
                contentEl._revealInterval = requestAnimationFrame(animateReveal);
              } else {
                contentEl.style.setProperty('--reveal-progress', (rawLimit + 20) + 'ch');
                contentEl.classList.add('stream-finished');
                const revealSpans = contentEl.querySelectorAll('.word-reveal');
                revealSpans.forEach(span => span.classList.add('revealed'));
                contentEl._revealInterval = null;
                if (contentEl._onRevealFinish) {
                  contentEl._onRevealFinish();
                  contentEl._onRevealFinish = null;
                }
              }
            };
            contentEl._revealInterval = requestAnimationFrame(animateReveal);
          }
          renderChatContent(displayContent, thinkingToDisplay, contentEl._revealProgress || 0);
        } else {
          renderChatContent(displayContent, thinkingToDisplay, 0);
        }
      } catch (e) {
        console.error("Continuation schedule update error:", e);
      }
    });
  }

  try {
    await api.streamChat(
      apiMessages,
      appState.abortController.signal,
      (chunk) => {
        continuedContent += chunk;
        hasReceivedFirstChunk = true;
        scheduleUpdate();
      },
      async (meta = {}) => {
        isStreaming = false;
        const finishReason = meta?.finish_reason;

        const finalizeContinuationUI = async () => {
          try {
            const isInlineThought = hasInlineThinkingTag(continuedContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
            const useGLM = settings.glm47_support && !isInlineThought;
            let parsedThinking = initialThinking;
            let parsedContent = continuedContent;

            if (!parsedThinking && isInlineThought) {
              const parsed = useGLM ? parseGLMThinking(continuedContent) : parseThinking(continuedContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
              parsedThinking = parsed.thinking;
              parsedContent = parsed.content;
            }

            removeChatCursor();
            let finalHtml = '';
            if (parsedThinking) {
              finalHtml += createThinkingBlockHTML(parsedThinking, false, useGLM, initialThinkingTime, settings.reasoning_effort, settings.max_tokens);
            }
            const cleaned = stripJsonBlocks(parsedContent, false);
            let formatted = renderMarkdown(cleaned);
            formatted = processCharacterMentions(formatted);

            const isNewAnimation = settings.new_streaming_animation;
            if (isNewAnimation) {
              finalHtml += wrapWordsInSpans(formatted, true, Infinity, settings.streaming_speed || 45);
            } else {
              finalHtml += wrapWordsInSpans(formatted);
            }

            const tempFinal = document.createElement('div');
            tempFinal.className = contentEl.className;
            tempFinal.innerHTML = finalHtml;
            morphdom(contentEl, tempFinal, morphOptions);

            let originalContent = parsedContent;
            let translatedContent = null;

            if (settings.auto_translate && originalContent) {
              translatedContent = await performStreamingTranslation(contentEl, originalContent, settings.target_language);
            }

            chatStore.updateMessage(msg.id, {
              content: originalContent,
              thinking: parsedThinking,
              finish_reason: finishReason || 'stop',
              translated_content: translatedContent,
              show_original: false
            });
            await chatStore.saveSession(session);
            updateContextIndicator();

            if (finishReason === 'length') {
              showLengthLimitNotice(msg, msgElement);
            } else if (originalContent) {
              (async () => {
                try {
                  await generateContinuationOptions(character, session, msgElement);
                } catch (e) {
                  console.warn('Failed to generate suggestions:', e);
                }
              })();
            }

            window.dispatchEvent(new CustomEvent('genai-chat-response-finished'));
            checkConnection();
          } catch (err) {
            console.error("ON DONE CONTINUATION ERROR:", err);
          } finally {
            appState.isGenerating = false;
            appState.abortController = null;
            setChatActionState('send');
            if (headerCharStatus) resetCharStatus();
            updateChatHistory();
            renderMessageSwipeControls(msgElement, assistantMsg, { isStreaming: false });
            updateRegenerateVisibility();
            updateContinueVisibility();
            updateContextIndicator();
            smoothScrollChatToBottom(350);
          }
        };

        if (settings.new_streaming_animation && contentEl._revealInterval && (contentEl._revealProgress < (contentEl._rawCharCount || 0))) {
          setChatActionState('skip');
          let finalized = false;
          const runFinalize = async () => {
            if (finalized) return;
            finalized = true;
            await finalizeContinuationUI();
          };
          contentEl._onRevealFinish = runFinalize;
          const remaining = (contentEl._rawCharCount || 0) - (contentEl._revealProgress || 0);
          const maxWaitMs = Math.max(1500, (remaining / (settings.streaming_speed || 45)) * 1000 + 1000);
          setTimeout(runFinalize, maxWaitMs);
        } else {
          await finalizeContinuationUI();
        }
      },
      (err) => {
        isStreaming = false;
        if (contentEl._revealInterval) {
          cancelAnimationFrame(contentEl._revealInterval);
          contentEl._revealInterval = null;
        }
        removeChatCursor();

        const isAborted = err?.name === 'AbortError' || err?.message?.includes('abort') || err?.message?.includes('Aborted');

        if (isAborted) {
          chatStore.updateMessage(msg.id, { content: continuedContent });
          chatStore.saveSession(session);
        } else {
          console.error('Continuation stream error:', err);
          showToast(`Continuation error: ${err.message}`, 'error');
        }

        appState.isGenerating = false;
        appState.abortController = null;
        setChatActionState('send');
        resetCharStatus();
        updateContextIndicator();
        updateRegenerateVisibility();
        updateContinueVisibility();
        window.dispatchEvent(new CustomEvent('genai-chat-response-finished', { detail: { error: err?.message } }));
      },
      apiOptions
    );
  } catch (err) {
    console.error('Continuation request error:', err);
    showToast('Failed to continue generation', 'error');
    appState.isGenerating = false;
    appState.abortController = null;
    setChatActionState('send');
    updateContextIndicator();
    updateRegenerateVisibility();
    updateContinueVisibility();
  }
}

function animateBubbleDimensions(el, startW, startH, endW, endH, { keepFinalWidth = false, durationMs = 240 } = {}) {
  if (!el) return;
  if (el._editAnimTimer) {
    clearTimeout(el._editAnimTimer);
    el._editAnimTimer = null;
  }

  const finish = () => {
    if (el._editAnimTimer) {
      clearTimeout(el._editAnimTimer);
      el._editAnimTimer = null;
    }
    el.style.transition = '';
    el.style.height = '';
    el.style.overflow = '';
    if (keepFinalWidth) {
      el.style.width = `${Math.ceil(endW)}px`;
    } else {
      el.style.width = '';
    }
  };

  if (Math.abs(startW - endW) < 1 && Math.abs(startH - endH) < 1) {
    finish();
    return;
  }

  el.style.transition = 'none';
  el.style.width = `${startW}px`;
  el.style.height = `${startH}px`;
  el.style.overflow = 'hidden';
  void el.offsetHeight;

  el.style.transition = `width ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1), height ${durationMs}ms cubic-bezier(0.16, 1, 0.3, 1), border-color 0.2s ease, box-shadow 0.2s ease`;
  el.style.width = `${Math.ceil(endW)}px`;
  el.style.height = `${Math.ceil(endH)}px`;

  const onEnd = (e) => {
    if (e.target !== el || (e.propertyName !== 'width' && e.propertyName !== 'height')) return;
    el.removeEventListener('transitionend', onEnd);
    finish();
  };
  el.addEventListener('transitionend', onEnd);
  el._editAnimTimer = setTimeout(() => {
    el.removeEventListener('transitionend', onEnd);
    finish();
  }, durationMs + 60);
}

function resizeInlineEditTextarea(textarea, scrollContainer, { animate = false } = {}) {
  if (!textarea) return;
  const prevScrollTop = scrollContainer ? scrollContainer.scrollTop : 0;
  const prevHeight = textarea.getBoundingClientRect().height;

  textarea.style.transition = 'none';
  textarea.style.height = '0px';
  const nextHeight = Math.max(24, textarea.scrollHeight);

  if (animate && prevHeight > 0 && Math.abs(nextHeight - prevHeight) > 1) {
    textarea.style.height = `${prevHeight}px`;
    void textarea.offsetHeight;
    textarea.style.transition = 'height 0.16s cubic-bezier(0.16, 1, 0.3, 1)';
    textarea.style.height = `${nextHeight}px`;
  } else {
    textarea.style.height = `${nextHeight}px`;
  }

  if (scrollContainer) {
    scrollContainer.scrollTop = prevScrollTop;
  }
}

function enterEditMode(msg, msgEl) {
  if (!msgEl || msgEl.classList.contains('is-editing')) return;
  if (appState.isGenerating && msgEl.querySelector('.streaming-cursor')) return;

  const contentWrapper = msgEl.querySelector('.message-content');
  const contentEl = msgEl.querySelector('.message-text');
  const bodyEl = msgEl.querySelector('.message-body');
  const metaEl = msgEl.querySelector('.message-meta');
  if (!contentWrapper || !contentEl || !bodyEl || !metaEl) return;

  const isShowingTranslation = Boolean(msg.translated_content && !msg.show_original);
  const originalContent = isShowingTranslation ? msg.translated_content : (msg.content || '');

  // Measure starting geometry before switching to inline textarea
  const startRect = contentWrapper.getBoundingClientRect();
  const startWidth = startRect.width;
  const startHeight = startRect.height;
  const thinkingEl = contentEl.querySelector(':scope > .thinking-inline');

  const isUser = msg.role === 'user';
  const availableWidth = isUser
    ? Math.max(240, Math.min(msgEl.clientWidth - 64, 620))
    : Math.max(240, bodyEl.clientWidth || startWidth);
  const targetWidth = Math.min(availableWidth, Math.max(Math.ceil(startWidth), Math.min(availableWidth, 280)));

  // Preserve rendered nodes (excluding the thinking block, which stays visible in place)
  const savedNodes = document.createDocumentFragment();
  Array.from(contentEl.childNodes).forEach(node => {
    if (node === thinkingEl) return;
    savedNodes.appendChild(node);
  });

  // Snap to targetWidth with transitions disabled so scrollHeight is measured at the exact final width
  contentWrapper.style.transition = 'none';
  contentWrapper.style.width = `${targetWidth}px`;
  contentWrapper.style.maxWidth = '100%';
  contentWrapper.style.height = 'auto';
  msgEl.classList.add('is-editing');

  const textarea = document.createElement('textarea');
  textarea.className = 'inline-edit-textarea';
  textarea.value = originalContent;
  textarea.rows = 1;
  textarea.setAttribute('spellcheck', 'true');
  contentEl.appendChild(textarea);

  // Place Save / Cancel controls in the existing .message-meta row so total height does not jump
  const editActions = document.createElement('div');
  editActions.className = 'message-edit-actions';
  editActions.innerHTML = `
    <span class="edit-shortcut-hint">Esc · Ctrl+Enter</span>
    <button class="btn-cancel-edit btn-secondary small" type="button">Cancel</button>
    <button class="btn-save-edit btn-primary small" type="button">Save</button>
  `;
  metaEl.appendChild(editActions);

  // Measure exact natural textarea height at targetWidth, then animate bubble smoothly from start -> end
  resizeInlineEditTextarea(textarea, messagesContainer, { animate: false });
  const endHeight = contentWrapper.getBoundingClientRect().height;
  animateBubbleDimensions(contentWrapper, startWidth, startHeight, targetWidth, endHeight, {
    keepFinalWidth: true,
    durationMs: 240,
  });

  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);

  textarea.addEventListener('input', () => {
    resizeInlineEditTextarea(textarea, messagesContainer, { animate: true });
  });

  const finishExitWithAnimation = (restoreContentFn) => {
    const exitStartRect = contentWrapper.getBoundingClientRect();
    textarea.remove();
    editActions.remove();
    msgEl.classList.remove('is-editing');

    contentWrapper.style.transition = 'none';
    contentWrapper.style.width = '';
    contentWrapper.style.maxWidth = '';
    contentWrapper.style.height = 'auto';
    restoreContentFn();

    const exitEndRect = contentWrapper.getBoundingClientRect();
    animateBubbleDimensions(
      contentWrapper,
      exitStartRect.width,
      exitStartRect.height,
      exitEndRect.width,
      exitEndRect.height,
      { keepFinalWidth: false, durationMs: 220 }
    );
  };

  const cancelEdit = () => {
    finishExitWithAnimation(() => {
      contentEl.appendChild(savedNodes);
    });
  };

  const saveEdit = async () => {
    const newContent = textarea.value.trim();
    if (!newContent || newContent === originalContent) {
      cancelEdit();
      return;
    }

    if (isShowingTranslation) {
      chatStore.updateMessage(msg.id, { translated_content: newContent });
      msg.translated_content = newContent;
    } else {
      chatStore.updateMessage(msg.id, {
        content: newContent,
        translated_content: null,
        original_text: null,
      });
      msg.content = newContent;
      msg.translated_content = null;
      msg.original_text = null;
    }
    await chatStore.saveCurrentSession();

    const settings = settingsStore.get();
    let msgContent = newContent;
    if (msg.thinking) {
      msgContent = stripLeadingThinkingTags(msgContent, settings.reasoning_tag_open, settings.reasoning_tag_close);
    }
    const cleaned = stripJsonBlocks(msgContent, false);
    let formatted = renderMarkdown(cleaned);
    formatted = processCharacterMentions(formatted);

    finishExitWithAnimation(() => {
      if (thinkingEl) {
        contentEl.innerHTML = '';
        contentEl.appendChild(thinkingEl);
        contentEl.insertAdjacentHTML('beforeend', formatted);
      } else if (msg.thinking) {
        const thinkingHtml = createThinkingBlockHTML(
          msg.thinking,
          false,
          false,
          msg.thinking_time || 0,
          settings.reasoning_effort,
          settings.max_tokens
        );
        contentEl.innerHTML = thinkingHtml + formatted;
      } else {
        contentEl.innerHTML = formatted;
      }
    });

    updateContextIndicator();
  };

  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit();
    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      saveEdit();
    }
  });

  editActions.querySelector('.btn-cancel-edit').addEventListener('click', (e) => {
    e.stopPropagation();
    cancelEdit();
  });

  editActions.querySelector('.btn-save-edit').addEventListener('click', (e) => {
    e.stopPropagation();
    saveEdit();
  });
}

async function regenerateResponse(msg, msgEl) {
  if (appState.isGenerating || !msg || !msgEl) return;

  // Initialize swipe history from the existing response if not yet created
  if (!Array.isArray(msg.swipes) || msg.swipes.length === 0) {
    msg.swipes = [extractSwipeSnapshot(msg)];
    msg.swipe_index = 0;
  } else {
    chatStore.syncActiveSwipe(msg);
  }

  const previousSwipeIndex = Number.isInteger(msg.swipe_index) ? msg.swipe_index : msg.swipes.length - 1;
  const newSwipeIndex = msg.swipes.length;

  const emptySnapshot = {
    content: '',
    thinking: null,
    thinking_time: 0,
    translated_content: null,
    show_original: false,
    original_text: null,
    finish_reason: null,
    options: null,
    timestamp: new Date().toISOString(),
  };

  msg.swipes.push(emptySnapshot);
  msg.swipe_index = newSwipeIndex;
  applySwipeSnapshotToMsg(msg, emptySnapshot);

  // Clear stale notices/options on the existing message bubble
  msgEl.querySelectorAll('.length-limit-notice').forEach(n => n.remove());
  msgEl.querySelectorAll('.continuation-options').forEach(o => o.remove());
  msgEl.querySelector('.btn-continue-msg')?.classList.remove('highlight');

  renderMessageSwipeControls(msgEl, msg, { isStreaming: true });

  triggerAssistantGeneration({
    regenerateMsg: msg,
    regenerateEl: msgEl,
    previousSwipeIndex,
  });
}

async function triggerAssistantGeneration(regenOptions = null) {
  if (appState.isGenerating) {
    if (!appState.abortController) {
      console.warn('[Chat] Recovered from stale isGenerating state');
      appState.isGenerating = false;
    } else {
      return;
    }
  }
  if (!appState.currentCharacter || !appState.currentChat) return;

  const isRegenerateSwipe = !!(regenOptions?.regenerateMsg && regenOptions?.regenerateEl);
  const previousSwipeIndex = regenOptions?.previousSwipeIndex ?? 0;

  // Abort pending suggestions generation if any
  if (appState.suggestionsAbortController) {
    appState.suggestionsAbortController.abort();
    appState.suggestionsAbortController = null;
  }

  // Abort any pending context calculations to prevent concurrent API requests
  if (activeContextCalculationController) {
    activeContextCalculationController.abort();
    activeContextCalculationController = null;
  }

  const character = appState.currentCharacter;
  const session = appState.currentChat;
  const settings = settingsStore.get();

  // Start generation
  appState.isGenerating = true;
  appState.abortController = new AbortController();

  // Update last chat timestamp
  characterStore.updateLastChat(character.id);
  window.dispatchEvent(new CustomEvent('character-list-updated'));

  setChatActionState('stop');

  // Build messages (exclude the message currently being regenerated so it is not sent to the prompt)
  collapseTrailingBtwElements(messagesContainer, {
    btwSelector: '.message.btw-message',
    toggleClass: 'btw-collapse-toggle',
    groupClass: 'btw-branch-group',
    userSelector: '.message.user',
  });
  const apiMessages = await buildApiMessages(
    character,
    session,
    isRegenerateSwipe ? { excludeMsgId: regenOptions.regenerateMsg.id } : {}
  );

  // Reuse existing message element in-place when regenerating a swipe, or add a new placeholder
  const assistantMsg = isRegenerateSwipe
    ? regenOptions.regenerateMsg
    : chatStore.addMessage('assistant', '', null, session);
  const msgElement = isRegenerateSwipe
    ? regenOptions.regenerateEl
    : appendMessage(assistantMsg, true, character);
  const contentEl = msgElement.querySelector('.message-text');
  const bubbleEl = msgElement.querySelector('.message-content');
  if (contentEl) {
    if (contentEl._revealInterval) {
      cancelAnimationFrame(contentEl._revealInterval);
      contentEl._revealInterval = null;
    }
    contentEl._revealProgress = 0;
    contentEl._rawCharCount = 0;
    contentEl._isFastForwarding = false;
    contentEl._onRevealFinish = null;
    contentEl._latestState = null;
  }
  if (bubbleEl) {
    bubbleEl.style.width = '';
    bubbleEl.style.height = '';
    bubbleEl.style.minHeight = '';
    bubbleEl.classList.add('thinking-only');
  }
  updateRegenerateVisibility();
  updateContinueVisibility();

  const assistantPrefill2 = (apiMessages.length > 0 && apiMessages[apiMessages.length - 1].role === 'assistant')
    ? buildCharacterAssistantPrefill(settings, null)
    : '';
  let activePrefillForRegen = assistantPrefill2;
  let modelResponse2 = '';
  let fullResponse = activePrefillForRegen;
  let thinkingText2 = '';  // accumulated from delta.reasoning_content
  let isStreaming2 = true;
  let hasReceivedFirstChunk2 = false;
  let thinkingActive2 = false;
  let thinkingStartTime = Date.now();
  let thinkingTime = 0;
  let thinkingActiveInline2 = false;
  const { isCustomPersona: curIsCustomPersona2, activePersona: curActivePersona2, userName: curUserName2 } = resolveChatPersona(session);
  let currentPromptProgress2 = null;
  const apiOptions = {
    userName: curUserName2,
    persona: (curIsCustomPersona2 && curActivePersona2?.description) ? curActivePersona2.description : '',
    onPromptProgress: (data) => {
      currentPromptProgress2 = data;
      const snippet = contentEl?.querySelector('thinking-snippets');
      if (snippet && snippet.setPromptProgress) {
        snippet.setPromptProgress(data);
      }
    }
  };

  // Show Processing... immediately in sleek capsule while waiting for API response
  // (keep existing thinking-snippets node if already pre-mounted so shimmer sweep never resets)
  if (contentEl && !contentEl.querySelector('thinking-snippets')) {
    contentEl.innerHTML = createThinkingBlockHTML('', true, false, 0, settings.reasoning_effort, settings.max_tokens);
  }

  const morphOptions2 = {
    childrenOnly: true,
    getNodeKey: (node) => node.dataset?.wordIndex || node.id || null,
    onBeforeElUpdated: (from, to) => {
      if (from.nodeName === 'THINKING-SNIPPETS' && to.nodeName === 'THINKING-SNIPPETS') {
        if (to.hasAttribute('thoughts')) from.setAttribute('thoughts', to.getAttribute('thoughts'));
        if (to.hasAttribute('effort')) from.setAttribute('effort', to.getAttribute('effort'));
        if (to.hasAttribute('max-tokens')) from.setAttribute('max-tokens', to.getAttribute('max-tokens'));
        if (to.hasAttribute('prompt-progress')) from.setAttribute('prompt-progress', to.getAttribute('prompt-progress'));
        return false;
      }
      // Force clearing of display: none style when elements should no longer be hidden
      if (from.style && from.style.display === 'none' && to.style.display !== 'none') {
        from.style.display = '';
      }
      // For table elements: replace innerHTML directly to avoid morphdom flickering
      if (from.nodeName === 'TABLE') {
        if (from.innerHTML !== to.innerHTML) {
          from.innerHTML = to.innerHTML;
        }
        return false;
      }
      return true;
    }
  };

  function scheduleUpdate2() {
    if (appState.updateScheduled) return;
    appState.updateScheduled = true;
    requestAnimationFrame(() => {
      appState.updateScheduled = false;
      if (!isStreaming2) return;

      const isInlineThought = hasInlineThinkingTag(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
      const useGLM = settings.glm47_support && !isInlineThought;
      let displayContent, currentThinking, currentIsInThinking;
      if (thinkingText2) {
        const merged = mergePrefillWithReasoning(
          activePrefillForRegen,
          thinkingText2,
          modelResponse2,
          settings.reasoning_tag_open,
          settings.reasoning_tag_close
        );
        currentThinking = merged.thinking;
        currentIsInThinking = thinkingActive2;
        displayContent = merged.content;
      } else {
        const parsed = useGLM ? parseGLMThinking(fullResponse) : parseStreamThinking(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
        currentThinking = parsed.thinking;
        displayContent = parsed.content;
        currentIsInThinking = parsed.isInThinking;
        
        if (parsed.isInThinking && !thinkingActiveInline2) {
          thinkingActiveInline2 = true;
          thinkingStartTime = Date.now();
        }

        if (thinkingActiveInline2 && !parsed.isInThinking && parsed.thinking !== null) {
          thinkingActiveInline2 = false;
          thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
        }
      }

      if (!currentIsInThinking && displayContent.startsWith('*') && !displayContent.endsWith('*')) {
        displayContent += '*';
      }

      // Still waiting for first output — keep Working... visible
      if (!hasReceivedFirstChunk2) return;

      const isNewAnimation = settings.new_streaming_animation;
      const streamingSpeed = settings.streaming_speed || 45;

      const bubbleEl = msgElement.querySelector('.message-content');

      const renderChatContent2 = (dc, thinking, isInThinking, revealProgress) => {
        let html = '';
        const cleaned2 = stripJsonBlocks(dc, true);
        const hasText = cleaned2.trim().length > 0;
        const isThinkingOnly = !hasText && (isInThinking || !hasReceivedFirstChunk2);

        if (isThinkingOnly) {
          html += createThinkingBlockHTML(thinking || '', true, useGLM, typeof thinkingTime !== "undefined" ? thinkingTime : 0, settings.reasoning_effort, settings.max_tokens, '', currentPromptProgress2);
        } else {
          if (isInThinking || thinking) {
            html += createThinkingBlockHTML(thinking, isInThinking, useGLM, typeof thinkingTime !== "undefined" ? thinkingTime : 0, settings.reasoning_effort, settings.max_tokens, '', currentPromptProgress2);
          }
          let formatted = renderMarkdown(cleaned2);
          formatted = processCharacterMentions(formatted);

          if (isNewAnimation) {
            html += wrapWordsInSpans(formatted, true, revealProgress, streamingSpeed);
            contentEl._rawCharCount = wrapWordsInSpans.lastTotalChars || 0;
          } else {
            html += wrapWordsInSpans(formatted);
          }
        }

        const temp = document.createElement('div');
        temp.className = contentEl.className;
        temp.innerHTML = html;
        
        smoothResize(bubbleEl, () => {
          if (isThinkingOnly) {
            if (bubbleEl) bubbleEl.classList.add('thinking-only');
          } else {
            if (bubbleEl) {
              bubbleEl.classList.remove('thinking-only');
            }
          }
          morphdom(contentEl, temp, morphOptions2);

          if (!isInThinking && hasText) {
            getOrCreateChatCursor();
            repositionChatCursor(contentEl);
          } else {
            removeChatCursor();
          }
        });

        scrollToBottom(false);
      };

      if (isNewAnimation) {
        contentEl._latestState = { displayContent, currentThinking, currentIsInThinking };

        if (!contentEl._revealInterval) {
          contentEl._revealProgress = contentEl._revealProgress || 0;
          contentEl._lastRevealTime = performance.now();
          contentEl.classList.remove('stream-finished');

          const animateReveal2 = () => {
            if (!contentEl || !contentEl.isConnected) {
              contentEl._revealInterval = null;
              return;
            }

            const rawLimit = contentEl._rawCharCount || 0;
            const isCurrentlyStreaming = isStreaming2;

            const now = performance.now();
            const deltaMs = now - contentEl._lastRevealTime;
            contentEl._lastRevealTime = now;

            let spd = settings.streaming_speed || 45;
            if (contentEl._isFastForwarding) {
              const remaining = Math.max(1, rawLimit - contentEl._revealProgress);
              spd = Math.max(1500, remaining / 0.22);
            }
            const charsToAdd = deltaMs * (spd / 1000);
            const oldProgress = contentEl._revealProgress;
            contentEl._revealProgress = Math.min(rawLimit, contentEl._revealProgress + charsToAdd);

            contentEl.style.setProperty('--reveal-progress', contentEl._revealProgress + 'ch');

            if (Math.floor(contentEl._revealProgress) > Math.floor(oldProgress)) {
              const state = contentEl._latestState;
              if (state) {
                renderChatContent2(state.displayContent, state.currentThinking, state.currentIsInThinking, contentEl._revealProgress);
              }
            }

            if (isCurrentlyStreaming || contentEl._revealProgress < rawLimit) {
              contentEl._revealInterval = requestAnimationFrame(animateReveal2);
            } else {
              contentEl.style.setProperty('--reveal-progress', (rawLimit + 20) + 'ch');
              contentEl.classList.add('stream-finished');
              const revealSpans = contentEl.querySelectorAll('.word-reveal');
              revealSpans.forEach(span => span.classList.add('revealed'));
              contentEl._revealInterval = null;

              if (contentEl._onRevealFinish) {
                contentEl._onRevealFinish();
                contentEl._onRevealFinish = null;
              }
            }
          };
          contentEl._revealInterval = requestAnimationFrame(animateReveal2);
        }

        renderChatContent2(displayContent, currentThinking, currentIsInThinking, contentEl._revealProgress || 0);
      } else {
        renderChatContent2(displayContent, currentThinking, currentIsInThinking, 0);
      }
    });
  }

  renderChatKnowledgeToolsBar(msgElement, []);

  try {
    await runChatStreamWithKnowledge({
      session,
      settings,
      apiMessages,
      baseApiOptions: apiOptions,
      msgElement,
      contentEl,
      bubbleEl,
      getVisibleText: () => {
        const isInlineThought = hasInlineThinkingTag(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
        const useGLM = settings.glm47_support && !isInlineThought;
        if (thinkingText2) {
          return mergePrefillWithReasoning(activePrefillForRegen, thinkingText2, modelResponse2, settings.reasoning_tag_open, settings.reasoning_tag_close).content || '';
        }
        return (useGLM ? parseGLMThinking(fullResponse) : parseStreamThinking(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close)).content || '';
      },
      resetRoundState: () => {
        activePrefillForRegen = '';
        modelResponse2 = '';
        fullResponse = '';
        thinkingText2 = '';
        isStreaming2 = true;
        hasReceivedFirstChunk2 = false;
        thinkingActive2 = false;
        thinkingStartTime = Date.now();
        thinkingTime = 0;
        thinkingActiveInline2 = false;
        if (contentEl) {
          contentEl._revealProgress = 0;
          contentEl._rawCharCount = 0;
          contentEl._latestState = null;
          contentEl._onRevealFinish = null;
        }
      },
      onChunk: (chunk) => {
        modelResponse2 += chunk;
        fullResponse = activePrefillForRegen + modelResponse2;
        hasReceivedFirstChunk2 = true;
        if (thinkingActive2) {
          thinkingActive2 = false;
          if (thinkingTime === 0) thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
        }
        scheduleUpdate2();
      },
      onFinalDone: async (meta = {}, knowledgeToolLog = []) => {
        const finishReason = meta?.finish_reason;
        isStreaming2 = false;
        if (thinkingActive2) {
          thinkingActive2 = false;
          if (thinkingTime === 0) thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
        }

        const persistedKnowledgeTools = (knowledgeToolLog || [])
          .filter(t => t.state === 'done')
          .map(t => ({ action: t.action, badgeHtml: t.badgeHtml }));

        const finalizeRegenerateUI = async () => {
          try {
            const isInlineThought = hasInlineThinkingTag(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
            const useGLM = settings.glm47_support && !isInlineThought;
            let parsedThinking2, parsedContent2;

            if (thinkingText2) {
              const merged = mergePrefillWithReasoning(
                activePrefillForRegen,
                thinkingText2,
                modelResponse2,
                settings.reasoning_tag_open,
                settings.reasoning_tag_close
              );
              parsedThinking2 = merged.thinking;
              parsedContent2 = merged.content;
            } else {
              const parsed = useGLM ? parseGLMThinking(fullResponse) : parseThinking(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
              parsedThinking2 = parsed.thinking;
              parsedContent2 = parsed.content;
            }

            removeChatCursor();
            let finalHtml = '';
            if (parsedThinking2) {
                if (thinkingTime === 0) thinkingTime = Math.round((Date.now() - thinkingStartTime) / 1000);
                finalHtml += createThinkingBlockHTML(parsedThinking2, false, useGLM, thinkingTime, settings.reasoning_effort, settings.max_tokens);
            }
            const cleaned = stripJsonBlocks(parsedContent2, false);
            let formatted = renderMarkdown(cleaned);
            formatted = processCharacterMentions(formatted);
            
            const isNewAnimation = settings.new_streaming_animation;
            if (isNewAnimation) {
              finalHtml += wrapWordsInSpans(formatted, true, Infinity, settings.streaming_speed || 45);
            } else {
              finalHtml += wrapWordsInSpans(formatted);
            }

            const tempFinal = document.createElement('div');
            tempFinal.className = contentEl.className;
            tempFinal.innerHTML = finalHtml;
            morphdom(contentEl, tempFinal, morphOptions2);

            if (contentEl) {
              contentEl.style.width = '';
              contentEl.style.minWidth = '';
              contentEl.style.maxWidth = '';
            }
            const bubbleEl = msgElement.querySelector('.message-content');
            if (bubbleEl) {
              bubbleEl.classList.remove('thinking-only');
              bubbleEl.style.width = '';
              bubbleEl.style.minHeight = '';
              bubbleEl.style.height = '';
              bubbleEl.style.transition = '';
            }

            let originalContent = parsedContent2;

            let translatedContent = null;
            if (settings.auto_translate && originalContent) {
              translatedContent = await performStreamingTranslation(contentEl, originalContent, settings.target_language);
            }

            if (isRegenerateSwipe) {
              const nowIso = new Date().toISOString();
              chatStore.updateMessage(assistantMsg.id, {
                content: originalContent,
                thinking: parsedThinking2 || null,
                thinking_time: thinkingTime || 0,
                translated_content: translatedContent,
                show_original: false,
                original_text: null,
                finish_reason: finishReason || 'stop',
                options: null,
                knowledge_tools: persistedKnowledgeTools.length > 0 ? persistedKnowledgeTools : undefined,
                timestamp: nowIso,
              }, session);
              const timeEl = msgElement.querySelector('.message-time');
              if (timeEl) {
                timeEl.dataset.timestamp = nowIso;
                timeEl.setAttribute('data-custom-tooltip', formatExactTime(nowIso));
                timeEl.textContent = formatTime(nowIso);
              }
            } else {
              chatStore.updateLastAssistantMessage(originalContent, parsedThinking2, session, translatedContent, thinkingTime, finishReason);
              chatStore.updateMessage(assistantMsg.id, {
                knowledge_tools: persistedKnowledgeTools.length > 0 ? persistedKnowledgeTools : undefined
              }, session);
            }
            await chatStore.saveSession(session);
            updateContextIndicator();

            if (finishReason === 'length') {
              showLengthLimitNotice(assistantMsg, msgElement);
            } else if (originalContent) {
              // Strict sequential execution IIFE to respect single-concurrency LLM limits
              (async () => {
                try {
                  // 1. Generate continuation options replies first (High Priority UI)
                  await generateContinuationOptions(character, session, msgElement);
                } catch (e) {
                  console.warn('Failed to generate suggestions:', e);
                }

                try {
                  // 2. Process Automatic Image Gen if active (High Priority UI)
                  const freshSettings = settingsStore.get();
                  if (freshSettings.comfyui_enabled && freshSettings.comfyui_auto_chat) {
                    await triggerAutomaticImageGeneration(character, session, originalContent);
                  } else if (freshSettings.comfyui_enabled && !freshSettings.comfyui_auto_chat) {
                    await triggerImageGenerationSuggestion(character, session, originalContent, msgElement);
                  }
                } catch (e) {
                  console.warn('Failed to handle image generation:', e);
                }

                const lastUserMsg = session.messages.slice().reverse().find(m => m.role === 'user' && !m.isBtw);
                if (lastUserMsg) {
                  try {
                    // 3. Extract and save memory (Low Priority Background)
                    await extractAndShowMemory(character, session, lastUserMsg.content, originalContent, msgElement);
                  } catch (e) {
                    console.warn('Failed to extract memory:', e);
                  }

                  try {
                    // 4. Archive explored beats to Novelty Ledger (Low Priority Background)
                    await recordAndShowNoveltyLedger(character, session, msgElement);
                  } catch (e) {
                    console.warn('Failed to update Novelty Ledger:', e);
                  }
                }

                try {
                  // 5. Auto-naming
                  const freshSettings = settingsStore.get();
                  if (freshSettings.auto_naming_enabled) {
                    const chatMessages = session.messages.filter(m => m.role !== 'system' && !m.isBtw);
                    const msgCount = chatMessages.length;
                    const lastCount = session.last_auto_named_count || (session.custom_title ? 3 : 0);

                    if (lastCount === 0 && msgCount >= 3 && !session.custom_title) {
                      const newName = await api.generateChatName(chatMessages, true);
                      if (newName && newName !== 'New Chat') {
                        session.last_auto_named_count = msgCount;
                        await chatStore.renameSession(session.id, newName, session.character_id);
                        updateChatHistory();
                        updateChatBranchLinkTitles();
  updateRegenerateVisibility();
  updateContinueVisibility();
                      } else {
                        session.last_auto_named_count = msgCount;
                      }
                    } else if (lastCount > 0 && (msgCount - lastCount >= 6)) {
                      if (freshSettings.continuous_auto_naming_enabled) {
                        const newName = await api.generateChatName(chatMessages, true);
                        if (newName && newName !== 'New Chat') {
                          session.last_auto_named_count = msgCount;
                          await chatStore.renameSession(session.id, newName, session.character_id);
                          updateChatHistory();
                          updateChatBranchLinkTitles();
  updateRegenerateVisibility();
  updateContinueVisibility();
                        } else {
                          session.last_auto_named_count = msgCount;
                        }
                      }
                    }
                  }
                } catch (e) {
                  console.warn('Failed to auto-name chat:', e);
                }
              })();
            }
          } catch (e) {
            console.error("Error finalizing regenerate UI:", e);
          } finally {
            appState.isGenerating = false;
            appState.abortController = null;
            setChatActionState('send');
            if (headerCharStatus) {
              resetCharStatus();
            }
            updateChatHistory();
            renderMessageSwipeControls(msgElement, assistantMsg, { isStreaming: false });
            updateRegenerateVisibility();
            updateContinueVisibility();
            updateContextIndicator();
            smoothScrollChatToBottom(350);
          }
        };

        if (settings.new_streaming_animation && contentEl._revealInterval && (contentEl._revealProgress < (contentEl._rawCharCount || 0))) {
          setChatActionState('skip');
          let finalized = false;
          const runFinalize = async () => {
            if (finalized) return;
            finalized = true;
            await finalizeRegenerateUI();
          };
          contentEl._onRevealFinish = runFinalize;
          const remaining = (contentEl._rawCharCount || 0) - (contentEl._revealProgress || 0);
          const maxWaitMs = Math.max(1500, (remaining / (settings.streaming_speed || 45)) * 1000 + 1000);
          setTimeout(runFinalize, maxWaitMs);
        } else {
          await finalizeRegenerateUI();
        }
      },
      onFinalError: (err) => {
        isStreaming2 = false;
        if (contentEl._revealInterval) {
          cancelAnimationFrame(contentEl._revealInterval);
          contentEl._revealInterval = null;
        }
        removeChatCursor();

        const isAborted = err?.name === 'AbortError' || err?.message?.includes('abort') || err?.message?.includes('Aborted');

        if (isAborted && (modelResponse2 || thinkingText2)) {
          const isInlineThought = hasInlineThinkingTag(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
          const useGLM = settings.glm47_support && !isInlineThought;
          let parsedThinkingPartial = null;
          let parsedContentPartial = fullResponse;
          if (thinkingText2) {
            const merged = mergePrefillWithReasoning(
              activePrefillForRegen,
              thinkingText2,
              modelResponse2,
              settings.reasoning_tag_open,
              settings.reasoning_tag_close
            );
            parsedThinkingPartial = merged.thinking;
            parsedContentPartial = merged.content;
          } else {
            const parsed = useGLM
              ? parseGLMThinking(fullResponse)
              : parseThinking(fullResponse, settings.reasoning_tag_open, settings.reasoning_tag_close);
            parsedThinkingPartial = parsed.thinking;
            parsedContentPartial = parsed.content;
          }
          if (bubbleEl) {
            bubbleEl.classList.remove('thinking-only');
            bubbleEl.style.width = '';
            bubbleEl.style.height = '';
            bubbleEl.style.minHeight = '';
          }
          chatStore.updateMessage(assistantMsg.id, {
            content: parsedContentPartial,
            thinking: parsedThinkingPartial || null,
            thinking_time: thinkingTime || 0,
            translated_content: null,
            show_original: false,
            finish_reason: 'stop',
            timestamp: new Date().toISOString(),
          }, session);
          if (contentEl) {
            contentEl.innerHTML = buildMessageDisplayHtml(assistantMsg, false);
          }
          chatStore.saveSession(session);
          appState.isGenerating = false;
          appState.abortController = null;
          setChatActionState('send');
          resetCharStatus();
          renderMessageSwipeControls(msgElement, assistantMsg, { isStreaming: false });
          updateRegenerateVisibility();
          updateContinueVisibility();
          updateContextIndicator();
          return;
        }

        const restorePreviousSwipeOnCancel = () => {
          if (!isRegenerateSwipe || !Array.isArray(assistantMsg.swipes)) return false;
          assistantMsg.swipes.pop();
          const restoreIdx = Math.max(0, Math.min(previousSwipeIndex, assistantMsg.swipes.length - 1));
          const restoredSnap = assistantMsg.swipes[restoreIdx];
          if (restoredSnap) {
            assistantMsg.swipe_index = restoreIdx;
            applySwipeSnapshotToMsg(assistantMsg, restoredSnap);
          }
          if (assistantMsg.swipes.length <= 1) {
            delete assistantMsg.swipes;
            delete assistantMsg.swipe_index;
          }
          if (bubbleEl) {
            bubbleEl.classList.remove('thinking-only');
            bubbleEl.style.width = '';
            bubbleEl.style.height = '';
            bubbleEl.style.minHeight = '';
          }
          if (contentEl) {
            contentEl.innerHTML = buildMessageDisplayHtml(assistantMsg, false);
          }
          renderMessageSwipeControls(msgElement, assistantMsg, { isStreaming: false });
          chatStore.saveSession(session);
          return true;
        };

        if (isAborted) {
          if (!restorePreviousSwipeOnCancel() && assistantMsg && session.messages.includes(assistantMsg)) {
            session.messages = session.messages.filter(m => m.id !== assistantMsg.id);
            chatStore.saveSession(session);
            msgElement.remove();
          }
        } else {
          console.error('Regeneration error:', err);
          if (restorePreviousSwipeOnCancel()) {
            showToast(`Regeneration error: ${err.message}`, 'error');
          } else {
            contentEl.innerHTML = `<p style="color: var(--error)">Error: ${escapeHtml(err.message)}</p>`;
          }
        }

        appState.isGenerating = false;
        appState.abortController = null;
        setChatActionState('send');
        resetCharStatus();
        updateRegenerateVisibility();
        updateContinueVisibility();
      },
      // onThinkingChunk (delta.reasoning_content from KoboldCpp thinking models)
      onThinkingChunk: (thinkChunk) => {
        thinkingText2 += thinkChunk;
        thinkingActive2 = true;
        hasReceivedFirstChunk2 = true;
        scheduleUpdate2();
      }
    });
  } catch (err) {
    console.error('Regeneration try/catch error:', err);
    if (isRegenerateSwipe && Array.isArray(assistantMsg.swipes)) {
      assistantMsg.swipes.pop();
      const restoreIdx = Math.max(0, Math.min(previousSwipeIndex, assistantMsg.swipes.length - 1));
      if (assistantMsg.swipes[restoreIdx]) {
        assistantMsg.swipe_index = restoreIdx;
        applySwipeSnapshotToMsg(assistantMsg, assistantMsg.swipes[restoreIdx]);
      }
      if (assistantMsg.swipes.length <= 1) {
        delete assistantMsg.swipes;
        delete assistantMsg.swipe_index;
      }
      if (bubbleEl) {
        bubbleEl.classList.remove('thinking-only');
        bubbleEl.style.width = '';
        bubbleEl.style.height = '';
        bubbleEl.style.minHeight = '';
      }
      if (contentEl) {
        contentEl.innerHTML = buildMessageDisplayHtml(assistantMsg, false);
      }
      renderMessageSwipeControls(msgElement, assistantMsg, { isStreaming: false });
      chatStore.saveSession(session);
    }
    appState.isGenerating = false;
    appState.abortController = null;
    setChatActionState('send');
    resetCharStatus();
    updateRegenerateVisibility();
    updateContinueVisibility();
  }
}

// ─── Character Chat Branching & Context Menu (Rename / AI Rename) ────

function getCharacterSessionTitle(session) {
  if (!session) return 'New Chat';
  if (session.custom_title) return session.custom_title;
  if (session.title) return session.title;
  const firstUserMsg = (session.messages || []).find(m => m.role === 'user' && !m.isBtw);
  return firstUserMsg
    ? firstUserMsg.content.substring(0, 40) + (firstUserMsg.content.length > 40 ? '...' : '')
    : 'New Chat';
}

function createChatBranchMarkerEl(type, targetSessionId) {
  const charId = appState.currentCharacter?.id;
  const sessions = charId ? chatStore.getSessions(charId) : [];
  const targetSession = sessions.find(s => String(s.id) === String(targetSessionId));
  if (!targetSession && type === 'to') {
    return null; // Target branch chat was deleted
  }
  const targetTitle = targetSession
    ? getCharacterSessionTitle(targetSession)
    : (type === 'from' ? 'Original Chat' : 'Branched Chat');

  const marker = document.createElement('div');
  marker.className = `chat-branch-marker chat-branch-${type}`;
  marker.dataset.targetSessionId = targetSessionId;
  marker.dataset.branchType = type;

  const labelText = type === 'from' ? 'Branched from' : 'Branched to';

  marker.innerHTML = `
    <div class="chat-branch-content">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="chat-branch-icon">
        <line x1="6" y1="3" x2="6" y2="15"/>
        <circle cx="18" cy="6" r="3"/>
        <circle cx="6" cy="18" r="3"/>
        <path d="M18 9a9 9 0 0 1-9 9"/>
      </svg>
      <span class="chat-branch-label">${labelText}</span>
      <button class="chat-branch-link ${!targetSession ? 'disabled' : ''}" data-session-id="${escapeHtml(targetSessionId)}" title="${targetSession ? 'Switch to ' + escapeHtml(targetTitle) : 'Chat not found'}" type="button">
        <span class="chat-branch-link-title">${escapeHtml(targetTitle)}</span>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="chat-branch-link-arrow"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
    </div>
  `;

  if (targetSession) {
    const linkBtn = marker.querySelector('.chat-branch-link');
    linkBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const freshSessions = appState.currentCharacter ? chatStore.getSessions(appState.currentCharacter.id) : [];
      const freshTarget = freshSessions.find(s => String(s.id) === String(targetSessionId));
      if (freshTarget) {
        loadChat(freshTarget);
      } else {
        showToast('Branched chat not found', 'warning');
      }
    });
  }

  return marker;
}

function updateChatBranchLinkTitles() {
  if (!messagesContainer || !appState.currentCharacter) return;
  const sessions = chatStore.getSessions(appState.currentCharacter.id);
  messagesContainer.querySelectorAll('.chat-branch-marker').forEach(marker => {
    const targetSessionId = marker.dataset.targetSessionId;
    const type = marker.dataset.branchType;
    if (!targetSessionId) return;
    const sess = sessions.find(s => String(s.id) === String(targetSessionId));
    const linkBtn = marker.querySelector('.chat-branch-link');
    const titleSpan = marker.querySelector('.chat-branch-link-title');
    if (sess) {
      const title = getCharacterSessionTitle(sess);
      if (titleSpan) titleSpan.textContent = title;
      if (linkBtn) {
        linkBtn.classList.remove('disabled');
        linkBtn.title = `Switch to ${title}`;
      }
    } else if (type === 'to') {
      marker.remove();
    } else if (linkBtn) {
      linkBtn.classList.add('disabled');
      linkBtn.title = 'Chat not found';
      if (titleSpan) titleSpan.textContent = 'Original Chat';
    }
  });
}

async function branchCharacterChat(msg) {
  if (appState.isGenerating) {
    showToast('Please wait for generation to finish before branching', 'warning');
    return;
  }
  const originalSession = appState.currentChat;
  const character = appState.currentCharacter;
  if (!originalSession || !character || !msg) return;

  const msgIndex = (originalSession.messages || []).findIndex(m => m.id === msg.id);
  if (msgIndex === -1) return;

  const now = new Date().toISOString();

  // Copy messages strictly up to and including the chosen message (excluding /btw side questions)
  const clonedMessages = JSON.parse(
    JSON.stringify(originalSession.messages.slice(0, msgIndex + 1).filter(m => !m.isBtw))
  );

  // Clean existing branch pointers on cloned messages so the new branch starts fresh
  clonedMessages.forEach(m => {
    delete m.branches;
    delete m.branched_from;
  });

  const newSessionId = generateId();

  // Mark the last cloned message as branched from the original session
  if (clonedMessages.length > 0) {
    clonedMessages[clonedMessages.length - 1].branched_from = {
      sessionId: originalSession.id,
      timestamp: now
    };
  }

  // Record the new branch on the original message
  const originalMsg = originalSession.messages[msgIndex];
  if (!originalMsg.branches) originalMsg.branches = [];
  originalMsg.branches.push({
    sessionId: newSessionId,
    timestamp: now
  });

  const originalTitle = getCharacterSessionTitle(originalSession);
  const cleanBaseTitle = originalTitle.replace(/^Branched •\s*/, '');
  const newTitle = `Branched • ${cleanBaseTitle}`;

  const clonedMsgIds = new Set(clonedMessages.map(m => m.id));
  const clonedAiComments = Array.isArray(originalSession.ai_comments)
    ? JSON.parse(JSON.stringify(originalSession.ai_comments.filter(c => clonedMsgIds.has(c.target_message_id))))
    : [];
  const rawChunks = originalSession.summaryChunks || originalSession.summary_chunks || [];
  const clonedChunks = JSON.parse(JSON.stringify(rawChunks.filter(ch => ch && clonedMsgIds.has(ch.endMsgId))));

  const newSession = {
    id: newSessionId,
    character_id: originalSession.character_id,
    persona_id: originalSession.persona_id || 'default',
    ...(originalSession.user_name ? { user_name: originalSession.user_name } : {}),
    ...(originalSession.selected_greeting_index != null ? { selected_greeting_index: originalSession.selected_greeting_index } : {}),
    ...(originalSession.active_lorebooks ? { active_lorebooks: JSON.parse(JSON.stringify(originalSession.active_lorebooks)) } : {}),
    ...(originalSession.active_knowledge_skills ? { active_knowledge_skills: [...originalSession.active_knowledge_skills] } : {}),
    messages: clonedMessages,
    ai_comments: clonedAiComments,
    ledger_last_msg_id: clonedMessages.length > 0 ? clonedMessages[clonedMessages.length - 1].id : null,
    summaryChunks: clonedChunks,
    summary_chunks: JSON.parse(JSON.stringify(clonedChunks)),
    custom_title: newTitle,
    title: newTitle,
    is_branched: true,
    branched_from: {
      sessionId: originalSession.id,
      timestamp: now
    },
    created_at: now,
    updated_at: now,
  };

  chatStore.addSession(newSession);
  await chatStore.saveSession(originalSession);
  await chatStore.saveSession(newSession);

  loadChat(newSession);
  showToast(`Branched to "${newTitle}"`, 'success');
}

async function renameCharacterChat(chatId) {
  const charId = appState.currentCharacter?.id;
  if (!charId || !chatId) return;
  const sessions = chatStore.getSessions(charId);
  const session = sessions.find(s => String(s.id) === String(chatId));
  if (!session) return;

  const currentTitle = getCharacterSessionTitle(session);
  const newName = await showPrompt('Rename Chat', 'Enter a new name for this chat:', currentTitle);
  if (newName !== null && newName.trim().length > 0) {
    const trimmed = newName.trim();
    await chatStore.renameSession(session.id, trimmed, charId);
    if (appState.currentChat && String(appState.currentChat.id) === String(session.id)) {
      appState.currentChat.custom_title = trimmed;
      appState.currentChat.title = trimmed;
    }
    updateChatHistory();
    updateChatBranchLinkTitles();
    showToast(`Renamed to "${trimmed}"`, 'success');
  }
}

const renamingCharacterChatIds = new Set();

async function aiRenameCharacterChat(chatId) {
  const charId = appState.currentCharacter?.id;
  if (!charId || !chatId) return;
  const sessions = chatStore.getSessions(charId);
  const session = sessions.find(s => String(s.id) === String(chatId));
  const key = String(chatId);
  if (!session || renamingCharacterChatIds.has(key)) return;

  const chatMessages = (session.messages || []).filter(m => m.role !== 'system' && !m.isBtw);
  if (chatMessages.length === 0) {
    showToast('No messages to generate a name from', 'info');
    return;
  }

  renamingCharacterChatIds.add(key);
  updateChatHistory();

  try {
    const newName = await api.generateChatName(chatMessages, true);
    if (newName && newName !== 'New Chat') {
      session.last_auto_named_count = chatMessages.length;
      await chatStore.renameSession(session.id, newName, charId);
      if (appState.currentChat && String(appState.currentChat.id) === String(session.id)) {
        appState.currentChat.custom_title = newName;
        appState.currentChat.title = newName;
      }
      showToast(`Renamed to "${newName}"`, 'success');
    } else {
      showToast('Failed to generate chat name', 'warning');
    }
  } catch (e) {
    console.error('[Chat] AI rename failed:', e);
    showToast('AI rename failed', 'error');
  } finally {
    renamingCharacterChatIds.delete(key);
    updateChatHistory();
    updateChatBranchLinkTitles();
  }
}

let charChatFallbackMenuEl = null;

function hideCharacterChatFallbackContextMenu() {
  if (charChatFallbackMenuEl) {
    charChatFallbackMenuEl.classList.add('hidden');
    charChatFallbackMenuEl.dataset.chatId = '';
  }
}

function showCharacterChatFallbackContextMenu(e, chatId) {
  if (!charChatFallbackMenuEl) {
    charChatFallbackMenuEl = document.createElement('div');
    charChatFallbackMenuEl.className = 'chat-history-context-menu hidden';
    charChatFallbackMenuEl.innerHTML = `
      <button type="button" class="chat-history-context-menu-item" data-action="rename">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
        </svg>
        <span>Rename</span>
      </button>
      <button type="button" class="chat-history-context-menu-item" data-action="ai-rename">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z"/>
        </svg>
        <span>AI rename</span>
      </button>
    `;
    document.body.appendChild(charChatFallbackMenuEl);

    charChatFallbackMenuEl.addEventListener('click', (evt) => {
      const btn = evt.target.closest('.chat-history-context-menu-item');
      if (!btn) return;
      evt.stopPropagation();
      const targetId = charChatFallbackMenuEl.dataset.chatId;
      const action = btn.dataset.action;
      hideCharacterChatFallbackContextMenu();
      if (!targetId) return;
      if (action === 'rename') renameCharacterChat(targetId);
      else if (action === 'ai-rename') aiRenameCharacterChat(targetId);
    });

    document.addEventListener('click', (evt) => {
      if (charChatFallbackMenuEl && !charChatFallbackMenuEl.contains(evt.target)) {
        hideCharacterChatFallbackContextMenu();
      }
    });
    document.addEventListener('contextmenu', (evt) => {
      if (charChatFallbackMenuEl && !evt.target.closest('.chat-history-item')) {
        hideCharacterChatFallbackContextMenu();
      }
    });
    document.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape') hideCharacterChatFallbackContextMenu();
    });
  }

  charChatFallbackMenuEl.dataset.chatId = chatId;
  charChatFallbackMenuEl.classList.remove('hidden');

  const menuRect = charChatFallbackMenuEl.getBoundingClientRect();
  let x = e.clientX;
  let y = e.clientY;
  if (x + menuRect.width > window.innerWidth - 8) {
    x = Math.max(8, window.innerWidth - menuRect.width - 8);
  }
  if (y + menuRect.height > window.innerHeight - 8) {
    y = Math.max(8, window.innerHeight - menuRect.height - 8);
  }
  charChatFallbackMenuEl.style.left = `${x}px`;
  charChatFallbackMenuEl.style.top = `${y}px`;
}

export function updateChatHistory() {
  if (!appState.currentCharacter) return;

  const list = document.getElementById('chat-history-list');
  if (!list) return;

  const sessions = chatStore.getSessions(appState.currentCharacter.id);
  const currentChat = appState.currentChat;

  // Напрямую обновляем DOM
  list.innerHTML = sessions.map(session => {
    const title = getCharacterSessionTitle(session);
    const isActive = currentChat && (session.id === currentChat.id);
    const isBranched = !!(session.is_branched || session.branched_from || (title && title.startsWith('Branched • ')));
    const isRenaming = renamingCharacterChatIds.has(String(session.id));

    return `
      <div class="chat-history-item ${isActive ? 'active' : ''} ${isRenaming ? 'is-renaming' : ''}" data-chat-id="${session.id}">
        <div class="chat-history-item-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
          </svg>
        </div>
        <div class="chat-history-item-info">
          <div class="chat-history-item-title">${isRenaming ? 'Renaming...' : escapeHtml(title)}</div>
          <div class="chat-history-item-date">
            <span class="chat-history-item-time" data-timestamp="${session.updated_at || ''}" data-custom-tooltip="${formatExactTime(session.updated_at)}">${formatTime(session.updated_at)}</span>
            ${isBranched ? `<span class="chat-history-item-branched"> • Branched</span>` : ''}
          </div>
        </div>
        <button class="chat-history-item-delete" data-delete-chat="${session.id}" title="Delete chat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </div>
    `;
  }).join('');

  // Инициализация обработчиков только один раз
  if (!list._listenersAttached) {
    list._listenersAttached = true;

    list.addEventListener('contextmenu', (e) => {
      const item = e.target.closest('.chat-history-item');
      if (!item) return;
      e.preventDefault();
      e.stopPropagation();
      const chatId = item.dataset.chatId;
      if (!chatId) return;

      if (window.__TAURI_INTERNALS__) {
        window.__TAURI_INTERNALS__.invoke('show_character_chat_context_menu', { chatId }).catch(() => {
          showCharacterChatFallbackContextMenu(e, chatId);
        });
      } else {
        showCharacterChatFallbackContextMenu(e, chatId);
      }
    });

    list.addEventListener('click', async (e) => {
      // Удаление
      const deleteBtn = e.target.closest('[data-delete-chat]');
      if (deleteBtn) {
        e.stopPropagation();
        const chatId = deleteBtn.dataset.deleteChat;
        const confirmed = await showConfirm('Delete Chat', 'Are you sure you want to delete this chat history?');
        if (confirmed) {
          await chatStore.deleteSession(appState.currentCharacter.id, chatId);
          updateChatHistory();
          updateChatBranchLinkTitles();
          updateRegenerateVisibility();
          updateContinueVisibility();
          if (appState.currentChat?.id === chatId) {
            clearMessages();
            const container = document.getElementById('chat-messages');
            container.innerHTML = `
            <div class="empty-state">
              <div class="empty-state-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                </svg>
              </div>
              <h2>Start a new chat</h2>
              <p>Click the + button to begin a new conversation.</p>
            </div>
          `;
            appState.currentChat = null;
          }
        }
        return;
      }

      const item = e.target.closest('.chat-history-item');
      if (item) {
        const chatId = item.dataset.chatId;
        const currentSessions = chatStore.getSessions(appState.currentCharacter.id);
        const session = currentSessions.find(s => s.id === chatId);

        // Загружаем только если это другой чат
        if (session && session.id !== appState.currentChat?.id) {
          try {
            loadChat(session);
          } finally {
            updateChatHistory();
  updateRegenerateVisibility();
  updateContinueVisibility();
          }
        }
      }
    });
  }

  perf.end('updateChatHistory');
}

// ─── Continuation Options ───────────────────────────────────────────

async function generateContinuationOptions(character, session, msgElement) {
  try {
    const messages = await buildApiMessages(character, session);
    if (messages.length === 0) return;

    const settings = settingsStore.get();
    if (!settings.suggestions_enabled) return;

    const suggestionsLang = settings.suggestions_language || 'Russian';

    // Abort previous suggestions generation if any
    if (appState.suggestionsAbortController) {
      appState.suggestionsAbortController.abort();
    }
    const controller = new AbortController();
    appState.suggestionsAbortController = controller;
    const signal = controller.signal;

    // Add a system instruction to generate options
    messages.push({
      role: 'system',
      content: `Based on the conversation so far, generate exactly 3 logical and engaging continuation options for the user to reply with.
Return ONLY a valid JSON array of objects with 'label' (short summary, max 4 words) and 'message' (the actual full message to send).

CRITICAL INSTRUCTIONS:
1. The 'label' field must be in ${suggestionsLang}.
2. The 'message' field must be in English.

Example:
[
  { "label": "Ask about sword", "message": "Where did you find that glowing sword?" },
  { "label": "Run away", "message": "I don't trust you, I'm leaving!" },
  { "label": "Offer help", "message": "How can I assist you with your quest?" }
]
Do not include any Markdown formatting like \`\`\`json or any other text. Return strictly the raw JSON array.`
    });

    const isGlm53 = settings.selected_model_type === 'glm53';
    const isGlimmer15 = settings.selected_model_type === 'glimmer15';
    const response = await api.chatCompletion(messages, {
      max_tokens: 1024,
      temperature: 0.7,
      signal: signal,
      priority: 'background',
      reasoning_effort: (isGlm53 || isGlimmer15) ? (settings.global_tools_reasoning_effort || (isGlimmer15 ? 'xhigh' : 'max')) : 'none',
      isTool: true
    });

    // CRITICAL: Check if we were aborted while waiting for the network
    if (signal.aborted || !msgElement.isConnected) return;

    // Check if user started typing in the meantime
    if (messageInput.value.trim().length > 0) return;

    // Strip thinking blocks just in case
    const cleanResponse = response.replace(/(?:<\|?think\|?>|<reasoning>|<\|channel>thought)([\s\S]*?)(?:<\|?\/think\|?>|<\/reasoning>|<channel\|>)/gi, '');

    const jsonMatch = cleanResponse.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return;

    const options = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(options) || options.length === 0) return;

    // Check if the message still exists in the session before saving
    const msgId = msgElement.dataset.messageId;
    if (session && !session.messages.some(m => m.id === msgId)) {
      return;
    }

    // Save options to store using captured session
    chatStore.updateLastAssistantOptions(options, session);
    chatStore.saveSession(session);

    // Only render if the element is still in the DOM and belongs to this character
    if (msgElement.isConnected && appState.currentCharacter?.id === character.id) {
      renderContinuationOptions(msgElement, options, character, session);
    }

    appState.suggestionsAbortController = null;
  } catch (err) {
    if (err.name === 'AbortError' || (err.message && err.message.includes('abort'))) return;
    console.warn('Failed to generate continuation options:', err);
    appState.suggestionsAbortController = null;
  }

}

function renderContinuationOptions(msgElement, options, character, session) {
  const optionsContainer = document.createElement('div');
  optionsContainer.className = 'continuation-options';

  options.slice(0, 3).forEach((opt, index) => {
    if (!opt.label || !opt.message) return;
    const btn = document.createElement('button');
    btn.className = 'continuation-option-btn';
    btn.textContent = opt.label;
    btn.style.animationDelay = `${index * 0.15}s`;

    btn.addEventListener('click', () => {
      // Remove options when one is clicked
      optionsContainer.remove();

      // Update store using captured session
      const msgId = msgElement.dataset.messageId;
      if (session) {
        const msg = session.messages.find(m => m.id === msgId);
        if (msg) {
          delete msg.options;
          chatStore.saveSession(session);
        }
      }

      // Send the message (this will naturally use appState but we ensure input is set)
      messageInput.value = opt.message;
      sendMessage();
    });

    optionsContainer.appendChild(btn);
  });

  // Append + button after the options
  const btnPlus = document.createElement('button');
  btnPlus.className = 'continuation-option-btn plus-option-btn';
  btnPlus.title = "Explore more unique options";
  btnPlus.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width: 14px; height: 14px; display: block;">
      <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
    </svg>
  `;
  btnPlus.style.animationDelay = `${options.slice(0, 3).length * 0.15}s`;
  btnPlus.addEventListener('click', () => {
    openMoreSuggestionsModal(character || appState.currentCharacter, session || appState.currentChat, msgElement);
  });
  optionsContainer.appendChild(btnPlus);

  if (optionsContainer.children.length > 0) {
    msgElement.querySelector('.message-body').appendChild(optionsContainer);
    scrollToBottom();
  }
}

// ─── AI Comment Feature ─────────────────────────────────────────────

async function requestAiComment(msg, character) {
  const settings = settingsStore.get();

  // Detect context
  const groupViewEl = document.getElementById('group-chat-view-container');
  const isGroupViewOpen = groupViewEl && !groupViewEl.classList.contains('hidden');

  let session, store, builder;
  if (isGroupViewOpen) {
    session = groupChatStore.getCurrentSession();
    store = groupChatStore;
    const groupId = groupChatStore.getActiveGroupId();
    const group = groupChatStore.getGroupById(groupId);
    const members = (group?.character_ids || []).map(id => characterStore.getById(id)).filter(Boolean);
    builder = (char, sess) => buildGroupApiMessages(char, members, sess);
  } else {
    session = chatStore.getCurrentSession();
    store = chatStore;
    builder = buildApiMessages;
  }

  if (!session || !character || !settings.ai_comments_enabled) return;

  const modal = document.getElementById('ai-comment-modal');
  const contentEl = document.getElementById('ai-comment-content');
  const btnOk = document.getElementById('btn-ok-ai-comment');
  const btnCopy = document.getElementById('btn-copy-ai-comment');
  const btnClose = document.getElementById('btn-close-ai-comment');
  const btnAdvice = document.getElementById('btn-advice-ai-comment');

  btnAdvice.classList.add('hidden');
  btnOk.disabled = false; // Always enabled as "Hide"

  openWindow(modal);
  contentEl.innerHTML = injectCursor('');
  btnCopy.classList.add('hidden');

  // Build API messages up to this point
  const msgIndex = session.messages.findIndex(m => m.id === msg.id);
  let contextMessages = [];
  if (msgIndex !== -1) {
    const relevantMsgs = session.messages.slice(0, msgIndex + 1);
    const tempSession = { ...session, messages: relevantMsgs };
    contextMessages = await builder(character, tempSession);
  } else {
    contextMessages = await builder(character, session);
  }

  // Append the comment prompt
  let commentPrompt = settings.ai_comments_prompt || 'Comment on the last action.';

  const commentLang = settings.ai_comments_language || 'Auto';
  if (commentLang === 'Auto') {
    commentPrompt += ` Respond in the current conversation language (${settings.target_language || 'Russian'}).`;
  } else {
    commentPrompt += ` Respond strictly in ${commentLang}.`;
  }

  contextMessages.push({
    role: 'user',
    content: `[SYSTEM COMMAND] ${commentPrompt}`
  });

  const abortController = new AbortController();

  const cleanup = () => {
    abortController.abort();
    closeWindow(modal);
    btnOk.onclick = null;
    btnClose.onclick = null;
    btnCopy.onclick = null;
    btnAdvice.onclick = null;
  };

  btnOk.onclick = cleanup;
  btnClose.onclick = cleanup;

  let fullComment = '';

  try {
    await api.streamChat(
      contextMessages,
      abortController.signal,
      (chunk) => {
        fullComment += chunk;
        contentEl.innerHTML = injectCursor(renderMarkdown(fullComment));
      },
      async () => {
        contentEl.innerHTML = renderMarkdown(fullComment);
        btnCopy.classList.remove('hidden');
        btnAdvice.classList.remove('hidden');

        if (settings.ai_comments_history_enabled) {
          const snippet = msg.content ? msg.content.substring(0, 60).replace(/\n/g, ' ') + (msg.content.length > 60 ? '...' : '') : '...';
          store.addAiComment(msg.id, snippet, fullComment, session);
          store.saveSession(session);
          renderAiCommentsHistory();
        }

        btnCopy.onclick = () => {
          navigator.clipboard.writeText(fullComment);
          btnCopy.textContent = 'Copied!';
          setTimeout(() => btnCopy.textContent = 'Copy', 2000);
        };

        btnAdvice.onclick = async () => {
          btnAdvice.classList.add('hidden');

          let adviceTextPrefix = "посоветуй, что мне стоит делать дальше?"; // Default
          let adviceInstruction = "";

          const commentLang = settings.ai_comments_language || 'Auto';
          if (commentLang === 'Auto') {
            adviceTextPrefix = "What should I do next?";
            adviceInstruction = ` Respond in the current conversation language (${settings.target_language || 'Russian'}).`;
          } else if (commentLang === 'English') {
            adviceTextPrefix = "What should I do next?";
            adviceInstruction = " Respond in English.";
          } else if (commentLang === 'Russian') {
            adviceTextPrefix = "посоветуй, что мне стоит делать дальше?";
            adviceInstruction = " Respond in Russian.";
          } else if (commentLang === 'Spanish') {
            adviceTextPrefix = "¿Qué debo hacer a continuación?";
            adviceInstruction = " Respond in Spanish.";
          }

          contextMessages.push({ role: 'assistant', content: fullComment });
          contextMessages.push({ role: 'user', content: `[SYSTEM COMMAND] ${adviceTextPrefix}${adviceInstruction}` });

          const separator = '<hr style="margin: 1.5rem 0; border: none; border-top: 1px solid var(--border-subtle); opacity: 0.5;">';
          let adviceText = '';

          try {
            await api.streamChat(
              contextMessages,
              abortController.signal,
              (chunk) => {
                adviceText += chunk;
                contentEl.innerHTML = renderMarkdown(fullComment) + separator + injectCursor(renderMarkdown(adviceText));
              },
              () => {
                contentEl.innerHTML = renderMarkdown(fullComment) + separator + renderMarkdown(adviceText);
                const combinedText = fullComment + "\n\n---\n\n" + adviceText;
                btnCopy.onclick = () => {
                  navigator.clipboard.writeText(combinedText);
                  btnCopy.textContent = 'Copied!';
                  setTimeout(() => btnCopy.textContent = 'Copy', 2000);
                };
              },
              null,
              { isTool: true }
            );
          } catch (err) {
            if (err.name !== 'AbortError') {
              contentEl.innerHTML += `<p style="color: var(--error)">Error: ${escapeHtml(err.message)}</p>`;
            }
            btnOk.disabled = false;
          }
        };
      },
      (err) => {
        if (err.name !== 'AbortError') {
          contentEl.innerHTML = `<p style="color: var(--error)">Error: ${escapeHtml(err.message)}</p>`;
        }
      },
      { isTool: true }
    );
  } catch (err) {
    if (err.name !== 'AbortError') {
      contentEl.innerHTML = `<p style="color: var(--error)">Error: ${escapeHtml(err.message)}</p>`;
    }
  }
}

function injectCursor(html) {
  // Used for non-streaming contexts (e.g. genai-panel, book-view)
  const cursorHtml = '<span class="streaming-cursor"></span>';
  if (html.includes('</')) {
    return html.replace(/(<\/[a-z0-9]+>\s*)+$/i, (match) => cursorHtml + match);
  }
  return html + cursorHtml;
}



export function renderAiCommentsHistory() {
  const listEl = document.getElementById('ai-comments-list');
  if (!listEl) return;

  // Detect context
  const groupViewEl = document.getElementById('group-chat-view-container');
  const isGroupViewOpen = groupViewEl && !groupViewEl.classList.contains('hidden');

  let session;
  if (isGroupViewOpen) {
    session = groupChatStore.getCurrentSession();
  } else {
    session = chatStore.getCurrentSession();
  }

  listEl.innerHTML = '';

  if (!session || !session.ai_comments || session.ai_comments.length === 0) {
    listEl.innerHTML = '<div style="text-align: center; color: var(--text-tertiary); padding: 20px; font-size: var(--text-sm);">No comments yet.</div>';
    return;
  }

  const comments = [...session.ai_comments].reverse();

  comments.forEach(comment => {
    const item = document.createElement('div');
    item.className = 'ai-comment-history-item';

    // Format timestamp
    const date = new Date(comment.timestamp);
    const timeStr = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    item.innerHTML = `
      <div class="ai-comment-history-target">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>
        </svg>
        <span>${escapeHtml(comment.target_content_snippet || '...')}</span>
      </div>
      <div class="ai-comment-history-content">
        ${renderMarkdown(comment.content)}
      </div>
      <div class="ai-comment-history-meta">${timeStr}</div>
    `;
    listEl.appendChild(item);
  });
}

export function openAiCommentsSidebar() {
  const sidebar = document.getElementById('ai-comments-sidebar');
  if (!sidebar) return;

  const alreadyOpen = document.body.classList.contains('ai-sidebar-open');
  const applyOpen = () => {
    document.body.classList.remove('genai-sidebar-open');
    const genaiSidebar = document.getElementById('genai-sidebar');
    if (genaiSidebar) genaiSidebar.classList.add('hidden');
    sidebar.classList.remove('hidden');
    document.body.classList.add('ai-sidebar-open');
  };

  if (alreadyOpen) {
    applyOpen();
  } else {
    animateLayoutTransition(applyOpen, { targets: 'main' });
  }

  setTimeout(() => {
    renderAiCommentsHistory();
  }, 200);
}

export function closeAiCommentsSidebar() {
  if (!document.body.classList.contains('ai-sidebar-open')) return;
  animateLayoutTransition(() => {
    document.body.classList.remove('ai-sidebar-open');
  }, { targets: 'main' });
}

function setupRightSidebarToggle() {
  const toggleBtn = document.getElementById('btn-toggle-right-sidebar');
  const headerToggleBtn = document.getElementById('btn-toggle-genai-header');
  const closeBtn = document.getElementById('btn-close-ai-comments-sidebar');

  const handleToggle = async () => {
    const settings = settingsStore.get();
    const isGenAIMode = settings.genai_mode_enabled;

    if (isGenAIMode) {
      const isCurrentlyOpen = document.body.classList.contains('genai-sidebar-open');
      const genaiModule = await import('./genai-panel.js');
      if (isCurrentlyOpen) {
        genaiModule.closeGenAIPanel();
        if (headerToggleBtn) headerToggleBtn.title = 'Open GenAI Assistant';
      } else {
        genaiModule.openGenAIPanel();
        if (headerToggleBtn) headerToggleBtn.title = 'Close GenAI Assistant';
      }
    } else {
      const isCurrentlyOpen = document.body.classList.contains('ai-sidebar-open');
      if (isCurrentlyOpen) {
        closeAiCommentsSidebar();
        if (headerToggleBtn) headerToggleBtn.title = 'Open Comments';
      } else {
        openAiCommentsSidebar();
        if (headerToggleBtn) headerToggleBtn.title = 'Close Comments';
      }
    }
  };

  if (toggleBtn) {
    toggleBtn.addEventListener('click', handleToggle);
  }
  if (headerToggleBtn) {
    headerToggleBtn.addEventListener('click', handleToggle);
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      closeAiCommentsSidebar();
      if (headerToggleBtn) headerToggleBtn.title = 'Open Comments';
    });
  }
}

// ─── Character Mentions & JSON Cleaning Helpers ───

function cleanCharacterName(name) {
  if (!name) return '';
  return name.replace(/\{\{char:/g, '').replace(/\}\}/g, '').replace(/char:/g, '').trim();
}

function stripJsonBlocks(text, isStreaming = false) {
  if (!text) return '';
  
  let cleaned = text;

  // 0. Remove Gemma 4 <|tool_call|>call:...<tool_call|> blocks (complete or streaming partial)
  cleaned = cleaned.replace(/<\|tool_call\|?>[\s\S]*?<tool_call\|?>/g, '');
  if (isStreaming) {
    const tcIdx = cleaned.indexOf('<|tool_call');
    if (tcIdx !== -1) cleaned = cleaned.substring(0, tcIdx);
  }

  // 1. Remove complete markdown JSON blocks
  cleaned = cleaned.replace(/```json[\s\S]*?```/g, '');
  cleaned = cleaned.replace(/```[\s\S]*?```/g, (match) => {
    const inner = match.slice(3, -3).trim();
    if ((inner.startsWith('{') && inner.endsWith('}')) || (inner.startsWith('[') && inner.endsWith(']'))) {
      return '';
    }
    return match;
  });

  // 2. If streaming, remove any incomplete markdown code blocks starting with ```json or ```{
  if (isStreaming) {
    const index = cleaned.indexOf('```json');
    if (index !== -1) {
      cleaned = cleaned.substring(0, index);
    }
    const indexPlain = cleaned.indexOf('```');
    if (indexPlain !== -1) {
      const rest = cleaned.substring(indexPlain + 3).trim();
      if (rest.startsWith('{') || rest.startsWith('[')) {
        cleaned = cleaned.substring(0, indexPlain);
      }
    }
    // Hide partial char mentions so they don't leak as raw text during streaming
    cleaned = cleaned.replace(/\{\{[^}]*$/, '');
  }

  // 3. Remove raw trailing JSON objects or arrays
  const lastCurly = cleaned.lastIndexOf('{');
  if (lastCurly !== -1) {
    const candidate = cleaned.substring(lastCurly).trim();
    if (candidate.startsWith('{') && (candidate.includes('":') || candidate.endsWith('}'))) {
      try {
        JSON.parse(candidate + (candidate.endsWith('}') ? '' : '}'));
        cleaned = cleaned.substring(0, lastCurly);
      } catch (e) {
        if (candidate.includes('":') && candidate.endsWith('}')) {
          cleaned = cleaned.substring(0, lastCurly);
        }
      }
    }
  }
  const lastSquare = cleaned.lastIndexOf('[');
  if (lastSquare !== -1) {
    const candidate = cleaned.substring(lastSquare).trim();
    if (candidate.startsWith('[{') && candidate.endsWith('}]')) {
      cleaned = cleaned.substring(0, lastSquare);
    }
  }

  return cleaned.trim();
}

function processCharacterMentions(text) {
  if (!text) return '';
  return text.replace(/\{\{char:([^|}]+)(?:\|([^}]+))?\}\}/g, (match, name, alias) => {
    const displayName = alias ? alias.trim() : name.trim();
    return `<span class="char-mention" data-char-name="${name.trim()}">${displayName}</span>`;
  });
}

function showCharacterTooltip(element, char) {
  // Remove existing tooltips
  document.querySelectorAll('.char-tooltip').forEach(t => t.remove());

  const tooltip = document.createElement('div');
  tooltip.className = 'char-tooltip';
  tooltip.style.position = 'absolute';
  tooltip.style.background = 'rgba(15, 15, 20, 0.95)';
  tooltip.style.backdropFilter = 'blur(10px)';
  tooltip.style.border = '1px solid var(--border-subtle)';
  tooltip.style.borderRadius = 'var(--radius-md)';
  tooltip.style.padding = '12px 16px';
  tooltip.style.zIndex = '9999';
  tooltip.style.maxWidth = '250px';
  tooltip.style.boxShadow = '0 8px 32px rgba(0,0,0,0.5)';
  tooltip.style.color = 'var(--text-primary)';
  tooltip.style.animation = 'fadeIn 0.2s ease';
  
  const shortDesc = char.short_description || char.description || 'No description available.';
  tooltip.innerHTML = `
    <div style="font-weight: 600; font-size: 0.95rem; margin-bottom: 4px; color: var(--text-accent);">${char.name}</div>
    <div style="font-size: 0.85rem; line-height: 1.4; color: var(--text-secondary);">${shortDesc}</div>
  `;

  document.body.appendChild(tooltip);

  const rect = element.getBoundingClientRect();
  tooltip.style.top = `${rect.bottom + window.scrollY + 8}px`;
  
  // Center relative to element, but keep inside window bounds
  let left = rect.left + (rect.width / 2) - (tooltip.offsetWidth / 2);
  if (left < 10) left = 10;
  if (left + tooltip.offsetWidth > window.innerWidth - 10) {
    left = window.innerWidth - tooltip.offsetWidth - 10;
  }
  tooltip.style.left = `${left}px`;

  // Close when clicking outside
  const closeHandler = (e) => {
    if (!tooltip.contains(e.target) && e.target !== element) {
      tooltip.remove();
      document.removeEventListener('click', closeHandler);
    }
  };
  
  // Use timeout to avoid immediately closing from the current click event
  setTimeout(() => {
    document.addEventListener('click', closeHandler);
  }, 10);
}

// ─── Suggestions Explorer Modal Logic ───────────────────────────────

function openMoreSuggestionsModal(character, session, msgElement) {
  moreSuggestionsContext = { character, session, msgElement };
  generatedSuggestionsHistory = [];
  
  // Also collect the options already shown in the chat so we avoid them too!
  if (session && msgElement) {
    const msgId = msgElement.dataset.messageId;
    const msg = session.messages.find(m => m.id === msgId);
    if (msg && msg.options) {
      msg.options.forEach(opt => {
        if (opt.label) generatedSuggestionsHistory.push(opt.label);
      });
    }
  }
  
  const modal = document.getElementById('more-suggestions-modal');
  const welcome = document.getElementById('more-suggestions-welcome');
  const content = document.getElementById('more-suggestions-content');
  const topicInput = document.getElementById('more-suggestions-topic-input');
  
  if (welcome) welcome.classList.remove('hidden');
  if (content) {
    content.innerHTML = '';
    content.classList.add('hidden');
  }
  if (topicInput) topicInput.value = '';
  
  openWindow(modal);
  
  // Kick off automatic initial generation
  generateMoreSuggestions();
}

async function generateMoreSuggestions(customTopic = null) {
  const { character, session } = moreSuggestionsContext;
  if (!character || !session) return;
  
  // Abort previous generation if any
  abortMoreSuggestionsGeneration();
  
  const welcome = document.getElementById('more-suggestions-welcome');
  const content = document.getElementById('more-suggestions-content');
  const body = document.getElementById('more-suggestions-body');
  
  if (welcome) welcome.classList.add('hidden');
  if (content) {
    content.classList.remove('hidden');
    content.innerHTML = '<span class="streaming-cursor"></span>';
    content.classList.add('generating');
  }
  
  const controller = new AbortController();
  moreSuggestionsAbortController = controller;
  
  try {
    const messages = await buildApiMessages(character, session);
    if (messages.length === 0) return;
    
    const settings = settingsStore.get();
    const suggestionsLang = settings.suggestions_language || 'Russian';
    
    let systemInstruction = `Based on the conversation so far, generate several highly unique, engaging, and creative reply options for the user.
For each option:
1. Write a brief narrative description of the option's tone, style, and potential consequences (1-2 sentences).
2. Follow it with a JSON block representing the action/button.

Each JSON block must strictly follow this exact format:
\`\`\`json
{
  "label": "Button Name",
  "message": "Full hidden message to send to the chat"
}
\`\`\`

CRITICAL INSTRUCTIONS:
1. The description and the JSON "label" field (button name, max 4 words) MUST be strictly in ${suggestionsLang}.
2. The JSON "message" field (the actual prompt to send to chat) MUST be strictly in English.
3. You must generate at least 3-4 distinct and highly creative options.`;

    if (customTopic) {
      systemInstruction += `\n\nCRITICAL SPECIAL REQUEST: The user specifically requested that all options should fit this theme or topic: "${customTopic}". Make sure ALL generated choices match this theme!`;
    }

    if (generatedSuggestionsHistory.length > 0) {
      systemInstruction += `\n\nCRITICAL DIVERSITY INSTRUCTION: Avoid generating options that are similar to or duplicate these already generated choices: ${JSON.stringify(generatedSuggestionsHistory)}. Ensure the new reply choices are completely fresh, unique, and present different pathways!`;
    }
    
    messages.push({
      role: 'system',
      content: systemInstruction
    });
    
    let fullText = '';
    
    await api.streamChat(
      messages,
      controller.signal,
      (chunk) => {
        fullText += chunk;
        
        const rendered = renderSuggestionsHTML(fullText);
        content.innerHTML = rendered.html + '<span class="streaming-cursor"></span>';
        
        attachSuggestionButtonListeners(content, rendered.buttonsData);
        
        if (body) {
          body.scrollTop = body.scrollHeight;
        }
      },
      () => {
        moreSuggestionsAbortController = null;
        content.classList.remove('generating');
        
        const rendered = renderSuggestionsHTML(fullText);
        content.innerHTML = rendered.html;
        attachSuggestionButtonListeners(content, rendered.buttonsData);
        
        // Save the newly generated options into the avoid list/history
        if (rendered.buttonsData && rendered.buttonsData.length > 0) {
          rendered.buttonsData.forEach(btn => {
            if (btn.label && !generatedSuggestionsHistory.includes(btn.label)) {
              generatedSuggestionsHistory.push(btn.label);
            }
          });
        }
        
        if (body) {
          body.scrollTop = body.scrollHeight;
        }
      },
      (err) => {
        if (err.name === 'AbortError' || err.message?.includes('abort')) return;
        console.error('Failed to stream more suggestions:', err);
        content.innerHTML = `<p style="color: var(--error);">Error: ${escapeHtml(err.message)}</p>`;
        content.classList.remove('generating');
        moreSuggestionsAbortController = null;
      },
      {
        max_tokens: 1000,
        temperature: 0.85
      }
    );
  } catch (err) {
    console.error('generateMoreSuggestions error:', err);
    if (content) {
      content.innerHTML = `<p style="color: var(--error);">Error: ${escapeHtml(err.message)}</p>`;
      content.classList.remove('generating');
    }
    moreSuggestionsAbortController = null;
  }
}

function abortMoreSuggestionsGeneration() {
  if (moreSuggestionsAbortController) {
    moreSuggestionsAbortController.abort();
    moreSuggestionsAbortController = null;
  }
}

function renderSuggestionsHTML(rawText) {
  // Strip leading whitespace
  let displayContent = rawText.replace(/^[\s\n]+/, '');

  let processedText = displayContent;
  let showPreemptiveWorking = false;

  // Mathematically robust tick block tracking
  const tickCount = (displayContent.match(/```/g) || []).length;
  const isInsideUnclosedCodeBlock = (tickCount % 2 === 1);
  let isInsideUnclosedJsonCodeBlock = false;
  let unclosedTickIndex = -1;

  if (isInsideUnclosedCodeBlock) {
    unclosedTickIndex = displayContent.lastIndexOf('```');
    const afterTick = displayContent.substring(unclosedTickIndex).replace(/\s/g, '').toLowerCase();
    if (['', 'j', 'js', 'jso', 'json'].some(s => afterTick === '```' + s) || afterTick.startsWith('```json')) {
      isInsideUnclosedJsonCodeBlock = true;
    }
  }

  const braceIndex = displayContent.lastIndexOf('{');

  if (isInsideUnclosedJsonCodeBlock) {
    processedText = displayContent.substring(0, unclosedTickIndex);
    showPreemptiveWorking = true;
  } else {
    // If not already preemptively showing, check curly braces
    if (braceIndex !== -1) {
      const afterBrace = displayContent.substring(braceIndex);
      const normalized = afterBrace.replace(/\s/g, '').toLowerCase();

      // Check if it starts like a JSON block
      const isJsonBlock = normalized.startsWith('{"label') || 
                          normalized.startsWith('{"message') || 
                          normalized.startsWith('{"target') ||
                          normalized.includes('label') || 
                          normalized.includes('message');

      if (isJsonBlock || afterBrace.length < 25) {
        processedText = displayContent.substring(0, braceIndex);
        showPreemptiveWorking = true;
      }
    }
  }

  if (showPreemptiveWorking) {
    // Clean up any preceding code block markers so they don't leak either
    const precedingTick = processedText.lastIndexOf('```');
    if (precedingTick !== -1) {
      const afterPreceding = processedText.substring(precedingTick).replace(/\s/g, '').toLowerCase();
      if (['', 'j', 'js', 'jso', 'json'].some(s => afterPreceding === '```' + s)) {
        processedText = processedText.substring(0, precedingTick);
      }
    }
  }

  const blockRegex = /```(?:json)?\s*([\s\S]*?)```/g;
  const matches = [...processedText.matchAll(blockRegex)];
  const buttonsData = [];
  let buttonIndex = 0;
  
  matches.forEach(m => {
    const fullBlock = m[0];
    const innerContent = m[1].trim();
    try {
      const json = JSON.parse(innerContent);
      if (json && (json.label || json.message)) {
        const token = `__BUTTON_PLACEHOLDER_${buttonIndex}__`;
        processedText = processedText.replace(fullBlock, token);
        buttonsData.push({
          label: json.label || 'Select option',
          message: json.message || ''
        });
        buttonIndex++;
      }
    } catch (e) {
      // Ignore incomplete / invalid JSON
    }
  });
  
  let finalHtml = renderMarkdown(processedText);
  
  buttonsData.forEach((btnData, i) => {
    const placeholder = `__BUTTON_PLACEHOLDER_${i}__`;
    const btnHtml = `<div class="inline-suggestion-btn-container">
      <button class="continuation-option-btn inline-suggest-btn" data-btn-index="${i}">
        ${escapeHtml(btnData.label)}
      </button>
    </div>`;
    finalHtml = finalHtml.replace(placeholder, btnHtml);
  });

  if (showPreemptiveWorking) {
    finalHtml += `<div class="genai-inline-tool genai-tool-working" style="margin-top: 10px;"><span class="genai-working-text">Working...</span></div>`;
  }
  
  return { html: finalHtml, buttonsData };
}

function attachSuggestionButtonListeners(container, buttonsData) {
  const buttons = container.querySelectorAll('.inline-suggest-btn');
  buttons.forEach(btn => {
    if (btn._listenerBound) return;
    btn._listenerBound = true;
    
    const index = parseInt(btn.getAttribute('data-btn-index'));
    const data = buttonsData[index];
    if (!data) return;
    
    btn.addEventListener('click', () => {
      closeWindow('more-suggestions-modal');
      abortMoreSuggestionsGeneration();
      
      const { msgElement, session } = moreSuggestionsContext;
      if (msgElement) {
        const optionsEl = msgElement.querySelector('.continuation-options');
        if (optionsEl) optionsEl.remove();
        
        const msgId = msgElement.dataset.messageId;
        if (session) {
          const msg = session.messages.find(m => m.id === msgId);
          if (msg) {
            delete msg.options;
            chatStore.saveSession(session);
          }
        }
      }
      
      if (data.message) {
        messageInput.value = data.message;
        sendMessage();
      }
    });
  });
}

async function triggerAutomaticImageGeneration(character, session, assistantReply, targetMsg = null) {
  // 1. Find the target message to embed in
  const lastMsg = targetMsg || session.messages.slice().reverse().find(m => m.role === 'assistant' && !m.isBtw);
  if (!lastMsg) return;

  // Start image generation state
  appState.isGenerating = true;
  appState.abortController = new AbortController();

  if (appState.currentCharacter?.id === character.id) {
    setChatActionState('stop');
  }

  // Preserve the original text of the message so we can restore/append cleanly
  if (!lastMsg.original_text) {
    lastMsg.original_text = lastMsg.content;
  }

  // Set initial loading state while the LLM is writing the prompt
  lastMsg.content = lastMsg.original_text + '\n\n[[loader:Drafting the scene description...]]';
  loadChat(session); // re-render instantly to show the loader

  // Build a complete history context up to settings.prompt_token_limit
  const settings = settingsStore.get();
  const userName = resolveChatUserName(session);

  const historyLines = session.messages
    .filter(m => m.role !== 'system' && !m.isBtw && (m.content || m.original_text))
    .map(m => {
      const name = m.role === 'user' ? userName : character.name;
      const text = m.role === 'user' ? (m.translated_content || m.content) : (m.original_text || m.content);
      return `${name}: ${text}`;
    });

  const tokenLimit = Math.max(settings.prompt_token_limit || 4096, 2048);
  const charLimit = tokenLimit * 4;

  const charData = `Character: ${character.name}\nDescription: ${character.description || ''}\nPersonality: ${character.personality || ''}\nScenario: ${character.scenario || ''}`;
  const mandatoryTags = (character.image_tags && character.image_tags.trim() !== '') 
    ? `\n\nMANDATORY IMAGE TAGS: ${character.image_tags}\nYou MUST include these exact tags in your final Stable Diffusion prompt.` 
    : '';

  // Base overhead length estimation (prompts, instruction template)
  const baseOverheadLen = charData.length + mandatoryTags.length + 1500;

  let selectedLines = [];
  let currentLen = baseOverheadLen;

  for (let i = historyLines.length - 1; i >= 0; i--) {
    const line = historyLines[i];
    if (currentLen + line.length + 1 > charLimit) {
      break;
    }
    selectedLines.unshift(line);
    currentLen += line.length + 1;
  }

  const formattedHistory = selectedLines.join('\n');

  // Extract previous image prompts for visual consistency
  const previousImagePrompts = [];
  session.messages.forEach(m => {
    if (m.content) {
      const matches = m.content.matchAll(/!\[(.*?)\]\((.*?)\)/g);
      for (const match of matches) {
        const prompt = match[1];
        if (prompt && !prompt.includes('loader:')) {
          previousImagePrompts.push(prompt);
        }
      }
    }
  });

  let contextText = `${charData}\n\nCONVERSATION HISTORY:\n${formattedHistory}`;
  if (previousImagePrompts.length > 0) {
    contextText += `\n\nPREVIOUSLY GENERATED ILLUSTRATION PROMPTS (Use these to maintain visual consistency, clothing, characters, style, and setting across images):\n` + 
      previousImagePrompts.map((p, idx) => `Illustration ${idx + 1}: ${p}`).join('\n');
  }
  if (character.image_tags && character.image_tags.trim() !== '') {
    contextText += mandatoryTags;
  }
  
  let systemPromptContent = `You are an expert prompt engineer and scenic narrator for AI image generators.
Analyze the character profile and the entire conversation history context carefully.
CRITICAL DIRECTIVE: You MUST pay close attention to all visual and narrative context clues, details, and progression in the conversation history (such as the character's attire/clothing, physical pose, emotions, facial expressions, weapons or objects held, background environment, lighting, time of day, and active setting). Do NOT miss or ignore these details! Your generated Stable Diffusion prompt must accurately reflect the CURRENT state and context of the scene.

CRITICAL DIRECTIVE ON VISUAL CONSISTENCY: If the context contains 'PREVIOUSLY GENERATED ILLUSTRATION PROMPTS', analyze them to maintain visual consistency across generations. You should carry over persistent features (such as clothing style/color, hairstyle, hair color, facial features, or key items) from the previous illustration prompts unless the scene/action specifies a clear change (e.g., character changed clothes, it is now night, or they moved to a new room).

You must generate two things:
1. An array of 3 creative loading status messages in English describing the drawing process (e.g. "Sketching the forest outline...", "Detailing character clothing...", "Adding volumetric lighting..."). Be very short (3-5 words each).
2. A detailed, highly descriptive illustration prompt for Stable Diffusion (Anima model) in English that incorporates all mandatory tags and the full visual context.

You MUST respond strictly in the following JSON format. Output ONLY raw JSON, do not include markdown codeblocks or conversational text:
{
  "statuses": ["creative message 1", "creative message 2", "creative message 3"],
  "prompt": "detailed stable diffusion keywords in English"
}`;

  const isBetterPromptsActive = !!settings.comfyui_better_prompts;
  console.log('[Main Chat ImageGen] Generating prompt. Better prompts:', isBetterPromptsActive);
  if (isBetterPromptsActive) {
    systemPromptContent += '\n\n' + ANIMA_BETTER_PROMPT_TEXT;
  }

  const messages = [
    {
      role: 'system',
      content: systemPromptContent
    },
    {
      role: 'user',
      content: `Create an image prompt and status messages for this scene:\n\n${contextText}`
    }
  ];

  let parsed = null;
  try {
    if (appState.abortController.signal.aborted) throw new Error('Stopped by user');
    const rawResponse = await api.chatCompletion(messages, { 
      temperature: 0.7, 
      max_tokens: 4096,
      reasoning_effort: settings.comfyui_reasoning_effort || 'none'
    });
    let cleanText = rawResponse.trim();
    if (cleanText.startsWith('```json')) {
      cleanText = cleanText.replace(/^```json/m, '').replace(/```$/m, '').trim();
    } else if (cleanText.startsWith('```')) {
      cleanText = cleanText.replace(/^```/m, '').replace(/```$/m, '').trim();
    }
    parsed = JSON.parse(cleanText);
    
    // Strictly enforce tags by prepending them to the generated prompt
    if (parsed.prompt && character.image_tags && character.image_tags.trim() !== '') {
      // Ensure we don't duplicate if the LLM already included them at the start
      if (!parsed.prompt.toLowerCase().includes(character.image_tags.trim().toLowerCase())) {
        parsed.prompt = `${character.image_tags.trim()}, ${parsed.prompt}`;
      }
    }
  } catch (e) {
    console.warn('Failed to parse LLM prompt generation JSON:', e);
    parsed = {
      statuses: ['Generating illustration...', 'Rendering details...', 'Adding final touches...'],
      prompt: `anime illustration, detailed, ${character.name}, ${lastMsg.original_text.substring(0, 150)}`
    };
  }

  if (appState.abortController?.signal?.aborted) {
    cleanupState();
    return;
  }

  // Update loader with the custom neural-network selected status messages
  const statusesStr = Array.isArray(parsed.statuses) ? parsed.statuses.join('|') : (parsed.status || 'Generating...');
  lastMsg.content = lastMsg.original_text + `\n\n[[loader:${statusesStr}]]`;
  chatStore.saveCurrentSession();
  loadChat(session); // re-render instantly to show the custom status message

  function cleanupState() {
    if (appState.currentCharacter?.id === character.id) {
      appState.isGenerating = false;
      appState.abortController = null;
      setChatActionState('send');
      resetCharStatus();
      updateRegenerateVisibility();
      scrollToBottom();
    } else {
      appState.isGenerating = false;
      appState.abortController = null;
    }
  }

  try {
    // 2. Generate the image via ComfyUI service with Abort Signal
    const blobUrl = await generateImageComfyUI(
      parsed.prompt, 
      null, 
      appState.abortController.signal,
      (status) => {
        const activeLoaderText = document.querySelector('.chat-message:last-child .genai-working-text');
        if (activeLoaderText) {
          activeLoaderText.textContent = status;
        }
      },
      (previewUrl) => {
        const container = document.querySelector('.chat-message:last-child .live-preview-container');
        const img = document.querySelector('.chat-message:last-child .live-preview-img');
        if (container && img) {
          container.classList.remove('hidden');
          img.src = previewUrl;
        }
      }
    );

    if (appState.abortController?.signal?.aborted) {
      cleanupState();
      return;
    }

    // Smooth transition from blur
    const activePreviewImg = document.querySelector('.chat-message:last-child .live-preview-img');
    if (activePreviewImg && activePreviewImg.src) {
      activePreviewImg.style.filter = 'blur(0px)';
      activePreviewImg.src = blobUrl;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    // 3. Replace loading message with the final image markdown
    lastMsg.content = lastMsg.original_text + `\n\n![${parsed.prompt}](${blobUrl})`;
    chatStore.saveCurrentSession();
    cleanupState();
    loadChat(session); // re-render to display the image!
  } catch (err) {
    console.error('Auto image generation failed:', err);
    
    if (appState.abortController?.signal?.aborted) {
      cleanupState();
      return;
    }

    // Replace loader with the error block
    lastMsg.content = lastMsg.original_text + `\n\n❌ **Ошибка генерации:** ${err.message}`;
    chatStore.saveCurrentSession();
    cleanupState();
    loadChat(session); // re-render to show the error
  }
}

// ─── Auto-Suggest Image Generation ───

async function triggerImageGenerationSuggestion(character, session, assistantReply, msgElement) {
  // Check if a suggestion popup is already active or generation is in progress
  if (appState.isGenerating || !document.getElementById('image-suggestion-wrapper').classList.contains('hidden')) {
    return;
  }

  const contextText = `Character: ${character.name} (${character.description || character.personality || ''})\n\nScene/Action: ${assistantReply}`;
  
  const messages = [
    {
      role: 'system',
      content: 'You are an AI assistant that analyzes a roleplay scene to decide if an image illustration should be generated. If the scene contains strong visual elements, action, or a distinct setting, you should recommend generating an image. If it is just dialogue or internal thoughts with no visual substance, decline.\n\nRespond strictly in the following JSON format:\n{\n  "should_generate": true/false,\n  "suggestion_text": "A very short, 1-sentence prompt suggestion describing what you envision (e.g. \\\'A cozy fireplace scene with the character reading a book\\\')"\n}'
    },
    {
      role: 'user',
      content: `Analyze this scene:\n\n${contextText}`
    }
  ];

  try {
    const rawResponse = await api.chatCompletion(messages, { 
      temperature: 0.5, 
      max_tokens: 1024, 
      priority: 'background',
      reasoning_effort: 'none'
    });
    let cleanText = rawResponse.trim();
    if (cleanText.startsWith('```json')) cleanText = cleanText.replace(/^```json/m, '').replace(/```$/m, '').trim();
    else if (cleanText.startsWith('```')) cleanText = cleanText.replace(/^```/m, '').replace(/```$/m, '').trim();
    
    let parsed = null;
    try {
      parsed = JSON.parse(cleanText);
    } catch (e) {
      console.warn('Failed to parse LLM image suggestion JSON directly, attempting recovery:', e);
      
      const shouldGenerateMatch = cleanText.match(/"should_generate"\s*:\s*(true|false)/i);
      if (shouldGenerateMatch) {
        const shouldGenerate = shouldGenerateMatch[1].toLowerCase() === 'true';
        let suggestionText = '';
        const suggestionTextMatch = cleanText.match(/"suggestion_text"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/);
        if (suggestionTextMatch) {
          suggestionText = suggestionTextMatch[1].replace(/\\"/g, '"');
        } else {
          const truncatedMatch = cleanText.match(/"suggestion_text"\s*:\s*"([^"]*)$/);
          if (truncatedMatch) {
            suggestionText = truncatedMatch[1].replace(/\\"/g, '"').trim();
          }
        }
        parsed = {
          should_generate: shouldGenerate,
          suggestion_text: suggestionText
        };
      }
    }
    
    if (parsed && parsed.should_generate) {
      const suggestion = (parsed.suggestion_text && parsed.suggestion_text.trim()) 
        ? parsed.suggestion_text 
        : `Anime illustration of ${character.name}`;
      showImageSuggestionPopup(character, session, suggestion);
    }
  } catch (e) {
    console.warn('Failed to parse LLM image suggestion JSON:', e);
  }
}

function showImageSuggestionPopup(character, session, suggestionText) {
  const wrapper = document.getElementById('image-suggestion-wrapper');
  const textEl = document.getElementById('image-suggestion-text');
  const btnDecline = document.getElementById('btn-suggestion-decline');
  const btnGenerate = document.getElementById('btn-suggestion-generate');

  if (!wrapper || !textEl) return;

  textEl.textContent = suggestionText;
  wrapper.classList.remove('hidden');

  // Clear previous listeners
  const newBtnDecline = btnDecline.cloneNode(true);
  const newBtnGenerate = btnGenerate.cloneNode(true);
  btnDecline.replaceWith(newBtnDecline);
  btnGenerate.replaceWith(newBtnGenerate);

  newBtnDecline.addEventListener('click', () => {
    wrapper.classList.add('hidden');
  });

  newBtnGenerate.addEventListener('click', () => {
    wrapper.classList.add('hidden');
    // Find the last assistant message
    const lastMsg = session.messages.slice().reverse().find(m => m.role === 'assistant');
    if (!lastMsg) return;

    // Trigger standard automatic generation flow
    triggerAutomaticImageGeneration(character, session, lastMsg.content);
  });
}

async function triggerAutomaticImageGenerationWithPrompt(character, session, msg, prompt) {
  appState.isGenerating = true;
  appState.abortController = new AbortController();

  if (appState.currentCharacter?.id === character.id) {
    setChatActionState('stop');
  }

  if (!msg.original_text) msg.original_text = msg.content;
  msg.content = msg.original_text + '\n\n[[loader:Generating suggested illustration...|Rendering details...|Adding final touches...]]';
  loadChat(session);

  function cleanupState() {
    if (appState.currentCharacter?.id === character.id) {
      appState.isGenerating = false;
      appState.abortController = null;
      setChatActionState('send');
      resetCharStatus();
      updateRegenerateVisibility();
      scrollToBottom();
    } else {
      appState.isGenerating = false;
      appState.abortController = null;
    }
  }

  try {
    const blobUrl = await generateImageComfyUI(
      prompt, 
      null, 
      appState.abortController.signal,
      (status) => {
        const activeLoaderText = document.querySelector('.chat-message:last-child .genai-working-text');
        if (activeLoaderText) {
          activeLoaderText.textContent = status;
        }
      },
      (previewUrl) => {
        const container = document.querySelector('.chat-message:last-child .live-preview-container');
        const img = document.querySelector('.chat-message:last-child .live-preview-img');
        if (container && img) {
          container.classList.remove('hidden');
          img.src = previewUrl;
        }
      }
    );
    if (appState.abortController?.signal?.aborted) { cleanupState(); return; }

    // Smooth transition from blur
    const activePreviewImg = document.querySelector('.chat-message:last-child .live-preview-img');
    if (activePreviewImg && activePreviewImg.src) {
      activePreviewImg.style.filter = 'blur(0px)';
      activePreviewImg.src = blobUrl;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    msg.content = msg.original_text + `\n\n![${prompt}](${blobUrl})`;
    chatStore.saveCurrentSession();
    cleanupState();
    loadChat(session);
  } catch (err) {
    console.error('Auto image generation failed:', err);
    if (appState.abortController?.signal?.aborted) { cleanupState(); return; }

    msg.content = msg.original_text + `\n\n❌ **Ошибка генерации:** ${err.message}`;
    chatStore.saveCurrentSession();
    cleanupState();
    loadChat(session);
  }
}

// Global function to initialize status rotation
window.initStatusRotation = function(container) {
  if (!container || container.dataset.rotatorInited) return;
  container.dataset.rotatorInited = '1';

  const statuses = container.querySelectorAll('.chat-image-loader-status');
  if (statuses.length <= 1) return;

  let currentIndex = 0;

  // Random interval between 4s and 6s
  const getRandomInterval = () => Math.floor(Math.random() * 2000) + 4000;

  const rotate = () => {
    // If element is no longer in DOM, stop rotation
    if (!container.isConnected) return;

    const currentStatus = statuses[currentIndex];
    const nextIndex = (currentIndex + 1) % statuses.length;
    const nextStatus = statuses[nextIndex];

    currentStatus.classList.remove('active');
    currentStatus.classList.add('exit');

    nextStatus.classList.remove('exit');
    nextStatus.classList.add('active');

    currentIndex = nextIndex;

    setTimeout(rotate, getRandomInterval());
  };

  setTimeout(rotate, getRandomInterval());
};

// ─── Update Context Indicator ────────────────────────────────────────

function getContextSignature(character, session, settings) {
  const { isCustomPersona, activePersona, userName } = resolveChatPersona(session);

  const charData = {
    description: replaceCharUserMacros(character.description || '', character.name, userName),
    personality: character.personality ? `Personality: ${replaceCharUserMacros(character.personality, character.name, userName)}` : '',
    scenario: character.scenario ? `Scenario: ${replaceCharUserMacros(character.scenario, character.name, userName)}` : ''
  };
  const charText = [charData.description, charData.personality, charData.scenario].filter(Boolean).join('\n\n') || `You are ${character.name}.`;

  const memoryText = memoryService.getMemoryContext(character.id) || '';
  
  let systemBasePure = '';
  if (character.system_prompt) {
    systemBasePure = character.system_prompt;
    systemBasePure = systemBasePure.replace(/\{\{description\}\}/gi, '');
    systemBasePure = systemBasePure.replace(/\{\{personality\}\}/gi, '');
    systemBasePure = systemBasePure.replace(/\{\{scenario\}\}/gi, '');
  } else {
    const activePresetId = settings.active_system_prompt_preset_id;
    const presets = settings.system_prompt_presets || [];
    const activePreset = presets.find(p => p.id === activePresetId);
    if (activePreset) {
      systemBasePure = activePreset.content;
      systemBasePure = systemBasePure.replace(/\{\{description\}\}/gi, '');
      systemBasePure = systemBasePure.replace(/\{\{personality\}\}/gi, '');
      systemBasePure = systemBasePure.replace(/\{\{scenario\}\}/gi, '');
    }
  }

  const exMode = settings.example_messages_mode || 'chat';
  let exampleSystemText = '';

  if (character.message_examples && character.message_examples.trim() && exMode !== 'off') {
    const parsedEx = parseMessageExamples(character.message_examples, userName, character.name);
    if (exMode === 'system') {
      exampleSystemText = parsedEx.formattedSystemText;
    }
  }

  if (exampleSystemText) {
    systemBasePure += `\n\n${exampleSystemText}`;
  }

  systemBasePure = systemBasePure.replace(/\{\{user\}\}/gi, userName);
  systemBasePure = systemBasePure.replace(/\{\{char\}\}/gi, character.name);

  let systemContentPure = systemBasePure;
  if (isCustomPersona && activePersona && activePersona.description) {
    let personaStr = activePersona.description.replace(/\{\{user\}\}/gi, userName).replace(/\{\{char\}\}/gi, character.name);
    systemContentPure += `\n\n[USER PERSONA]\nThe user's persona is as follows. Treat the user as this persona:\n${personaStr}`;
  }

  const formattingInstructions = [];
  if (settings.response_length === 'short') {
    formattingInstructions.push("Write extremely short, brief, and concise responses. Limit yourself to 1-2 sentences maximum. No fluff.");
  } else if (settings.response_length === 'medium') {
    formattingInstructions.push("Write balanced, moderately detailed responses. Strictly limit your response to about 650 characters (letters and spaces) maximum.");
  } else if (settings.response_length === 'long') {
    formattingInstructions.push("Write very long, detailed, and expansive responses. Elaborate on everything and be as verbose as possible.");
  }

  if (settings.description_depth > 0) {
    const depthPrompts = [
      "",
      "Add brief descriptions of the scene.",
      "Include vivid and clear descriptions of the environment and atmosphere.",
      "Provide highly detailed and immersive scene descriptions with sensory details.",
      "Describe every scene with extreme detail and atmosphere, focusing on deep sensory information, textures, sounds, and intense character introspection. Be extremely descriptive."
    ];
    formattingInstructions.push(depthPrompts[settings.description_depth]);
  }

  if (formattingInstructions.length > 0) {
    systemContentPure += `\n\n[MANDATORY FORMATTING RULES]\n${formattingInstructions.join("\n")}`;
  }

  const ledgerContext = noveltyLedgerService.getLedgerPromptContext(character.id, session.id, character.name, userName);
  if (ledgerContext) {
    systemContentPure += `\n\n${ledgerContext}`;
  }

  const resolvedDicePrompt = getResolvedDiceSystemPrompt(settings, character, userName);
  if (resolvedDicePrompt) {
    systemContentPure = systemContentPure ? `${resolvedDicePrompt}\n\n${systemContentPure}` : resolvedDicePrompt;
  }

  // Use summaryChunks total text length as part of signature
  const chunksText = (session.summaryChunks || []).map(c => c.text).join('');

  const messagesToCount = (session.messages || []).filter(m => !m.isBtw);
  const msgsSig = messagesToCount.map(m => {
    const contentText = getMessageTextForApi(m);
    return `${m.id}:${contentText ? contentText.length : 0}`;
  }).join(',');

  return `${charText.length}_${memoryText.length}_${systemContentPure.length}_${resolvedDicePrompt}_${chunksText.length}_[${msgsSig}]_${settings.max_tokens || 2048}`;
}

export async function updateContextIndicator(debounce = false, forceRecalculate = false) {
  const character = appState.currentCharacter;
  const session = appState.currentChat;

  if (!character || !session) {
    if (contextIndicator) contextIndicator.classList.add('hidden');
    return;
  }

  if (contextIndicator) contextIndicator.classList.remove('hidden');

  // Freeze context indicator & breakdown while generation or a queued LLM request is active:
  // keep the last precise donut, tooltip, and breakdown untouched until the backend is idle.
  if (api.isBusy()) {
    contextRefreshPendingAfterGen = true;
    if (contextDebounceTimer) {
      clearTimeout(contextDebounceTimer);
      contextDebounceTimer = null;
    }
    return;
  }
  contextRefreshPendingAfterGen = false;

  const settings = settingsStore.get();
  const currentSignature = getContextSignature(character, session, settings);

  // If we already have a saved breakdown with matching signature, we can restore from it
  if (!forceRecalculate && session._contextBreakdown && session._contextBreakdown.signature === currentSignature) {
    // Populate sessionBaseTokensCache if missing (e.g. after restart)
    if (!sessionBaseTokensCache.has(session.id)) {
      sessionBaseTokensCache.set(session.id, {
        baseTokens: session._contextBreakdown.baseTokens || (session._contextBreakdown.totalUsed - session._contextBreakdown.inputTokens),
        maxContext: session._contextBreakdown.maxContext,
        precise: session._contextBreakdown.precise
      });
    }
    
    // Update UI instantly using the saved breakdown
    const currentInputText = messageInput ? messageInput.value.trim() : '';
    let inputTokens = 0;
    if (currentInputText) {
      inputTokens = Math.ceil(currentInputText.length / (/[а-яА-ЯёЁ]/.test(currentInputText) ? 2.3 : 3.3));
    }
    
    const baseTokens = session._contextBreakdown.baseTokens || (session._contextBreakdown.totalUsed - session._contextBreakdown.inputTokens);
    const totalUsed = baseTokens + inputTokens;
    const usedPercent = Math.min(100, Math.max(0, (totalUsed / session._contextBreakdown.maxContext) * 100));
    const freePercent = Math.max(0, 100 - usedPercent);
    const freePercentRounded = Math.round(freePercent);

    if (donutSegment) {
      donutSegment.setAttribute('stroke-dasharray', `${usedPercent} 100`);
    }
    if (contextIndicator) {
      contextIndicator.setAttribute('data-tooltip', `${freePercentRounded}% free context`);

      contextIndicator.classList.remove('state-normal', 'state-warning', 'state-danger');
      if (freePercent < 5) {
        contextIndicator.classList.add('state-danger');
      } else if (freePercent < 20) {
        contextIndicator.classList.add('state-warning');
      } else {
        contextIndicator.classList.add('state-normal');
      }
    }

    session._contextBreakdown.inputTokens = inputTokens;
    session._contextBreakdown.inputText = currentInputText;
    session._contextBreakdown.totalUsed = totalUsed;
    return;
  }

  // Handle typing mode (instantly update donut based on cached base context tokens)
  if (debounce) {
    const cached = sessionBaseTokensCache.get(session.id);
    if (cached) {
      const currentInputText = messageInput ? messageInput.value.trim() : '';
      let inputTokens = 0;
      if (currentInputText) {
        inputTokens = Math.ceil(currentInputText.length / (/[а-яА-ЯёЁ]/.test(currentInputText) ? 2.3 : 3.3));
      }

      const totalUsed = cached.baseTokens + inputTokens;
      const usedPercent = Math.min(100, Math.max(0, (totalUsed / cached.maxContext) * 100));
      const freePercent = Math.max(0, 100 - usedPercent);
      const freePercentRounded = Math.round(freePercent);

      if (donutSegment) {
        donutSegment.setAttribute('stroke-dasharray', `${usedPercent} 100`);
      }
      if (contextIndicator) {
        contextIndicator.setAttribute('data-tooltip', `${freePercentRounded}% free context`);

        contextIndicator.classList.remove('state-normal', 'state-warning', 'state-danger');
        if (freePercent < 5) {
          contextIndicator.classList.add('state-danger');
        } else if (freePercent < 20) {
          contextIndicator.classList.add('state-warning');
        } else {
          contextIndicator.classList.add('state-normal');
        }
      }

      if (session._contextBreakdown) {
        session._contextBreakdown.inputTokens = inputTokens;
        session._contextBreakdown.inputText = currentInputText;
        session._contextBreakdown.totalUsed = totalUsed;
        session._contextBreakdown.precise = cached.precise;
      }
      return;
    }
    
    // If no cache is found, debounce the full recalculation to avoid spamming the API on every keypress
    if (contextDebounceTimer) clearTimeout(contextDebounceTimer);
    contextDebounceTimer = setTimeout(() => {
      contextDebounceTimer = null;
      updateContextIndicator(false, forceRecalculate);
    }, 1000);
    return;
  }

  // Clear debounce timer if a full recalculation is run directly
  if (contextDebounceTimer) {
    clearTimeout(contextDebounceTimer);
    contextDebounceTimer = null;
  }

  if (forceRecalculate) {
    sessionBaseTokensCache.delete(session.id);
    tokenCountCache.clear();
  }

  // Abort any previous calculations that are still running!
  if (activeContextCalculationController) {
    activeContextCalculationController.abort();
  }
  activeContextCalculationController = new AbortController();
  const signal = activeContextCalculationController.signal;

  currentIndicatorCalcId++;
  const myCalcId = currentIndicatorCalcId;

  // Call the helper to do sliding window calculation and get accurate tokens
  const result = await computeContextAndTrimHistory(character, session, signal);
  if (myCalcId !== currentIndicatorCalcId || api.isBusy()) {
    if (api.isBusy()) contextRefreshPendingAfterGen = true;
    return;
  }

  // Live input tokens
  const currentInputText = messageInput ? messageInput.value.trim() : '';
  let inputTokens = 0;
  if (currentInputText) {
    inputTokens = Math.ceil(currentInputText.length / (/[а-яА-ЯёЁ]/.test(currentInputText) ? 2.3 : 3.3));
  }

  // Save base tokens in memory cache
  sessionBaseTokensCache.set(session.id, {
    baseTokens: result.baseTokens,
    maxContext: result.maxContext,
    precise: result.precise
  });

  // Total Used and Free percentage
  const totalUsed = result.baseTokens + inputTokens;
  const usedPercent = Math.min(100, Math.max(0, (totalUsed / result.maxContext) * 100));
  const freePercent = Math.max(0, 100 - usedPercent);
  const freePercentRounded = Math.round(freePercent);

  // Update UI Elements
  if (donutSegment) {
    donutSegment.setAttribute('stroke-dasharray', `${usedPercent} 100`);
  }
  if (contextIndicator) {
    contextIndicator.setAttribute('data-tooltip', `${freePercentRounded}% free context`);

    contextIndicator.classList.remove('state-normal', 'state-warning', 'state-danger');
    if (freePercent < 5) {
      contextIndicator.classList.add('state-danger');
    } else if (freePercent < 20) {
      contextIndicator.classList.add('state-warning');
    } else {
      contextIndicator.classList.add('state-normal');
    }
  }

  // Update Recommendation Banner Visibility
  const recBanner = document.getElementById('auto-summary-recommendation');
  if (recBanner) {
    const hasSummary = session.summaryChunks && session.summaryChunks.length > 0;
    if (freePercent < 10 && !hasSummary && !session._autoSummaryDismissed && session.messages.length > 0) {
      recBanner.classList.remove('hidden');
    } else {
      recBanner.classList.add('hidden');
    }
  }

  // Cache breakdown details for the popup modal
  session._contextBreakdown = {
    maxContext: result.maxContext,
    rawMaxContext: result.rawMaxContext,
    reservedTokens: result.reservedTokens,
    charTokens: result.charTokens,
    charText: result.charText,
    systemTokens: result.systemTokens,
    systemText: result.systemText,
    phiTokens: result.phiTokens || 0,
    phiText: result.phiText || '',
    memoryTokens: result.memoryTokens,
    memoryText: result.memoryText,
    summaryTokens: result.summaryTokens,
    summaryChunks: result.summaryChunks,
    fullHistoryTokens: result.fullHistoryTokens,
    fullContextTokens: result.fullContextTokens,
    historyTokens: result.historyTokens,
    historyItems: result.historyItems,
    unsummarizedMessages: result.unsummarizedMessages,
    inputTokens,
    inputText: currentInputText,
    totalUsed,
    precise: result.precise,
    signature: currentSignature,
    baseTokens: result.baseTokens
  };
}

export async function populateContextDetailsModal(session) {
  if (!session || !session._contextBreakdown) return;

  const breakdown = session._contextBreakdown;
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  const formatCompactTokens = (n) => {
    const num = Math.max(0, Math.round(Number(n) || 0));
    if (num >= 10000) return `${(num / 1000).toFixed(1)}k`;
    return `${num}t`;
  };
  const chevronSvg = '<svg class="ctx-subcard-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>';

  // Update accuracy badge status (strictly monochrome — matches GenAI Context Breakdown)
  const accuracyBadge = document.getElementById('context-accuracy-badge');
  if (accuracyBadge) {
    accuracyBadge.textContent = breakdown.precise ? 'Precise' : 'Approximate';
  }

  const maxCtxSafe = Math.max(1, breakdown.maxContext || 1);
  const totalSystemTokens = breakdown.systemTokens + (breakdown.phiTokens || 0);
  const summaryTokensVal = breakdown.summaryTokens || 0;
  const historyTokensVal = breakdown.historyTokens || 0;
  const activeUsed = breakdown.fullContextTokens || breakdown.totalUsed;
  const freePercent = Math.max(0, 100 - (activeUsed / maxCtxSafe) * 100);
  const freeRounded = Math.round(freePercent);
  const usedRounded = Math.min(100, Math.round(100 - freePercent));

  // Left nav compact badges
  setText('char-ctx-nav-total', `${usedRounded}%`);
  setText('char-ctx-nav-char', formatCompactTokens(breakdown.charTokens));
  setText('char-ctx-nav-system', formatCompactTokens(totalSystemTokens));
  setText('char-ctx-nav-memory', formatCompactTokens(breakdown.memoryTokens));
  setText('char-ctx-nav-summary', formatCompactTokens(summaryTokensVal));
  setText('char-ctx-nav-history', formatCompactTokens(breakdown.fullHistoryTokens || historyTokensVal));

  // Left side summary metrics card
  setText('char-ctx-side-used', (breakdown.totalUsed || 0).toLocaleString());
  setText('char-ctx-side-budget', (breakdown.maxContext || 0).toLocaleString());
  setText('char-ctx-side-reserved', (breakdown.reservedTokens || 0).toLocaleString());
  setText('char-ctx-side-free', `${freeRounded}%`);

  // 1. Populate summary totals
  if (contextTotalInfo) {
    if (breakdown.fullContextTokens && breakdown.fullContextTokens > breakdown.baseTokens) {
      const fullPct = Math.round((breakdown.fullContextTokens / maxCtxSafe) * 100);
      contextTotalInfo.textContent = `${breakdown.baseTokens.toLocaleString()} / ${breakdown.maxContext.toLocaleString()} in window (${fullPct}% total chat history)`;
    } else {
      contextTotalInfo.textContent = `${breakdown.totalUsed.toLocaleString()} / ${breakdown.maxContext.toLocaleString()} tokens used`;
    }
    if (breakdown.rawMaxContext && breakdown.reservedTokens) {
      contextTotalInfo.title = `Prompt budget: ${breakdown.maxContext.toLocaleString()} tokens (${breakdown.rawMaxContext.toLocaleString()} total context − ${breakdown.reservedTokens.toLocaleString()} reserved for max output generation)`;
    } else {
      contextTotalInfo.title = '';
    }
  }
  if (contextFreeInfo) {
    contextFreeInfo.textContent = `${freeRounded}% free`;
  }

  // 2. Set bar widths (strictly monochrome segments)
  const getPercent = (val) => `${Math.min(100, Math.max(0, (val / maxCtxSafe) * 100)).toFixed(2)}%`;
  if (barCharCard) barCharCard.style.width = getPercent(breakdown.charTokens);
  if (barSystemPrompt) barSystemPrompt.style.width = getPercent(totalSystemTokens);
  if (barMemoryContext) barMemoryContext.style.width = getPercent(breakdown.memoryTokens);
  if (barAutoSummary) barAutoSummary.style.width = getPercent(summaryTokensVal);
  if (barChatHistory) barChatHistory.style.width = getPercent(historyTokensVal);

  // 3. Update legend values
  if (legendCharCard) legendCharCard.textContent = `${breakdown.charTokens.toLocaleString()}t`;
  if (legendSystemPrompt) legendSystemPrompt.textContent = `${totalSystemTokens.toLocaleString()}t`;
  if (legendMemoryContext) legendMemoryContext.textContent = `${breakdown.memoryTokens.toLocaleString()}t`;
  if (legendAutoSummary) legendAutoSummary.textContent = `${summaryTokensVal.toLocaleString()}t`;
  if (legendChatHistory) legendChatHistory.textContent = `${(breakdown.fullHistoryTokens || historyTokensVal).toLocaleString()}t`;

  // 4. Update accordion badges
  if (badgeDetailsChar) badgeDetailsChar.textContent = `${breakdown.charTokens.toLocaleString()} tokens`;
  if (badgeDetailsSystem) {
    if (breakdown.phiTokens > 0) {
      badgeDetailsSystem.textContent = `${totalSystemTokens.toLocaleString()} tokens (${breakdown.systemTokens.toLocaleString()} prompt + ${breakdown.phiTokens.toLocaleString()} post-history)`;
    } else {
      badgeDetailsSystem.textContent = `${breakdown.systemTokens.toLocaleString()} tokens`;
    }
  }
  if (badgeDetailsMemory) badgeDetailsMemory.textContent = `${breakdown.memoryTokens.toLocaleString()} tokens`;
  if (badgeDetailsSummary) badgeDetailsSummary.textContent = `${summaryTokensVal.toLocaleString()} tokens`;
  if (badgeDetailsHistory) {
    if (breakdown.fullHistoryTokens && breakdown.fullHistoryTokens > historyTokensVal) {
      badgeDetailsHistory.textContent = `${breakdown.fullHistoryTokens.toLocaleString()} tokens total (${historyTokensVal.toLocaleString()} in window)`;
    } else {
      badgeDetailsHistory.textContent = `${historyTokensVal.toLocaleString()} tokens`;
    }
  }

  // Update Auto Summary Settings & Indicator (both Overview accordion & Auto Summary tab)
  const settings = settingsStore.get();
  const thinkingEnabled = settings.summary_thinking_enabled ?? false;
  const summaryLen = settings.summary_length || 'default';
  const summaryMode = settings.summary_injection_mode || 'system';

  const chkSummaryThinkingTab = document.getElementById('chk-summary-thinking-tab');
  const selectSummaryLengthTab = document.getElementById('select-summary-length-tab');
  const selectSummaryModeTab = document.getElementById('select-summary-mode-tab');
  if (chkSummaryThinking) chkSummaryThinking.checked = thinkingEnabled;
  if (chkSummaryThinkingTab) chkSummaryThinkingTab.checked = thinkingEnabled;
  if (selectSummaryLength) selectSummaryLength.value = summaryLen;
  if (selectSummaryLengthTab) selectSummaryLengthTab.value = summaryLen;
  if (selectSummaryMode) selectSummaryMode.value = summaryMode;
  if (selectSummaryModeTab) selectSummaryModeTab.value = summaryMode;

  const btnAutoSummarizeAllTab = document.getElementById('btn-auto-summarize-all-tab');
  const btnRevertAutoSummaryTab = document.getElementById('btn-revert-auto-summary-tab');
  const btnRevertAutoSummaryFooter = document.getElementById('btn-revert-auto-summary-footer');

  const maxCtx = breakdown.maxContext || settings.context_window || 8192;
  const fullTokens = breakdown.fullContextTokens || breakdown.baseTokens || 0;
  const unsummarizedMsgs = breakdown.unsummarizedMessages || [];
  const needs = calculateSummaryNeeds(session, maxCtx, fullTokens, unsummarizedMsgs);
  const usedPct = Math.round((fullTokens / Math.max(1, maxCtx)) * 100);
  const autoSumTitle = needs.needsMore
    ? `Full chat context usage is ${usedPct}% (exceeds 70% threshold). ${needs.totalNeeded - needs.doneCount} summary chunk(s) needed to bring history below 70%. Click to auto-generate.`
    : `Full chat context usage is ${usedPct}% (below 70% threshold). No additional summaries needed (${needs.doneCount}/${needs.totalNeeded}).`;

  [btnAutoSummarizeAll, btnAutoSummarizeAllTab].forEach(btn => {
    if (!btn) return;
    btn.textContent = `${needs.doneCount}/${needs.totalNeeded}`;
    btn.title = autoSumTitle;
    btn.classList.toggle('needs-summary', Boolean(needs.needsMore));
  });

  // Update Revert buttons visibility
  const hasChunks = session.summaryChunks && session.summaryChunks.length > 0;
  if (btnRevertAutoSummary) btnRevertAutoSummary.style.display = hasChunks ? 'inline-flex' : 'none';
  if (btnRevertAutoSummaryTab) btnRevertAutoSummaryTab.style.display = hasChunks ? 'inline-flex' : 'none';
  if (btnRevertAutoSummaryFooter) btnRevertAutoSummaryFooter.disabled = !hasChunks;

  // 5. Update content texts (both Overview accordion & dedicated tabs)
  const charDisplayText = breakdown.charText || '(No character description fields configured)';
  if (contentDetailsChar) contentDetailsChar.textContent = charDisplayText;
  let systemDisplayText = breakdown.systemText || '(No system prompt or rules configured)';
  if (breakdown.phiText) {
    systemDisplayText += `\n\n--- Post-History Instructions (${breakdown.phiTokens || 0} tokens) ---\n${breakdown.phiText}`;
  }
  if (contentDetailsSystem) contentDetailsSystem.textContent = systemDisplayText;
  const memDisplayText = breakdown.memoryText || '(No memory context active)';
  if (contentDetailsMemory) contentDetailsMemory.textContent = memDisplayText;

  // Dedicated tab badges & bodies
  setText('char-tab-badge-char', `${breakdown.charTokens.toLocaleString()} tokens`);
  setText('char-tab-sub-char', `${breakdown.charTokens.toLocaleString()} tokens`);
  setText('char-full-char', charDisplayText);

  setText('char-tab-badge-system', `${totalSystemTokens.toLocaleString()} tokens`);
  setText('char-tab-sub-system', `${breakdown.systemTokens.toLocaleString()} tokens`);
  setText('char-full-system', breakdown.systemText || '(No system prompt or rules configured)');
  setText('char-tab-sub-phi', `${(breakdown.phiTokens || 0).toLocaleString()} tokens`);
  setText('char-full-phi', breakdown.phiText || '(No post-history instructions configured)');
  const phiCard = document.getElementById('char-tab-phi-card');
  if (phiCard) phiCard.style.display = breakdown.phiText ? 'flex' : 'none';

  setText('char-tab-badge-memory', `${breakdown.memoryTokens.toLocaleString()} tokens`);
  setText('char-tab-sub-memory', `${breakdown.memoryTokens.toLocaleString()} tokens`);
  setText('char-full-memory', memDisplayText);

  setText('char-tab-badge-summary', `${summaryTokensVal.toLocaleString()} tokens`);
  setText('char-tab-badge-history', badgeDetailsHistory ? badgeDetailsHistory.textContent : `${historyTokensVal.toLocaleString()} tokens`);

  // 6. Render summary chunks list (shared helper for Overview accordion & Auto Summary tab)
  const renderSummaryChunksInto = (container) => {
    if (!container) return;
    container.innerHTML = '';
    const chunks = breakdown.summaryChunks || [];
    if (chunks.length === 0) {
      container.innerHTML = '<div class="genai-ctx-empty">No summary chunks yet. Click + to create one.</div>';
      return;
    }
    chunks.forEach((chunk, idx) => {
      const card = document.createElement('div');
      card.className = 'ctx-subcard';

      const header = document.createElement('div');
      header.className = 'ctx-subcard-header';

      const titleEl = document.createElement('span');
      titleEl.className = 'ctx-subcard-title';
      titleEl.innerHTML = `${chevronSvg}<span>Chunk #${idx + 1}</span>`;

      const rightEl = document.createElement('div');
      rightEl.className = 'ctx-subcard-right';

      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'genai-ctx-icon-btn';
      deleteBtn.title = 'Delete this chunk';
      deleteBtn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width: 12px; height: 12px;"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>';
      deleteBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const currentSession = appState.currentChat;
        if (!currentSession) return;
        currentSession.summaryChunks = (currentSession.summaryChunks || []).filter(c => c.id !== chunk.id);
        await chatStore.saveSession(currentSession);
        showToast('Summary chunk deleted.', 'info');
        await updateContextIndicator(false, true);
        populateContextDetailsModal(currentSession);
      });

      rightEl.appendChild(deleteBtn);
      header.appendChild(titleEl);
      header.appendChild(rightEl);

      const body = document.createElement('div');
      body.className = 'ctx-subcard-body';
      body.textContent = chunk.text;

      header.addEventListener('click', () => {
        card.classList.toggle('is-open');
      });

      card.appendChild(header);
      card.appendChild(body);
      container.appendChild(card);
    });
  };
  renderSummaryChunksInto(document.getElementById('summary-chunks-list'));
  renderSummaryChunksInto(document.getElementById('ctx-tab-summary-chunks-list'));

  // 7. Populate history messages list (shared helper for Overview accordion & Chat History tab)
  const renderHistoryInto = (container) => {
    if (!container) return;
    container.innerHTML = '';
    if (!breakdown.historyItems || breakdown.historyItems.length === 0) {
      container.innerHTML = '<div class="genai-ctx-empty">No chat messages yet.</div>';
      return;
    }
    let shownSummaryNotice = false;
    const hasSummaryChunks = breakdown.summaryChunks && breakdown.summaryChunks.length > 0;

    breakdown.historyItems.forEach((item, index) => {
      if (hasSummaryChunks && !item.isPinned && !shownSummaryNotice) {
        shownSummaryNotice = true;
        const noticeEl = document.createElement('div');
        noticeEl.className = 'ctx-summary-notice';
        noticeEl.textContent = `Earlier messages are summarized in Auto Summary (${breakdown.summaryChunks.length} chunk${breakdown.summaryChunks.length === 1 ? '' : 's'})`;
        container.appendChild(noticeEl);
      }

      const itemEl = document.createElement('div');
      itemEl.className = `genai-ctx-history-item role-${item.role}${item.inWindow ? '' : ' is-excluded'}`;

      const msgNumber = item.index ?? (index + 1);
      const tokensHtml = item.inWindow
        ? `<span class="context-history-item-tokens">${item.tokens.toLocaleString()} tokens</span>`
        : `<span class="context-history-item-tokens"><span class="context-history-excluded-label">(excluded from context)</span><span class="context-history-excluded-tokens">${item.tokens.toLocaleString()} tokens</span></span>`;

      itemEl.innerHTML = `
        <div class="genai-ctx-history-head">
          <span>#${msgNumber} · ${escapeHtml(String(item.role || '').toUpperCase())}</span>
          ${tokensHtml}
        </div>
        <div class="genai-ctx-history-body">${escapeHtml(item.text)}</div>
      `;
      container.appendChild(itemEl);
    });
  };
  renderHistoryInto(contentDetailsHistory);
  renderHistoryInto(document.getElementById('ctx-tab-history-list'));

  // 8. Populate Lorebooks list (Max potential budget — both Overview accordion & Lorebooks tab)
  const contentDetailsLorebooks = document.getElementById('content-details-lorebooks');
  const tabLorebooksList = document.getElementById('ctx-tab-lorebooks-list');
  const badgeDetailsLorebooks = document.getElementById('badge-details-lorebooks');

  if (contentDetailsLorebooks || tabLorebooksList || badgeDetailsLorebooks) {
    const activeSessionId = session.id || 'default';
    let activeState = {};
    try {
      const savedState = await idbGet(`llmchat_active_lorebooks_${activeSessionId}`);
      if (savedState) activeState = JSON.parse(savedState);
    } catch (e) {
      console.warn('Failed to get active lorebooks for context modal', e);
    }

    const allBooks = typeof lorebookStore !== 'undefined' ? lorebookStore.getAll() : [];
    const activeBooks = allBooks.filter(b => activeState[b.id]);

    let totalMaxTokens = 0;
    const bookMeta = activeBooks.map(book => {
      let bookMaxTokens = 0;
      if (book.entries) {
        book.entries.forEach(entry => {
          if (!entry.enabled) return;
          const text = entry.content || '';
          bookMaxTokens += Math.ceil(text.length / (/[а-яА-ЯёЁ]/.test(text) ? 2.3 : 3.3));
        });
      }
      totalMaxTokens += bookMaxTokens;
      return { book, bookMaxTokens };
    });

    const renderLorebooksInto = (container) => {
      if (!container) return;
      container.innerHTML = '';
      if (bookMeta.length === 0) {
        container.innerHTML = '<div class="genai-ctx-empty">No active Lorebooks.</div>';
        return;
      }
      bookMeta.forEach(({ book, bookMaxTokens }) => {
        const card = document.createElement('div');
        card.className = 'ctx-subcard';

        const header = document.createElement('div');
        header.className = 'ctx-subcard-header';

        const titleEl = document.createElement('span');
        titleEl.className = 'ctx-subcard-title';
        titleEl.innerHTML = `${chevronSvg}<span>${escapeHtml(book.name)}</span>`;

        const rightEl = document.createElement('div');
        rightEl.className = 'ctx-subcard-right';

        const badgeEl = document.createElement('span');
        badgeEl.className = 'genai-ctx-token-pill';
        badgeEl.textContent = `~${bookMaxTokens.toLocaleString()} max tokens`;

        rightEl.appendChild(badgeEl);
        header.appendChild(titleEl);
        header.appendChild(rightEl);

        const body = document.createElement('div');
        body.className = 'ctx-subcard-body';
        body.textContent = `${book.entries?.length || 0} entries loaded.`;

        header.addEventListener('click', () => {
          card.classList.toggle('is-open');
        });

        card.appendChild(header);
        card.appendChild(body);
        container.appendChild(card);
      });
    };

    renderLorebooksInto(contentDetailsLorebooks);
    renderLorebooksInto(tabLorebooksList);

    const loreLabel = activeBooks.length === 0 ? '0 max tokens' : `~${totalMaxTokens.toLocaleString()} max tokens`;
    if (badgeDetailsLorebooks) badgeDetailsLorebooks.textContent = loreLabel;
    setText('char-tab-badge-lorebooks', loreLabel);
    setText('char-ctx-nav-lorebooks', formatCompactTokens(totalMaxTokens));
  }
}

window.updateContextIndicator = updateContextIndicator;


