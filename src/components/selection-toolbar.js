/* ════════════════════════════════════════════════════════════════════
   Selection Floating Toolbar & Morphing Translation Card
   Handles text selection in Character Chat (#chat-messages) and GenAI (#genai-messages).
   Translates instantaneously on CPU via Firefox Translations (Bergamot WASM).
   ════════════════════════════════════════════════════════════════════ */

import { translationService } from '../services/translation-service.js';
import { setGenAIReplyQuote, openGenAIPanel } from './genai-panel.js';
import { resolveChatUserName } from './chat.js';
import { appState } from '../state.js';
import { chatStore } from '../services/chat-store.js';
import { escapeHtml } from '../utils/helpers.js';

let toolbarEl = null;
let actionsRowEl = null;
let btnReplyEl = null;
let btnTranslateEl = null;
let btnQuoteGenaiEl = null;
let translateTextEl = null;
let loadingDotsEl = null;
let resultCardEl = null;
let resultBadgeEl = null;
let resultContentEl = null;
let btnCopyEl = null;
let btnCloseEl = null;

let currentSelectedText = '';
let currentTargetContainer = null; // 'chat' or 'genai'
let currentQuoteMeta = null;
let isTranslating = false;
let isResultShown = false;
let lastTranslatedText = '';
let stateToken = 0;
let hideTimer = null;
let morphCleanupTimer = null;
let activeMorphCleanup = null;

const PILL_HEIGHT = 38; // 36px inner row + 2px border
const LOADING_PILL_WIDTH = 56;
const CARD_MIN_WIDTH = 200;
const CARD_MAX_WIDTH = 380;
const VIEWPORT_MARGIN = 12;

export function initSelectionToolbar() {
  toolbarEl = document.getElementById('floating-selection-toolbar');
  if (!toolbarEl) return;

  actionsRowEl = toolbarEl.querySelector('.toolbar-actions-row');
  btnReplyEl = document.getElementById('btn-selection-reply');
  btnTranslateEl = document.getElementById('btn-selection-translate');
  btnQuoteGenaiEl = document.getElementById('btn-selection-quote-genai');
  translateTextEl = btnTranslateEl?.querySelector('.btn-translate-text');
  loadingDotsEl = btnTranslateEl?.querySelector('.morph-loading-dots');

  resultCardEl = document.getElementById('selection-translation-result');
  resultBadgeEl = document.getElementById('translation-card-badge');
  resultContentEl = document.getElementById('translation-card-content');
  btnCopyEl = document.getElementById('btn-copy-translation');
  btnCloseEl = document.getElementById('btn-close-translation');

  const chatContainer = document.getElementById('chat-messages');
  const genaiContainer = document.getElementById('genai-messages');

  function cancelPendingAnimations() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (morphCleanupTimer) {
      clearTimeout(morphCleanupTimer);
      morphCleanupTimer = null;
    }
    if (activeMorphCleanup) {
      activeMorphCleanup();
      activeMorphCleanup = null;
    }
  }

  function clampLeftForWidth(desiredLeft, boxWidth) {
    const half = boxWidth / 2;
    const minLeft = VIEWPORT_MARGIN + half;
    const maxLeft = Math.max(minLeft, window.innerWidth - VIEWPORT_MARGIN - half);
    return Math.round(Math.max(minLeft, Math.min(maxLeft, desiredLeft)));
  }

  function clampTopForHeight(desiredTop, boxHeight) {
    const maxTop = Math.max(VIEWPORT_MARGIN, window.innerHeight - VIEWPORT_MARGIN - boxHeight);
    return Math.round(Math.max(VIEWPORT_MARGIN, Math.min(maxTop, desiredTop)));
  }

  /**
   * Measure natural pill dimensions for current visible action buttons.
   */
  function measurePillSize() {
    if (!actionsRowEl) return { width: 96, height: PILL_HEIGHT };
    const prevPos = actionsRowEl.style.position;
    const prevWidth = actionsRowEl.style.width;
    const prevTransform = actionsRowEl.style.transform;
    const prevVis = actionsRowEl.style.visibility;
    actionsRowEl.style.position = 'static';
    actionsRowEl.style.width = 'max-content';
    actionsRowEl.style.transform = 'none';
    actionsRowEl.style.visibility = 'hidden';

    const w = Math.ceil(actionsRowEl.offsetWidth) + 2; // +2px for 1px borders
    const h = Math.max(PILL_HEIGHT, Math.ceil(actionsRowEl.offsetHeight) + 2);

    actionsRowEl.style.position = prevPos;
    actionsRowEl.style.width = prevWidth;
    actionsRowEl.style.transform = prevTransform;
    actionsRowEl.style.visibility = prevVis;
    return { width: w, height: h };
  }

  /**
   * Measure natural expanded card dimensions off-flow without causing flicker or text squish.
   */
  function measureResultCardSize() {
    const maxW = Math.min(CARD_MAX_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2);
    const minW = Math.min(CARD_MIN_WIDTH, maxW);

    if (!resultCardEl) return { width: minW, height: 100 };

    const wasHidden = resultCardEl.classList.contains('hidden');
    resultCardEl.classList.remove('hidden');

    const prevTransition = resultCardEl.style.transition;
    const prevVis = resultCardEl.style.visibility;
    const prevPos = resultCardEl.style.position;
    const prevTransform = resultCardEl.style.transform;
    const prevWidth = resultCardEl.style.width;
    const prevMinW = resultCardEl.style.minWidth;
    const prevMaxW = resultCardEl.style.maxWidth;

    resultCardEl.style.transition = 'none';
    resultCardEl.style.visibility = 'hidden';
    resultCardEl.style.position = 'fixed';
    resultCardEl.style.transform = 'none';
    resultCardEl.style.width = 'max-content';
    resultCardEl.style.minWidth = `${minW}px`;
    resultCardEl.style.maxWidth = `${maxW}px`;
    void resultCardEl.offsetHeight;

    const rawW = Math.ceil(resultCardEl.offsetWidth);
    const targetWidth = Math.max(minW, Math.min(maxW, rawW + 2));

    // Measure height at exact final inner width so text wrapping matches 1:1
    resultCardEl.style.width = `${targetWidth - 2}px`;
    void resultCardEl.offsetHeight;
    const targetHeight = Math.ceil(resultCardEl.offsetHeight) + 2;

    resultCardEl.style.transition = prevTransition;
    resultCardEl.style.visibility = prevVis;
    resultCardEl.style.position = prevPos;
    resultCardEl.style.transform = prevTransform;
    resultCardEl.style.width = prevWidth;
    resultCardEl.style.minWidth = prevMinW;
    resultCardEl.style.maxWidth = prevMaxW;
    if (wasHidden) resultCardEl.classList.add('hidden');

    return { width: targetWidth, height: targetHeight };
  }

  /**
   * Synchronized concrete pixel morph (mirrors settings-panel.js & header capsule morphs).
   */
  function morphContainerTo({ width, height, left, top, onSettled }) {
    cancelPendingAnimations();

    // Capture exact live CSS-interpolated dimensions (unaffected by transform scale)
    const cs = getComputedStyle(toolbarEl);
    const startW = Math.round(parseFloat(cs.width)) || LOADING_PILL_WIDTH;
    const startH = Math.round(parseFloat(cs.height)) || PILL_HEIGHT;
    const startLeft = Math.round(parseFloat(cs.left)) || Math.round(toolbarEl.getBoundingClientRect().left + startW / 2);
    const startTop = Math.round(parseFloat(cs.top)) || Math.round(toolbarEl.getBoundingClientRect().top);

    // 1. Lock concrete starting values with transitions paused
    toolbarEl.style.transition = 'none';
    toolbarEl.style.width = `${startW}px`;
    toolbarEl.style.height = `${startH}px`;
    toolbarEl.style.left = `${startLeft}px`;
    toolbarEl.style.top = `${startTop}px`;
    void toolbarEl.offsetHeight; // force reflow

    // 2. Restore CSS transitions and animate to exact target pixels on next frame
    toolbarEl.style.transition = '';
    const tokenAtStart = stateToken;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      toolbarEl.removeEventListener('transitionend', onEnd);
      if (morphCleanupTimer) {
        clearTimeout(morphCleanupTimer);
        morphCleanupTimer = null;
      }
      if (activeMorphCleanup === finish) activeMorphCleanup = null;
      if (tokenAtStart === stateToken && onSettled) {
        onSettled();
      }
    };

    const onEnd = (e) => {
      if (e.target !== toolbarEl) return;
      if (e.propertyName !== 'width' && e.propertyName !== 'height') return;
      finish();
    };

    activeMorphCleanup = finish;
    toolbarEl.addEventListener('transitionend', onEnd);
    morphCleanupTimer = setTimeout(finish, 420);

    requestAnimationFrame(() => {
      if (tokenAtStart !== stateToken) return;
      toolbarEl.style.width = `${width}px`;
      toolbarEl.style.height = `${height}px`;
      if (left !== undefined) toolbarEl.style.left = `${left}px`;
      if (top !== undefined) toolbarEl.style.top = `${top}px`;
    });
  }

  function hideToolbar(immediate = false) {
    if (!toolbarEl || toolbarEl.classList.contains('hidden')) return;
    stateToken++;
    cancelPendingAnimations();

    if (immediate) {
      toolbarEl.classList.remove('is-visible');
      toolbarEl.classList.add('hidden');
      resetToolbarState();
      return;
    }

    toolbarEl.classList.remove('is-visible');
    const tokenAtHide = stateToken;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (tokenAtHide !== stateToken) return;
      toolbarEl.classList.add('hidden');
      resetToolbarState();
    }, 200);
  }

  function resetToolbarState() {
    isTranslating = false;
    isResultShown = false;
    currentSelectedText = '';
    currentTargetContainer = null;
    currentQuoteMeta = null;

    toolbarEl.classList.remove('is-translating', 'is-expanded-result', 'morph-settled');
    toolbarEl.style.transition = '';
    toolbarEl.style.width = '';
    toolbarEl.style.height = '';

    if (actionsRowEl) actionsRowEl.classList.remove('hidden');
    if (resultCardEl) {
      resultCardEl.classList.add('hidden');
      resultCardEl.style.width = '';
    }

    if (btnReplyEl) {
      btnReplyEl.classList.remove('fade-out-collapse');
      btnReplyEl.classList.remove('hidden');
    }

    if (btnQuoteGenaiEl) {
      btnQuoteGenaiEl.classList.remove('fade-out-collapse');
      btnQuoteGenaiEl.classList.remove('hidden');
    }

    if (translateTextEl) translateTextEl.classList.remove('hidden');
    if (loadingDotsEl) loadingDotsEl.classList.add('hidden');
    if (btnTranslateEl) btnTranslateEl.disabled = false;
  }

  function extractCharacterChatQuoteMeta(range) {
    const getEl = (node) =>
      node ? (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement) : null;

    const characterName = appState.currentCharacter?.name || 'Character';
    const session = appState.currentChat || chatStore.getCurrentSession();

    const startMsgEl = getEl(range.startContainer)?.closest('.message');
    const endMsgEl = getEl(range.endContainer)?.closest('.message');
    const ancestorEl = getEl(range.commonAncestorContainer);
    const msgEl = ancestorEl?.closest('.message') || startMsgEl || endMsgEl;

    if (startMsgEl && endMsgEl && startMsgEl !== endMsgEl) {
      return {
        source: 'character_chat',
        sourceDesc: `multiple messages in the character chat with ${characterName}`,
        sourceBadge: characterName
      };
    }

    if (!msgEl) {
      return {
        source: 'character_chat',
        sourceDesc: `the character chat with ${characterName}`,
        sourceBadge: characterName
      };
    }

    const msgId = msgEl.dataset.messageId || null;
    const allMsgs = Array.isArray(session?.messages) ? session.messages : [];
    const msgObj = msgId ? allMsgs.find(m => String(m.id) === String(msgId)) : null;

    const role = msgObj?.role || (msgEl.classList.contains('user') ? 'user' : 'assistant');
    const isBtw = Boolean(msgObj?.isBtw || msgEl.classList.contains('btw-message'));
    const isThinking = Boolean(
      ancestorEl?.closest('.thinking-inline') ||
      getEl(range.startContainer)?.closest('.thinking-inline')
    );

    let messageNumber = null;
    if (!isBtw && msgId && allMsgs.length > 0) {
      const chatMsgs = allMsgs.filter(m => m.role !== 'system' && !m.isBtw);
      const idx = chatMsgs.findIndex(m => String(m.id) === String(msgId));
      if (idx !== -1) {
        messageNumber = idx + 1;
      }
    }

    if (role === 'user') {
      const senderName = resolveChatUserName(session);
      if (isBtw) {
        return {
          source: 'character_chat',
          sourceDesc: `${senderName}'s /btw message in the character chat with ${characterName}`,
          sourceBadge: `${senderName} (/btw)`
        };
      }
      if (messageNumber !== null) {
        return {
          source: 'character_chat',
          sourceDesc: `${senderName}'s (user's) message #${messageNumber} in the character chat with ${characterName}`,
          sourceBadge: `${senderName} #${messageNumber}`
        };
      }
      return {
        source: 'character_chat',
        sourceDesc: `${senderName}'s (user's) message in the character chat with ${characterName}`,
        sourceBadge: senderName
      };
    }

    if (isBtw) {
      return {
        source: 'character_chat',
        sourceDesc: `a /btw response by ${characterName} in the character chat`,
        sourceBadge: `${characterName} (/btw)`
      };
    }
    if (isThinking) {
      if (messageNumber !== null) {
        return {
          source: 'character_chat',
          sourceDesc: `${characterName}'s thinking block in message #${messageNumber} of the character chat`,
          sourceBadge: `${characterName} #${messageNumber}`
        };
      }
      return {
        source: 'character_chat',
        sourceDesc: `${characterName}'s thinking block in the character chat`,
        sourceBadge: characterName
      };
    }
    if (messageNumber !== null) {
      return {
        source: 'character_chat',
        sourceDesc: `${characterName}'s message #${messageNumber} in the character chat`,
        sourceBadge: `${characterName} #${messageNumber}`
      };
    }
    return {
      source: 'character_chat',
      sourceDesc: `${characterName}'s message in the character chat`,
      sourceBadge: characterName
    };
  }

  function handleSelection() {
    // If user is currently looking at translated result or translating, do not close or reposition on selection changes inside result
    if (isTranslating || isResultShown) return;

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
      hideToolbar();
      return;
    }

    const text = selection.toString().trim();
    if (!text) {
      hideToolbar();
      return;
    }

    // Ignore selections inside inputs, textareas, or buttons
    const anchor = selection.anchorNode;
    if (anchor && anchor.nodeType === Node.ELEMENT_NODE) {
      if (anchor.closest('input, textarea, button, select, [contenteditable="true"]')) {
        hideToolbar();
        return;
      }
    } else if (anchor && anchor.parentElement) {
      if (anchor.parentElement.closest('input, textarea, button, select, [contenteditable="true"]')) {
        hideToolbar();
        return;
      }
    }

    // Check if selection is within #chat-messages or #genai-messages
    let target = null;
    const range = selection.getRangeAt(0);
    const containerNode = range.commonAncestorContainer;

    if (chatContainer && chatContainer.contains(containerNode)) {
      target = 'chat';
    } else if (genaiContainer && genaiContainer.contains(containerNode)) {
      target = 'genai';
    }

    if (!target) {
      hideToolbar();
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      hideToolbar();
      return;
    }

    const wasVisible = !toolbarEl.classList.contains('hidden') && toolbarEl.classList.contains('is-visible');
    stateToken++;
    cancelPendingAnimations();

    // Reset button states cleanly
    resetToolbarState();
    currentSelectedText = text;
    currentTargetContainer = target;
    currentQuoteMeta = target === 'chat' ? extractCharacterChatQuoteMeta(range) : null;

    // In GenAI: show Reply + Translate. In Character Chat: show Translate + Quote to GenAI.
    if (btnReplyEl) {
      btnReplyEl.classList.toggle('hidden', target !== 'genai');
    }
    if (btnQuoteGenaiEl) {
      btnQuoteGenaiEl.classList.toggle('hidden', target !== 'chat');
    }

    // Unhide so we can measure exact pill size at current button layout
    toolbarEl.classList.remove('hidden');
    const pillSize = measurePillSize();

    // Position toolbar above the selection
    let desiredTop = rect.top - pillSize.height - 8;
    let desiredLeft = rect.left + (rect.width / 2);

    if (desiredTop < VIEWPORT_MARGIN) {
      desiredTop = rect.bottom + 10;
    }

    const clampedLeft = clampLeftForWidth(desiredLeft, pillSize.width);
    const clampedTop = clampTopForHeight(desiredTop, pillSize.height);

    if (!wasVisible) {
      // Snap initial position & concrete pill size before entrance fade/scale
      toolbarEl.style.transition = 'none';
      toolbarEl.style.width = `${pillSize.width}px`;
      toolbarEl.style.height = `${pillSize.height}px`;
      toolbarEl.style.top = `${clampedTop}px`;
      toolbarEl.style.left = `${clampedLeft}px`;
      void toolbarEl.offsetHeight;
      toolbarEl.style.transition = '';

      const tokenAtShow = stateToken;
      requestAnimationFrame(() => {
        if (tokenAtShow !== stateToken) return;
        toolbarEl.classList.add('is-visible');
      });
    } else {
      // Smoothly glide & resize to new selection
      toolbarEl.style.width = `${pillSize.width}px`;
      toolbarEl.style.height = `${pillSize.height}px`;
      toolbarEl.style.top = `${clampedTop}px`;
      toolbarEl.style.left = `${clampedLeft}px`;
    }
  }

  // Reply Button Click (GenAI panel)
  if (btnReplyEl) {
    btnReplyEl.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (currentSelectedText && typeof setGenAIReplyQuote === 'function') {
        setGenAIReplyQuote(currentSelectedText);
        window.getSelection().removeAllRanges();
      }
      hideToolbar();
    });
  }

  // Quote to GenAI Button Click (Character Chat)
  if (btnQuoteGenaiEl) {
    btnQuoteGenaiEl.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      const selectedText = currentSelectedText;
      const quoteMeta = currentQuoteMeta;
      window.getSelection()?.removeAllRanges();
      hideToolbar();

      if (selectedText && typeof setGenAIReplyQuote === 'function') {
        const isGenAIOpen = document.body.classList.contains('genai-sidebar-open');
        if (!isGenAIOpen && typeof openGenAIPanel === 'function') {
          openGenAIPanel();
        }
        setGenAIReplyQuote(selectedText, quoteMeta);
      }
    });
  }

  // Translate Button Click (Morphing Animation)
  if (btnTranslateEl) {
    btnTranslateEl.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      if (isTranslating || !currentSelectedText) return;

      const reqToken = stateToken;
      isTranslating = true;
      btnTranslateEl.disabled = true;

      // 1. Smoothly fade out and collapse sibling buttons (Reply in GenAI, Quote to GenAI in Chat)
      if (btnReplyEl && !btnReplyEl.classList.contains('hidden')) {
        btnReplyEl.classList.add('fade-out-collapse');
      }
      if (btnQuoteGenaiEl && !btnQuoteGenaiEl.classList.contains('hidden')) {
        btnQuoteGenaiEl.classList.add('fade-out-collapse');
      }

      // 2. Morph the Translate pill smoothly into a compact 3-dot pulsing capsule
      toolbarEl.classList.add('is-translating');
      if (translateTextEl) translateTextEl.classList.add('hidden');
      if (loadingDotsEl) loadingDotsEl.classList.remove('hidden');

      const curLeft = parseFloat(toolbarEl.style.left) || (toolbarEl.getBoundingClientRect().left + toolbarEl.getBoundingClientRect().width / 2);
      const curTop = parseFloat(toolbarEl.style.top) || toolbarEl.getBoundingClientRect().top;
      morphContainerTo({
        width: LOADING_PILL_WIDTH,
        height: PILL_HEIGHT,
        left: clampLeftForWidth(curLeft, LOADING_PILL_WIDTH),
        top: curTop
      });

      const startTime = Date.now();
      const detectedDir = translationService.detectDirection(currentSelectedText);
      const isLoaded = translationService.isModelLoaded(detectedDir);

      try {
        const translationPromise = translationService.translate(currentSelectedText, detectedDir);
        const timeoutMs = isLoaded ? 15000 : 45000;
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => reject(new Error(isLoaded ? 'Translation timed out.' : 'Translation model initialization timed out.')), timeoutMs);
        });

        const result = await Promise.race([translationPromise, timeoutPromise]);

        // Ensure the compact loading-pill morph is visibly perceptible (min 240ms)
        const elapsed = Date.now() - startTime;
        if (elapsed < 240) {
          await new Promise(r => setTimeout(r, 240 - elapsed));
        }

        if (reqToken !== stateToken) return;
        renderTranslationResult(result.translation, result.direction);
      } catch (err) {
        console.error('[Translation Toolbar Error]', err);
        if (reqToken !== stateToken) return;
        renderTranslationResult(err.message || 'Translation failed', 'error');
      } finally {
        isTranslating = false;
      }
    });
  }

  function renderTranslationResult(translationText, direction) {
    isResultShown = true;
    lastTranslatedText = translationText;

    if (resultBadgeEl) {
      if (direction === 'ru-en') {
        resultBadgeEl.textContent = 'RU → EN';
      } else if (direction === 'error') {
        resultBadgeEl.textContent = 'ERROR';
      } else {
        resultBadgeEl.textContent = 'EN → RU';
      }
    }

    if (resultContentEl) {
      resultContentEl.textContent = translationText;
    }

    // Measure exact final card width & height before morphing
    const { width: targetWidth, height: targetHeight } = measureResultCardSize();

    // Lock inner card to its final inner width during morph so text NEVER squishes or re-wraps
    if (resultCardEl) {
      resultCardEl.classList.remove('hidden');
      resultCardEl.style.width = `${targetWidth - 2}px`;
    }

    // Keep expanded card comfortably within viewport bounds (animates smoothly with width/height)
    const liveRect = toolbarEl.getBoundingClientRect();
    const anchorLeft = parseFloat(toolbarEl.style.left) || Math.round(liveRect.left + liveRect.width / 2);
    const anchorTop = parseFloat(toolbarEl.style.top) || Math.round(liveRect.top);
    const targetLeft = clampLeftForWidth(anchorLeft, targetWidth);
    const targetTop = clampTopForHeight(anchorTop, targetHeight);

    toolbarEl.classList.remove('is-translating', 'morph-settled');
    toolbarEl.classList.add('is-expanded-result');

    morphContainerTo({
      width: targetWidth,
      height: targetHeight,
      left: targetLeft,
      top: targetTop,
      onSettled: () => {
        if (!isResultShown) return;
        toolbarEl.classList.add('morph-settled');
        if (resultCardEl) resultCardEl.style.width = '100%';
        toolbarEl.style.height = 'auto';
      }
    });
  }

  // Copy Translation Button
  if (btnCopyEl) {
    btnCopyEl.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!lastTranslatedText) return;
      try {
        await navigator.clipboard.writeText(lastTranslatedText);
        if (window.showToast) {
          window.showToast('Translation copied to clipboard!', 'success');
        }
      } catch (err) {
        console.error('Failed to copy translation:', err);
      }
    });
  }

  // Close Translation Button
  if (btnCloseEl) {
    btnCloseEl.addEventListener('click', (e) => {
      e.stopPropagation();
      hideToolbar();
      window.getSelection()?.removeAllRanges();
    });
  }

  // Listen for selection changes on document
  document.addEventListener('selectionchange', () => {
    requestAnimationFrame(handleSelection);
  });

  // Hide on container scroll (unless user is scrolling inside the translation result)
  if (chatContainer) {
    chatContainer.addEventListener('scroll', () => {
      if (!isResultShown) hideToolbar();
    }, { passive: true });
  }

  if (genaiContainer) {
    genaiContainer.addEventListener('scroll', () => {
      if (!isResultShown) hideToolbar();
    }, { passive: true });
  }

  // Hide on pointer click outside toolbar
  document.addEventListener('pointerdown', (e) => {
    if (!toolbarEl || toolbarEl.classList.contains('hidden')) return;
    if (toolbarEl.contains(e.target)) return;
    hideToolbar();
  });

  // Hide on Escape key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && toolbarEl && !toolbarEl.classList.contains('hidden')) {
      hideToolbar();
    }
  });
}
