/* ════════════════════════════════════════════════════════════════════
   Smooth Text-Reflow & Panel Transition FLIP Engine (Zero-DOM-Mutation)
   ────────────────────────────────────────────────────────────────────
   Eliminates harsh per-frame "Notepad window-resize" text teleportation
   AND end-of-animation line/scrollbar jumps when toggling GenAI
   fullscreen, split-screen creators, or left/right sidebars:
     • NEVER wraps or mutates real DOM text nodes (no `inline-block`
       kerning/hyphen/line-height drift, so `scrollHeight`, line breaks,
       and scrollbar thumb size are 100% bit-for-bit identical before,
       during, and after animation).
     • Measures exact native glyph rects before & after the single
       locked layout pass via `document.createRange()`, splitting cleanly
       at whitespace as well as hyphen/dash/slash break opportunities.
     • Glides visible words in a self-calibrated GPU `.reflow-word-layer`
       overlay while hiding only the underlying host text via transparent
       fill (preserving native bullets, inline `<code>` pills, and atomic
       widgets), plus isolated `.reflow-bubble-ghost` chrome morphing.
     • Locks `#main-content`'s active view at its resting width across
       fullscreen enter/exit so the character chat never squishes or
       loses scroll position while receding/emerging.
     • Supports seamless mid-flight rapid toggle reversals, exact CSS
       transitionend synchronization, and `prefers-reduced-motion`.
   ════════════════════════════════════════════════════════════════════ */

const MAX_WORD_TOKENS = 420;
const MOVE_EPS_PX = 0.5;
const WIDTH_CHANGE_EPS_PX = 2;

// Splits non-whitespace runs while allowing breaks after hyphens/dashes/slashes
// (matches native browser wrapping for e.g. "что-то", "какой-нибудь", "a/b/c")
const WORD_TOKEN_RE = /[^\s\-\u2013\u2014/]+(?:[\-\u2013\u2014/]+)?|[\-\u2013\u2014/]+/g;

const ACTIVE_SESSIONS = new WeakMap();
let mainWidthLockTimer = null;
let mainWidthLockGen = 0;

// Elements that glide as whole atomic units in Layer 1 (never split internally)
const ATOMIC_WIDGET_SELECTOR = [
  '.genai-msg-avatar',
  '.message-avatar',
  '.genai-msg-footer-row',
  '.message-meta',
  '.swipe-greetings',
  '.msg-swipe-controls',
  '.genai-msg-swipe-controls',
  '.thinking-inline-header',
  '.thinking-toggle-header',
  '.thinking-preview-header',
  '.genai-inline-tool',
  '.genai-tool-chip',
  '.chat-knowledge-tools',
  '.dice-roll-banner',
  '.genai-code-block',
  'pre',
  '.genai-table-container',
  'table',
  '.generated-image-container',
  '.genai-image-container',
  'img',
  'video',
  'canvas',
  'svg',
  'hr',
  'button',
  'input',
  'textarea',
  'select',
  '.katex-display',
  '.katex',
  '.genai-empty-medallion',
  '.genai-suggest-ideas-btn',
  '.genai-idea-card',
  '.genai-ideas-error',
  '.genai-branch-marker',
  '.chat-branch-marker',
  '.btw-badge',
  '.genai-task-checkbox',
].join(',');

// Wide atomic blocks that benefit from right-edge clip-path unroll when expanding
const CLIP_EXPAND_SELECTOR = [
  '.genai-code-block',
  'pre',
  '.genai-table-container',
  'table',
  '.genai-collapsed-step-card',
  'hr',
].join(',');

// Bubble chrome elements whose background/border morphs via `.reflow-bubble-ghost`
const BUBBLE_BOX_SELECTOR = [
  '.genai-msg-bubble:not(.is-multistep-live)',
  '.genai-step-bubble',
  '.message-content',
].join(',');

// Structural containers carrying visual markers (bullets / blockquote bar)
const MARKER_CONTAINER_TAGS = new Set(['LI', 'BLOCKQUOTE']);

// Inline elements treated as atomic inline widgets (pills, code chips, sup/sub)
const INLINE_ATOMIC_TAGS = new Set(['CODE', 'KBD', 'SUP', 'SUB']);

// Prose block boundaries used for all-or-nothing budget gating
const PROSE_BLOCK_TAGS = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'DIV']);

// Top-level message / item rows inside scroll containers
const TOP_ITEM_SELECTOR = ':scope > .genai-msg, :scope > .message, :scope > .genai-empty-state, :scope > .empty-state, :scope > .genai-branch-marker, :scope > .chat-branch-marker, :scope > .btw-branch-group';

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getActiveMainScrollContainer() {
  const candidates = [
    { viewId: 'chat-view-container', scrollId: 'chat-messages' },
    { viewId: 'group-chat-view-container', scrollId: 'group-chat-messages' },
  ];
  for (const c of candidates) {
    const view = document.getElementById(c.viewId);
    const scroll = document.getElementById(c.scrollId);
    if (!view || !scroll) continue;
    if (view.classList.contains('hidden')) continue;
    const cs = getComputedStyle(view);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    return scroll;
  }
  return null;
}

function getAppLayoutMetrics() {
  const appEl = document.getElementById('app');
  if (!appEl) {
    return { appInnerW: window.innerWidth - 24, gap: 12, sidebarW: 280, rightW: 320 };
  }
  const appCs = getComputedStyle(appEl);
  const padL = parseFloat(appCs.paddingLeft) || 12;
  const padR = parseFloat(appCs.paddingRight) || 12;
  const appRectW = appEl.getBoundingClientRect?.().width;
  const appOuterW = (appRectW && appRectW > 0) ? appRectW : appEl.clientWidth;
  const appInnerW = Math.max(0, appOuterW - padL - padR);
  const gap = parseFloat(appCs.columnGap || appCs.gap) || 12;
  const rootCs = getComputedStyle(document.documentElement);
  // Always read CSS layout width (never getBoundingClientRect() on #sidebar, which is scaled 0.94 in fullscreen!)
  const sidebarW = parseFloat(rootCs.getPropertyValue('--sidebar-width')) || 280;
  return { appInnerW, gap, sidebarW, rightW: 320 };
}

function getHorizontalBorderWidth(el) {
  if (!el) return 0;
  const cs = getComputedStyle(el);
  return (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
}

/**
 * Computes exact final border-box inner width (including scrollbar gutter) of `#genai-messages`
 * based on the current body classes (without waiting for `#genai-sidebar` CSS transitions).
 */
export function computeGenAITargetInnerWidth() {
  const body = document.body;
  const genaiSidebar = document.getElementById('genai-sidebar');
  const { appInnerW, rightW } = getAppLayoutMetrics();
  const borderH = getHorizontalBorderWidth(genaiSidebar) || 2;

  let targetOuterW = rightW;
  const isSplit =
    body.classList.contains('genai-char-creation-active') ||
    body.classList.contains('genai-skill-creator-active');

  if (isSplit) {
    targetOuterW = Math.max(0, window.innerWidth * 0.5 - 18);
  } else if (body.classList.contains('genai-fullscreen')) {
    targetOuterW = appInnerW;
  } else {
    targetOuterW = rightW;
  }

  return Math.max(0, Math.round((targetOuterW - borderH) * 100) / 100);
}

/**
 * Computes exact final border-box inner width of `#main-content` (for non-fullscreen states)
 * based on the current body classes (left sidebar collapsed, right sidebar open).
 */
export function computeMainTargetInnerWidth() {
  const body = document.body;
  const mainEl = document.getElementById('main-content');
  const { appInnerW, gap, sidebarW, rightW } = getAppLayoutMetrics();
  const borderH = getHorizontalBorderWidth(mainEl) || 2;

  const isLeftCollapsed =
    body.classList.contains('sidebar-collapsed') ||
    !!document.getElementById('sidebar')?.classList.contains('collapsed');

  const isRightOpen =
    body.classList.contains('genai-sidebar-open') ||
    body.classList.contains('ai-sidebar-open');

  const leftContrib = isLeftCollapsed ? 0 : (sidebarW + gap);
  const rightContrib = isRightOpen ? (rightW + gap) : 0;
  const targetOuterW = Math.max(0, appInnerW - leftContrib - rightContrib);

  return Math.max(0, Math.round((targetOuterW - borderH) * 100) / 100);
}

function parseColorAlpha(colorStr) {
  if (!colorStr || colorStr === 'transparent') return 0;
  const rgba = colorStr.match(/rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)/i);
  if (rgba) return parseFloat(rgba[1]);
  if (/^rgb\(/i.test(colorStr)) return 1;
  return 1;
}

function captureBubbleVisualStyle(el) {
  const cs = getComputedStyle(el);
  const bg = cs.backgroundColor || 'rgba(0, 0, 0, 0)';
  const bw = parseFloat(cs.borderTopWidth) || 0;
  const hasBorder = bw > 0 && cs.borderTopStyle !== 'none';
  const borderColor = hasBorder ? cs.borderTopColor : 'rgba(255, 255, 255, 0)';
  const borderRadius = cs.borderRadius || '0px';
  const boxShadow = cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow : 'none';
  const bgAlpha = parseColorAlpha(bg);
  const borderAlpha = hasBorder ? parseColorAlpha(borderColor) : 0;
  const isTransparent = bgAlpha < 0.005 && borderAlpha < 0.005 && boxShadow === 'none';
  return {
    backgroundColor: bg,
    borderColor,
    borderRadius,
    boxShadow,
    isTransparent,
  };
}

function captureTextVisualStyle(el) {
  const cs = getComputedStyle(el);
  const fontSize = parseFloat(cs.fontSize) || 14;
  const bbw = parseFloat(cs.borderBottomWidth) || 0;
  const hasUnderlineBorder = el.tagName === 'A' && bbw > 0 && cs.borderBottomStyle !== 'none';
  return {
    fontFamily: cs.fontFamily || 'inherit',
    fontSize: cs.fontSize || '14px',
    fontSizeNum: fontSize,
    fontWeight: cs.fontWeight || '400',
    fontStyle: cs.fontStyle || 'normal',
    letterSpacing: cs.letterSpacing || 'normal',
    textTransform: cs.textTransform || 'none',
    color: cs.color || '#e2e8f0',
    textDecorationLine: cs.textDecorationLine || 'none',
    textDecorationColor: cs.textDecorationColor || cs.color || 'currentColor',
    textDecorationStyle: cs.textDecorationStyle || 'solid',
    borderBottom: hasUnderlineBorder ? `${cs.borderBottomWidth} ${cs.borderBottomStyle} ${cs.borderBottomColor}` : 'none',
    textShadow: cs.textShadow && cs.textShadow !== 'none' ? cs.textShadow : 'none',
    opacity: cs.opacity || '1',
    styleKey: `${cs.fontFamily}|${cs.fontSize}|${cs.fontWeight}|${cs.fontStyle}|${cs.letterSpacing}`,
  };
}

function cloneRect(r) {
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

function hasNonZeroRect(r) {
  return r && (r.width > 0.25 || r.height > 0.25);
}

/**
 * Splits a text string into token slices `{ startOffset, endOffset, text }`
 * matching native whitespace + hyphen/dash/slash break opportunities.
 * Pure function (no DOM mutation).
 */
export function scanWordTokens(value) {
  if (!value || !/\S/.test(value)) return [];
  const out = [];
  WORD_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = WORD_TOKEN_RE.exec(value)) !== null) {
    out.push({
      startOffset: m.index,
      endOffset: m.index + m[0].length,
      text: m[0],
    });
  }
  return out;
}

/**
 * Measures a single Range slice `[startOffset, endOffset]` on `textNode`.
 * If an unbroken long token wraps onto multiple lines, splits it into single-line
 * sub-slices via binary search so every flyable word stays single-line.
 */
function measureRangeTokenRect(range, textNode, startOffset, endOffset) {
  range.setStart(textNode, startOffset);
  range.setEnd(textNode, endOffset);
  const rects = range.getClientRects ? range.getClientRects() : null;
  if (rects && rects.length === 1) {
    return { single: true, rect: cloneRect(rects[0]) };
  }
  if (rects && rects.length > 1) {
    return { single: false, rect: cloneRect(range.getBoundingClientRect()) };
  }
  return { single: true, rect: cloneRect(range.getBoundingClientRect()) };
}

function splitMultiLineToken(range, textNode, startOffset, endOffset, value) {
  const result = [];
  let cur = startOffset;
  while (cur < endOffset) {
    const check = measureRangeTokenRect(range, textNode, cur, endOffset);
    if (check.single || endOffset - cur <= 1) {
      result.push({
        textNode,
        startOffset: cur,
        endOffset,
        text: value.slice(cur, endOffset),
        rect: check.rect,
      });
      break;
    }
    // Binary search for longest single-line prefix starting at `cur`
    let lo = cur + 1;
    let hi = endOffset - 1;
    let best = cur + 1;
    let bestRect = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const probe = measureRangeTokenRect(range, textNode, cur, mid);
      if (probe.single) {
        best = mid;
        bestRect = probe.rect;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (!bestRect) {
      bestRect = measureRangeTokenRect(range, textNode, cur, best).rect;
    }
    result.push({
      textNode,
      startOffset: cur,
      endOffset: best,
      text: value.slice(cur, best),
      rect: bestRect,
    });
    cur = best;
  }
  return result;
}

function clearScrollContainerLock(scrollEl) {
  if (!scrollEl) return;
  scrollEl.style.removeProperty('width');
  scrollEl.style.removeProperty('min-width');
  scrollEl.style.removeProperty('max-width');
  scrollEl.style.removeProperty('align-self');
  scrollEl.style.removeProperty('padding-left');
  scrollEl.style.removeProperty('padding-right');
}

function finishSession(scrollEl, { captureLive = false } = {}) {
  const session = ACTIVE_SESSIONS.get(scrollEl);
  if (!session) return null;

  if (session.finishTimer) {
    clearTimeout(session.finishTimer);
    session.finishTimer = null;
  }
  if (session.cleanupTransitionListener) {
    session.cleanupTransitionListener();
    session.cleanupTransitionListener = null;
  }

  // Capture live visual state before cancelling if we're interrupting mid-flight
  let liveSnapshot = null;
  if (captureLive) {
    const elementRects = new Map();
    const bubbleStates = new Map();
    const wordRects = new WeakMap();
    const wasAtBottom = (scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight) <= 36;
    const prevAnchorEl = session.anchorEl && session.anchorEl.isConnected ? session.anchorEl : null;
    const prevAnchorTop = prevAnchorEl ? prevAnchorEl.getBoundingClientRect().top : 0;

    for (const el of session.animatedElements) {
      if (el && el.isConnected) {
        const r = el.getBoundingClientRect();
        if (hasNonZeroRect(r)) elementRects.set(el, cloneRect(r));
      }
    }
    for (const entry of session.ghostEntries) {
      if (entry.bubbleEl && entry.bubbleEl.isConnected && entry.ghostEl && entry.ghostEl.isConnected) {
        const r = entry.ghostEl.getBoundingClientRect();
        if (hasNonZeroRect(r)) {
          bubbleStates.set(entry.bubbleEl, {
            rect: cloneRect(r),
            style: captureBubbleVisualStyle(entry.ghostEl),
          });
        }
      }
    }
    for (const entry of session.flyEntries) {
      if (entry.textNode && entry.flyEl && entry.flyEl.isConnected) {
        const r = entry.flyEl.getBoundingClientRect();
        if (hasNonZeroRect(r)) {
          let byOffset = wordRects.get(entry.textNode);
          if (!byOffset) {
            byOffset = new Map();
            wordRects.set(entry.textNode, byOffset);
          }
          // Compensate calibrated glyph offset so live rect matches native Range rect
          byOffset.set(entry.startOffset, {
            left: r.left + (entry.calibX || 0),
            top: r.top + (entry.calibY || 0),
            right: r.right + (entry.calibX || 0),
            bottom: r.bottom + (entry.calibY || 0),
            width: r.width,
            height: r.height,
          });
        }
      }
    }
    liveSnapshot = { elementRects, bubbleStates, wordRects, wasAtBottom, anchorEl: prevAnchorEl, anchorStartTop: prevAnchorTop };
  }

  // Cancel all running WAAPI animations
  for (const anim of session.animations) {
    try { anim.cancel(); } catch { /* ignore */ }
  }
  session.animations.length = 0;

  // Restore real prose text & atomic shields instantaneously (pixel-for-pixel handoff!)
  for (const el of session.textHostEls) {
    if (el && el.isConnected) {
      el.classList.remove('is-reflow-text-host');
      el.style.removeProperty('--reflow-marker-color');
    }
  }
  for (const el of session.atomicShieldEls) {
    if (el && el.isConnected) {
      el.classList.remove('is-reflow-atomic-visible', 'is-reflow-inline-hidden');
      el.style.removeProperty('--reflow-fg-color');
    }
  }

  // Restore real bubbles while `.is-text-reflowing` (transition: none !important) is still active
  for (const entry of session.ghostEntries) {
    if (entry.bubbleEl && entry.bubbleEl.isConnected) {
      entry.bubbleEl.classList.remove('is-reflow-host-bubble');
    }
  }

  if (session.wordLayer && session.wordLayer.parentNode) {
    session.wordLayer.remove();
  }
  if (session.ghostLayer && session.ghostLayer.parentNode) {
    session.ghostLayer.remove();
  }

  clearScrollContainerLock(scrollEl);
  scrollEl.classList.remove('is-reflow-no-scroll');

  // CRITICAL: Commit restored real bubble/text/link styles synchronously WHILE
  // `.is-text-reflowing` (`transition: none !important`) is still active, so
  // Chromium never triggers a 0.3s-0.4s fade-in transition from transparent -> visible!
  if (!captureLive && scrollEl.isConnected) {
    void scrollEl.offsetHeight;
  }

  ACTIVE_SESSIONS.delete(scrollEl);

  if (!captureLive) {
    // Wait two frames so at least one paint commits the restored styles before re-enabling CSS transitions
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (!ACTIVE_SESSIONS.has(scrollEl)) {
          scrollEl.classList.remove('is-text-reflowing');
        }
      });
    });
  }

  return liveSnapshot;
}

function isHiddenElement(el) {
  if (!el || el.nodeType !== 1) return true;
  if (el.classList.contains('hidden')) return true;
  if (el.classList.contains('reflow-ghost-layer') || el.classList.contains('reflow-word-layer')) return true;
  const cs = getComputedStyle(el);
  if (cs.display === 'none' || cs.visibility === 'hidden') return true;
  return false;
}

function shouldSkipTextParent(parentEl) {
  if (!parentEl || parentEl.nodeType !== 1) return true;
  const cs = getComputedStyle(parentEl);
  const d = cs.display || '';
  if (d === 'flex' || d === 'inline-flex' || d === 'grid' || d === 'inline-grid') return true;
  if (cs.whiteSpace === 'nowrap' || cs.whiteSpace === 'pre') return true;
  return false;
}

/**
 * Walks a top-level item (message / empty-state / marker) WITHOUT mutating the DOM,
 * collecting:
 *  - bubble boxes (for `.reflow-bubble-ghost`)
 *  - structural marker ancestors (`<li>`, `<blockquote>`)
 *  - atomic widgets (avatars, footers, headers, code blocks, tables, images, badges, inline `<code>`)
 *  - word ranges `{ textNode, startOffset, endOffset, text, parentEl, startRect, startFontSize }`
 *    measured directly via `document.createRange()`.
 */
function collectItemElements(itemEl, ctx, range, liveWordRects) {
  const isGeneratingItem = itemEl.classList.contains('generating') || itemEl.classList.contains('pending-flight');
  const isEditingItem = itemEl.classList.contains('is-editing');
  const parentStyleCache = ctx.parentStyleCache;

  function getCachedStartStyle(el) {
    let s = parentStyleCache.get(el);
    if (!s) {
      s = captureTextVisualStyle(el);
      parentStyleCache.set(el, s);
    }
    return s;
  }

  function walk(node, ancestor, allowWordSplit, inGeneratingActive, insideTextHost) {
    if (!node) return;

    if (node.nodeType === 3) {
      if (!allowWordSplit || inGeneratingActive) return;
      const val = node.nodeValue;
      if (!val || !/\S/.test(val)) return;
      const parentEl = node.parentElement;
      if (!parentEl || shouldSkipTextParent(parentEl)) return;

      const slices = scanWordTokens(val);
      if (slices.length === 0) return;

      const startStyle = getCachedStartStyle(parentEl);
      const liveOffsets = liveWordRects?.get(node);
      let addedAny = false;

      for (let i = 0; i < slices.length; i++) {
        const sl = slices[i];
        const liveRect = liveOffsets?.get(sl.startOffset);
        if (liveRect) {
          ctx.wordTokens.push({
            textNode: node,
            startOffset: sl.startOffset,
            endOffset: sl.endOffset,
            text: sl.text,
            parentEl,
            startRect: liveRect,
            startFontSize: startStyle.fontSizeNum,
          });
          ctx.wordCount++;
          addedAny = true;
          continue;
        }

        const measured = measureRangeTokenRect(range, node, sl.startOffset, sl.endOffset);
        if (measured.single) {
          if (hasNonZeroRect(measured.rect)) {
            ctx.wordTokens.push({
              textNode: node,
              startOffset: sl.startOffset,
              endOffset: sl.endOffset,
              text: sl.text,
              parentEl,
              startRect: measured.rect,
              startFontSize: startStyle.fontSizeNum,
            });
            ctx.wordCount++;
            addedAny = true;
          }
        } else {
          // Rare unbroken multi-line string: split cleanly into single-line fragments
          const parts = splitMultiLineToken(range, node, sl.startOffset, sl.endOffset, val);
          for (let j = 0; j < parts.length; j++) {
            const pt = parts[j];
            if (hasNonZeroRect(pt.rect)) {
              ctx.wordTokens.push({
                textNode: pt.textNode,
                startOffset: pt.startOffset,
                endOffset: pt.endOffset,
                text: pt.text,
                parentEl,
                startRect: pt.rect,
                startFontSize: startStyle.fontSizeNum,
              });
              ctx.wordCount++;
              addedAny = true;
            }
          }
        }
      }

      if (addedAny) {
        ctx.textHostEls.add(parentEl);
      }
      return;
    }

    if (node.nodeType !== 1) return;
    if (isHiddenElement(node)) return;

    // Skip collapsed thinking content entirely
    if (node.classList.contains('thinking-inline-content')) {
      const thinkingRoot = node.closest('.thinking-inline');
      if (thinkingRoot && !thinkingRoot.classList.contains('thinking-expanded')) {
        return;
      }
    }

    // Track whether we entered a live streaming step bubble vs a frozen completed step bubble
    let nextInGenActive = inGeneratingActive;
    if (node.classList.contains('genai-step-bubble')) {
      nextInGenActive = node.classList.contains('is-step-active') && isGeneratingItem;
    } else if (isGeneratingItem && node.classList.contains('genai-msg-bubble') && !node.classList.contains('is-multistep-live')) {
      nextInGenActive = true;
    } else if (isGeneratingItem && node.classList.contains('message-content')) {
      nextInGenActive = true;
    }

    // Bubble chrome box -> animated via ghost layer; still recurse into its contents
    if (node.matches(BUBBLE_BOX_SELECTOR)) {
      ctx.bubbles.push({ el: node });
      if (isEditingItem || nextInGenActive) {
        const inner = node.firstElementChild;
        if (inner && !isHiddenElement(inner)) {
          ctx.atomicItems.push({ el: inner, ancestor, clipExpand: false, needsShield: false });
        }
        return;
      }
    }

    // Atomic widgets -> glide as whole unit in Layer 1, shielded from any ancestor text-host fill
    if (node.matches(ATOMIC_WIDGET_SELECTOR)) {
      ctx.atomicItems.push({
        el: node,
        ancestor,
        clipExpand: node.matches(CLIP_EXPAND_SELECTOR),
        needsShield: insideTextHost,
        shieldColor: insideTextHost ? (getComputedStyle(node).color || '#e2e8f0') : null,
      });
      return;
    }

    // Short single-line inline code / kbd / sup / sub -> cloned into Layer 2 without mutating real DOM layout!
    if (INLINE_ATOMIC_TAGS.has(node.tagName)) {
      const textLen = (node.textContent || '').trim().length;
      const rects = node.getClientRects ? node.getClientRects() : null;
      if (textLen > 0 && textLen <= 28 && (!rects || rects.length <= 1)) {
        const startR = cloneRect(node.getBoundingClientRect());
        if (hasNonZeroRect(startR)) {
          ctx.inlineCloneItems.push({ el: node, startRect: startR });
        }
        return;
      }
      // Multi-line or long inline code: keep visible in Layer 1 as-is
      if (insideTextHost) {
        ctx.atomicShieldOnly.push({ el: node, color: getComputedStyle(node).color || '#e2e8f0' });
      }
      return;
    }

    // Structural marker container (<li>, <blockquote>) -> glides so bullet/bar follows smoothly
    let nextAncestor = ancestor;
    if (MARKER_CONTAINER_TAGS.has(node.tagName)) {
      const structEntry = { el: node, ancestor, effDx: 0, effDy: 0 };
      ctx.structuralItems.push(structEntry);
      nextAncestor = structEntry;
    }

    // All-or-nothing budget check at prose block boundaries so a paragraph is never half-hidden
    const tag = node.tagName;
    let blockAllowSplit = allowWordSplit;
    if (PROSE_BLOCK_TAGS.has(tag) && blockAllowSplit && ctx.wordCount >= MAX_WORD_TOKENS) {
      blockAllowSplit = false;
    }

    if (
      !blockAllowSplit &&
      (tag === 'P' || tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6')
    ) {
      ctx.atomicItems.push({
        el: node,
        ancestor: nextAncestor,
        clipExpand: false,
        needsShield: insideTextHost,
        shieldColor: insideTextHost ? (getComputedStyle(node).color || '#e2e8f0') : null,
      });
      return;
    }

    // Remember if this node itself might become a text host (if it owns direct non-empty text)
    let hasDirectText = false;
    if (blockAllowSplit && !nextInGenActive && !shouldSkipTextParent(node)) {
      for (let i = 0; i < node.childNodes.length; i++) {
        const ch = node.childNodes[i];
        if (ch.nodeType === 3 && ch.nodeValue && /\S/.test(ch.nodeValue)) {
          hasDirectText = true;
          break;
        }
      }
    }
    const childInsideTextHost = insideTextHost || hasDirectText;

    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      walk(children[i], nextAncestor, blockAllowSplit, nextInGenActive, childInsideTextHost);
    }
  }

  if (itemEl.matches('.genai-branch-marker, .chat-branch-marker')) {
    ctx.atomicItems.push({ el: itemEl, ancestor: null, clipExpand: false, needsShield: false });
    return;
  }

  const canSplitItem = !isEditingItem && ctx.wordCount < MAX_WORD_TOKENS;
  walk(itemEl, null, canSplitItem, false, false);
}

/**
 * Step 1 (BEFORE layout class mutation):
 * Captures scroll anchor, viewport-culled visible messages, bubble chrome styles,
 * and exact screen-space start rects via `document.createRange()` (ZERO DOM mutations!).
 */
function captureContainerBefore(scrollEl, prevLiveSnapshot) {
  if (!scrollEl || !scrollEl.isConnected) return null;
  const containerRect = scrollEl.getBoundingClientRect();
  if (!hasNonZeroRect(containerRect) || containerRect.width < 40) return null;

  const startBoxW = containerRect.width > 0 ? containerRect.width : scrollEl.offsetWidth;
  const startScrollTop = scrollEl.scrollTop;
  const startScrollHeight = scrollEl.scrollHeight;
  const startClientHeight = scrollEl.clientHeight;
  const wasAtBottom = prevLiveSnapshot
    ? prevLiveSnapshot.wasAtBottom
    : (startScrollHeight - startScrollTop - startClientHeight) <= 36;

  const topItems = Array.from(scrollEl.querySelectorAll(TOP_ITEM_SELECTOR));
  const viewTop = containerRect.top;
  const viewBottom = containerRect.bottom;
  const viewH = containerRect.height || 600;
  const viewAnchorY = viewTop + viewH * 0.35;

  // Extended vertical buffer so items entering view during narrow->wide expand also glide
  const bufTop = viewTop - Math.max(320, viewH * 1.25);
  const bufBottom = viewBottom + Math.max(320, viewH * 0.75);

  let anchorEl = null;
  let anchorStartTop = 0;
  let bestAnchorDist = Infinity;

  const tier0 = [];
  const tier1 = [];

  for (let i = 0; i < topItems.length; i++) {
    const item = topItems[i];
    if (isHiddenElement(item)) continue;
    const r = item.getBoundingClientRect();
    if (!hasNonZeroRect(r)) continue;

    if (r.bottom > viewTop + 10 && r.top < viewBottom - 10) {
      const dist = Math.abs(r.top - viewAnchorY);
      if (dist < bestAnchorDist) {
        bestAnchorDist = dist;
        anchorEl = item;
        anchorStartTop = r.top;
      }
    }

    if (r.bottom >= viewTop - 40 && r.top <= viewBottom + 40) {
      tier0.push(item);
    } else if (r.bottom >= bufTop && r.top <= bufBottom) {
      const centerDist = Math.abs(((r.top + r.bottom) * 0.5) - (viewTop + viewH * 0.5));
      tier1.push({ item, centerDist });
    }
  }

  tier1.sort((a, b) => a.centerDist - b.centerDist);

  const ctx = {
    bubbles: [],
    structuralItems: [],
    atomicItems: [],
    atomicShieldOnly: [],
    inlineCloneItems: [],
    wordTokens: [],
    textHostEls: new Set(),
    parentStyleCache: new Map(),
    wordCount: 0,
  };

  const range = document.createRange();
  const liveWordRects = prevLiveSnapshot?.wordRects || null;

  for (let i = 0; i < tier0.length; i++) {
    collectItemElements(tier0[i], ctx, range, liveWordRects);
  }
  for (let i = 0; i < tier1.length; i++) {
    collectItemElements(tier1[i].item, ctx, range, liveWordRects);
  }

  // Snapshot exact Start rects for bubbles, structural ancestors, and atomic widgets
  const liveRects = prevLiveSnapshot?.elementRects;
  const liveBubbles = prevLiveSnapshot?.bubbleStates;

  for (let i = 0; i < ctx.bubbles.length; i++) {
    const b = ctx.bubbles[i];
    const live = liveBubbles?.get(b.el);
    if (live) {
      b.startRect = live.rect;
      b.startStyle = live.style;
    } else {
      b.startRect = cloneRect(b.el.getBoundingClientRect());
      b.startStyle = captureBubbleVisualStyle(b.el);
    }
  }

  const stampRects = (arr) => {
    for (let i = 0; i < arr.length; i++) {
      const entry = arr[i];
      const live = liveRects?.get(entry.el);
      entry.startRect = live || cloneRect(entry.el.getBoundingClientRect());
    }
  };

  stampRects(ctx.structuralItems);
  stampRects(ctx.atomicItems);

  if (prevLiveSnapshot?.anchorEl && prevLiveSnapshot.anchorEl.isConnected) {
    anchorEl = prevLiveSnapshot.anchorEl;
    anchorStartTop = prevLiveSnapshot.anchorStartTop;
  }

  return {
    scrollEl,
    startBoxW,
    wasAtBottom,
    anchorEl,
    anchorStartTop,
    ctx,
  };
}

/**
 * Step 2 (AFTER layout class mutation):
 * Locks the scroll container to `max(startBoxW, targetBoxW)` anchored to its stationary
 * edge, restores scroll anchor, measures native End rects via `document.createRange()`,
 * and launches GPU WAAPI flights on `.reflow-ghost-layer` + `.reflow-word-layer` + Layer-1 atomics.
 */
function playContainerReflow(before, {
  targetBoxW,
  anchorSide = 'right',
  duration = 550,
  easing = 'cubic-bezier(0.2, 1, 0.1, 1)',
  watchPanelEl = null,
  watchProperty = 'width',
}) {
  const { scrollEl, startBoxW, wasAtBottom, anchorEl, anchorStartTop, ctx } = before;
  if (!scrollEl || !scrollEl.isConnected) return false;

  if (Math.abs(targetBoxW - startBoxW) <= WIDTH_CHANGE_EPS_PX) {
    scrollEl.classList.remove('is-text-reflowing');
    return false;
  }

  // Suppress CSS bubble transitions before forcing the single layout pass
  scrollEl.classList.add('is-text-reflowing');

  // Read target CSS horizontal padding right after the class mutation (before overriding)
  const targetCs = getComputedStyle(scrollEl);
  const basePadLeft = parseFloat(targetCs.paddingLeft) || 0;
  const basePadRight = parseFloat(targetCs.paddingRight) || 0;

  const lockBoxW = Math.max(startBoxW, targetBoxW);
  const shrinkDelta = Math.max(0, lockBoxW - targetBoxW);

  scrollEl.style.setProperty('width', `${lockBoxW}px`, 'important');
  scrollEl.style.setProperty('min-width', `${lockBoxW}px`, 'important');
  scrollEl.style.setProperty('max-width', `${lockBoxW}px`, 'important');
  scrollEl.style.setProperty('align-self', anchorSide === 'left' ? 'flex-start' : 'flex-end', 'important');

  if (shrinkDelta > 0.25) {
    if (anchorSide === 'right') {
      scrollEl.style.setProperty('padding-left', `${basePadLeft + shrinkDelta}px`, 'important');
    } else {
      scrollEl.style.setProperty('padding-right', `${basePadRight + shrinkDelta}px`, 'important');
    }
  }

  // Force ONE clean layout pass at the exact final native geometry
  void scrollEl.offsetHeight;

  // Hide phantom scrollbar thumb during flight if the settled layout does not scroll
  // (`scrollbar-gutter: stable` guarantees 0px width change regardless)
  const willOverflowY = scrollEl.scrollHeight > scrollEl.clientHeight + 1;
  scrollEl.classList.toggle('is-reflow-no-scroll', !willOverflowY);

  // Preserve reading position / bottom-pin before measuring final rects
  if (wasAtBottom) {
    scrollEl.scrollTop = scrollEl.scrollHeight;
  } else if (anchorEl && anchorEl.isConnected) {
    const newAnchorTop = anchorEl.getBoundingClientRect().top;
    const scrollDelta = newAnchorTop - anchorStartTop;
    if (Math.abs(scrollDelta) > 0.5) {
      scrollEl.scrollTop += scrollDelta;
    }
  }

  const containerEndRect = scrollEl.getBoundingClientRect();
  const scrollLeft = scrollEl.scrollLeft;
  const scrollTop = scrollEl.scrollTop;
  const layerHeight = Math.max(scrollEl.scrollHeight, scrollEl.clientHeight);

  // Batched read phase: measure all native End rects & End styles BEFORE writing overlays
  const ghostPlans = [];
  for (let i = 0; i < ctx.bubbles.length; i++) {
    const b = ctx.bubbles[i];
    if (!b.el.isConnected || !hasNonZeroRect(b.startRect)) continue;
    const endRect = cloneRect(b.el.getBoundingClientRect());
    if (!hasNonZeroRect(endRect)) continue;
    const endStyle = captureBubbleVisualStyle(b.el);
    if (b.startStyle.isTransparent && endStyle.isTransparent) continue;

    const startRadius = b.startStyle.isTransparent ? endStyle.borderRadius : b.startStyle.borderRadius;
    const endRadius = endStyle.isTransparent ? b.startStyle.borderRadius : endStyle.borderRadius;

    ghostPlans.push({
      el: b.el,
      startRect: b.startRect,
      endRect,
      startStyle: { ...b.startStyle, borderRadius: startRadius },
      endStyle: { ...endStyle, borderRadius: endRadius },
    });
  }

  for (let i = 0; i < ctx.structuralItems.length; i++) {
    const s = ctx.structuralItems[i];
    s.endRect = s.el.isConnected ? cloneRect(s.el.getBoundingClientRect()) : null;
  }
  for (let i = 0; i < ctx.atomicItems.length; i++) {
    const a = ctx.atomicItems[i];
    a.endRect = a.el.isConnected ? cloneRect(a.el.getBoundingClientRect()) : null;
  }
  for (let i = 0; i < ctx.inlineCloneItems.length; i++) {
    const ic = ctx.inlineCloneItems[i];
    if (ic.el.isConnected) {
      ic.endRect = cloneRect(ic.el.getBoundingClientRect());
      ic.endStyle = captureTextVisualStyle(ic.el);
      ic.boxStyle = captureBubbleVisualStyle(ic.el);
      const cs = getComputedStyle(ic.el);
      ic.padding = `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`;
    } else {
      ic.endRect = null;
    }
  }

  // Measure native End typography & End rects for every word token via `document.createRange()`
  const endStyleCache = new Map();
  const range = document.createRange();
  const readyWords = [];

  for (let i = 0; i < ctx.wordTokens.length; i++) {
    const w = ctx.wordTokens[i];
    if (!w.textNode || !w.parentEl || !w.parentEl.isConnected) continue;
    if (!hasNonZeroRect(w.startRect)) continue;

    let endStyle = endStyleCache.get(w.parentEl);
    if (!endStyle) {
      endStyle = captureTextVisualStyle(w.parentEl);
      endStyleCache.set(w.parentEl, endStyle);
    }

    try {
      const measured = measureRangeTokenRect(range, w.textNode, w.startOffset, w.endOffset);
      if (hasNonZeroRect(measured.rect)) {
        w.endRect = measured.rect;
        w.endStyle = endStyle;
        readyWords.push(w);
      }
    } catch { /* ignore detached text node */ }
  }

  // Write phase: mount ghost layer + word overlay layer + launch GPU WAAPI animations
  const animations = [];
  const animatedElements = [];
  const ghostEntries = [];
  const flyEntries = [];
  const textHostEls = [];
  const atomicShieldEls = [];
  let ghostLayer = null;
  let wordLayer = null;

  if (ghostPlans.length > 0) {
    ghostLayer = document.createElement('div');
    ghostLayer.className = 'reflow-ghost-layer';
    ghostLayer.setAttribute('aria-hidden', 'true');
    ghostLayer.style.height = `${layerHeight}px`;

    for (let i = 0; i < ghostPlans.length; i++) {
      const plan = ghostPlans[i];
      const ghostEl = document.createElement('div');
      ghostEl.className = 'reflow-bubble-ghost';

      const sLocalX = plan.startRect.left - containerEndRect.left + scrollLeft;
      const sLocalY = plan.startRect.top - containerEndRect.top + scrollTop;
      const eLocalX = plan.endRect.left - containerEndRect.left + scrollLeft;
      const eLocalY = plan.endRect.top - containerEndRect.top + scrollTop;

      ghostLayer.appendChild(ghostEl);
      plan.el.classList.add('is-reflow-host-bubble');
      ghostEntries.push({ bubbleEl: plan.el, ghostEl });

      try {
        animations.push(ghostEl.animate([
          {
            left: `${sLocalX}px`,
            top: `${sLocalY}px`,
            width: `${plan.startRect.width}px`,
            height: `${plan.startRect.height}px`,
            borderRadius: plan.startStyle.borderRadius,
            backgroundColor: plan.startStyle.backgroundColor,
            borderColor: plan.startStyle.borderColor,
            boxShadow: plan.startStyle.boxShadow,
          },
          {
            left: `${eLocalX}px`,
            top: `${eLocalY}px`,
            width: `${plan.endRect.width}px`,
            height: `${plan.endRect.height}px`,
            borderRadius: plan.endStyle.borderRadius,
            backgroundColor: plan.endStyle.backgroundColor,
            borderColor: plan.endStyle.borderColor,
            boxShadow: plan.endStyle.boxShadow,
          },
        ], { duration, easing, fill: 'both' }));
      } catch {
        try {
          animations.push(ghostEl.animate([
            {
              left: `${sLocalX}px`,
              top: `${sLocalY}px`,
              width: `${plan.startRect.width}px`,
              height: `${plan.startRect.height}px`,
              borderRadius: plan.startStyle.borderRadius,
              backgroundColor: plan.startStyle.backgroundColor,
              borderColor: plan.startStyle.borderColor,
            },
            {
              left: `${eLocalX}px`,
              top: `${eLocalY}px`,
              width: `${plan.endRect.width}px`,
              height: `${plan.endRect.height}px`,
              borderRadius: plan.endStyle.borderRadius,
              backgroundColor: plan.endStyle.backgroundColor,
              borderColor: plan.endStyle.borderColor,
            },
          ], { duration, easing, fill: 'both' }));
        } catch { /* ignore */ }
      }
    }

    scrollEl.prepend(ghostLayer);
  }

  function getAncestorAccumulatedDelta(ancestor) {
    let ax = 0;
    let ay = 0;
    let cur = ancestor;
    while (cur) {
      ax += cur.effDx || 0;
      ay += cur.effDy || 0;
      cur = cur.ancestor;
    }
    return { ax, ay };
  }

  // 1. Structural containers (`<li>`, `<blockquote>`) in Layer 1
  for (let i = 0; i < ctx.structuralItems.length; i++) {
    const s = ctx.structuralItems[i];
    if (!hasNonZeroRect(s.startRect) || !hasNonZeroRect(s.endRect)) continue;
    const { ax, ay } = getAncestorAccumulatedDelta(s.ancestor);
    const effDx = (s.startRect.left - s.endRect.left) - ax;
    const effDy = (s.startRect.top - s.endRect.top) - ay;
    if (Math.abs(effDx) > MOVE_EPS_PX || Math.abs(effDy) > MOVE_EPS_PX) {
      s.effDx = effDx;
      s.effDy = effDy;
      animatedElements.push(s.el);
      try {
        animations.push(s.el.animate([
          { transform: `translate3d(${effDx}px, ${effDy}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' },
        ], { duration, easing, fill: 'both' }));
      } catch { /* ignore */ }
    }
  }

  // 2. Atomic widgets (avatars, footers, headers, badges, code blocks, tables, images)
  for (let i = 0; i < ctx.atomicItems.length; i++) {
    const a = ctx.atomicItems[i];
    if (a.needsShield) {
      a.el.style.setProperty('--reflow-fg-color', a.shieldColor || '#e2e8f0');
      a.el.classList.add('is-reflow-atomic-visible');
      atomicShieldEls.push(a.el);
    }

    if (!hasNonZeroRect(a.startRect) || !hasNonZeroRect(a.endRect)) continue;
    const { ax, ay } = getAncestorAccumulatedDelta(a.ancestor);
    const effDx = (a.startRect.left - a.endRect.left) - ax;
    const effDy = (a.startRect.top - a.endRect.top) - ay;
    const widthDelta = a.endRect.width - a.startRect.width;
    const useClip = a.clipExpand && widthDelta > 10;

    if (Math.abs(effDx) > MOVE_EPS_PX || Math.abs(effDy) > MOVE_EPS_PX || useClip) {
      animatedElements.push(a.el);
      try {
        const fromFrame = { transform: `translate3d(${effDx}px, ${effDy}px, 0)` };
        const toFrame = { transform: 'translate3d(0, 0, 0)' };
        if (useClip) {
          fromFrame.clipPath = `inset(0 ${Math.round(widthDelta)}px 0 0 round 12px)`;
          toFrame.clipPath = 'inset(0 0px 0 0 round 12px)';
        }
        animations.push(a.el.animate([fromFrame, toFrame], { duration, easing, fill: 'both' }));
      } catch { /* ignore */ }
    }
  }

  for (let i = 0; i < ctx.atomicShieldOnly.length; i++) {
    const sh = ctx.atomicShieldOnly[i];
    sh.el.style.setProperty('--reflow-fg-color', sh.color || '#e2e8f0');
    sh.el.classList.add('is-reflow-atomic-visible');
    atomicShieldEls.push(sh.el);
  }

  // 3. Flying prose words & inline code chips in Layer 2 (`.reflow-word-layer`) — zero real-DOM layout mutation!
  if (readyWords.length > 0 || ctx.inlineCloneItems.length > 0) {
    wordLayer = document.createElement('div');
    wordLayer.className = 'reflow-word-layer';
    wordLayer.setAttribute('aria-hidden', 'true');
    wordLayer.style.height = `${layerHeight}px`;

    // Clone single-line inline `<code>` / `<kbd>` / `<sup>` / `<sub>` pills without changing original `display`
    for (let i = 0; i < ctx.inlineCloneItems.length; i++) {
      const ic = ctx.inlineCloneItems[i];
      if (!hasNonZeroRect(ic.startRect) || !hasNonZeroRect(ic.endRect)) continue;
      const eLocalX = ic.endRect.left - containerEndRect.left + scrollLeft;
      const eLocalY = ic.endRect.top - containerEndRect.top + scrollTop;
      const dx = ic.startRect.left - ic.endRect.left;
      const dy = ic.startRect.top - ic.endRect.top;

      const pillEl = document.createElement('span');
      pillEl.className = 'reflow-fly-inline';
      pillEl.textContent = ic.el.textContent || '';
      const ps = pillEl.style;
      ps.left = `${eLocalX}px`;
      ps.top = `${eLocalY}px`;
      ps.width = `${ic.endRect.width}px`;
      ps.height = `${ic.endRect.height}px`;
      ps.fontFamily = ic.endStyle.fontFamily;
      ps.fontSize = ic.endStyle.fontSize;
      ps.fontWeight = ic.endStyle.fontWeight;
      ps.fontStyle = ic.endStyle.fontStyle;
      ps.color = ic.endStyle.color;
      ps.backgroundColor = ic.boxStyle.backgroundColor;
      ps.borderColor = ic.boxStyle.borderColor;
      ps.borderRadius = ic.boxStyle.borderRadius;
      ps.padding = ic.padding;

      wordLayer.appendChild(pillEl);
      ic.el.classList.add('is-reflow-inline-hidden');
      atomicShieldEls.push(ic.el);

      if (Math.abs(dx) > MOVE_EPS_PX || Math.abs(dy) > MOVE_EPS_PX) {
        try {
          animations.push(pillEl.animate([
            { transform: `translate3d(${dx}px, ${dy}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ], { duration, easing, fill: 'both' }));
        } catch { /* ignore */ }
      }
    }

    const styleRepSpans = new Map();

    for (let i = 0; i < readyWords.length; i++) {
      const w = readyWords[i];
      const st = w.endStyle;
      const eLocalX = w.endRect.left - containerEndRect.left + scrollLeft;
      const eLocalY = w.endRect.top - containerEndRect.top + scrollTop;
      const dx = w.startRect.left - w.endRect.left;
      const dy = w.startRect.top - w.endRect.top;

      const flyEl = document.createElement('span');
      flyEl.className = 'reflow-fly-word';
      flyEl.textContent = w.text;

      const fs = flyEl.style;
      fs.left = `${eLocalX}px`;
      fs.top = `${eLocalY}px`;
      fs.fontFamily = st.fontFamily;
      fs.fontSize = st.fontSize;
      fs.fontWeight = st.fontWeight;
      fs.fontStyle = st.fontStyle;
      if (st.letterSpacing !== 'normal') fs.letterSpacing = st.letterSpacing;
      if (st.textTransform !== 'none') fs.textTransform = st.textTransform;
      fs.color = st.color;
      if (st.textDecorationLine !== 'none') {
        fs.textDecorationLine = st.textDecorationLine;
        fs.textDecorationColor = st.textDecorationColor;
        fs.textDecorationStyle = st.textDecorationStyle;
      }
      if (st.borderBottom && st.borderBottom !== 'none') {
        fs.borderBottom = st.borderBottom;
      }
      if (st.textShadow !== 'none') fs.textShadow = st.textShadow;
      if (st.opacity !== '1') fs.opacity = st.opacity;

      wordLayer.appendChild(flyEl);

      const entry = {
        textNode: w.textNode,
        startOffset: w.startOffset,
        flyEl,
        endRect: w.endRect,
        eLocalX,
        eLocalY,
        dx,
        dy,
        scaleFrom: (Math.abs(w.startFontSize - st.fontSizeNum) > 0.5 && st.fontSizeNum > 0)
          ? (w.startFontSize / st.fontSizeNum)
          : 1,
        styleKey: st.styleKey,
        calibX: 0,
        calibY: 0,
      };
      flyEntries.push(entry);

      if (!styleRepSpans.has(st.styleKey)) {
        styleRepSpans.set(st.styleKey, entry);
      }
    }

    scrollEl.prepend(wordLayer);

    // Direct screen-space subpixel self-calibration per unique font style:
    // compares the overlay clone's actual rendered Range rect directly against
    // the underlying real text's Range rect (`endRect`), cancelling DPI/ascent/scrollTop rounding to 0.00px!
    const calibMap = new Map();
    const calibRange = document.createRange();
    styleRepSpans.forEach((rep, key) => {
      try {
        if (rep.flyEl.firstChild && typeof calibRange.selectNodeContents === 'function') {
          calibRange.selectNodeContents(rep.flyEl.firstChild);
          const glyphR = calibRange.getBoundingClientRect();
          if (hasNonZeroRect(glyphR) && hasNonZeroRect(rep.endRect)) {
            const ox = glyphR.left - rep.endRect.left;
            const oy = glyphR.top - rep.endRect.top;
            // Guard against degenerate/unmounted measurements
            if (Math.abs(ox) < 12 && Math.abs(oy) < 12) {
              calibMap.set(key, { ox, oy });
            }
          }
        }
      } catch { /* ignore */ }
    });

    // Apply calibration + launch GPU translate3d animations
    for (let i = 0; i < flyEntries.length; i++) {
      const entry = flyEntries[i];
      const calib = calibMap.get(entry.styleKey);
      if (calib) {
        if (Math.abs(calib.ox) > 0.01) {
          entry.calibX = calib.ox;
          entry.flyEl.style.left = `${entry.eLocalX - calib.ox}px`;
        }
        if (Math.abs(calib.oy) > 0.01) {
          entry.calibY = calib.oy;
          entry.flyEl.style.top = `${entry.eLocalY - calib.oy}px`;
        }
      }

      if (Math.abs(entry.dx) > MOVE_EPS_PX || Math.abs(entry.dy) > MOVE_EPS_PX || entry.scaleFrom !== 1) {
        const fromTransform = entry.scaleFrom !== 1
          ? `translate3d(${entry.dx}px, ${entry.dy}px, 0) scale(${entry.scaleFrom})`
          : `translate3d(${entry.dx}px, ${entry.dy}px, 0)`;
        try {
          animations.push(entry.flyEl.animate([
            { transform: fromTransform },
            { transform: 'translate3d(0, 0, 0)' },
          ], { duration, easing, fill: 'both' }));
        } catch { /* ignore */ }
      }
    }

    // Hide underlying real prose text (exact layout untouched!) while preserving exact <li>::marker color
    ctx.textHostEls.forEach((el) => {
      if (!el || !el.isConnected) return;
      if (el.tagName === 'LI') {
        let markerColor = null;
        try {
          markerColor = getComputedStyle(el, '::marker').color;
        } catch { /* ignore */ }
        if (!markerColor || parseColorAlpha(markerColor) < 0.01) {
          markerColor = el.closest?.('.genai-msg-bubble') ? '#9aa0a6' : (endStyleCache.get(el)?.color || '#e2e8f0');
        }
        el.style.setProperty('--reflow-marker-color', markerColor);
      }
      el.classList.add('is-reflow-text-host');
      textHostEls.push(el);
    });
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const session = {
    scrollEl,
    animations,
    animatedElements,
    ghostEntries,
    flyEntries,
    textHostEls,
    atomicShieldEls,
    ghostLayer,
    wordLayer,
    anchorEl,
    finishTimer: null,
    cleanupTransitionListener: null,
  };

  let panelSettled = !watchPanelEl || typeof watchPanelEl.addEventListener !== 'function';
  let minDurationMet = false;

  const tryFinish = () => {
    if (ACTIVE_SESSIONS.get(scrollEl) !== session) return;
    if (panelSettled && minDurationMet) {
      finishSession(scrollEl, { captureLive: false });
    }
  };

  if (!panelSettled) {
    const onTransitionEnd = (e) => {
      if (e.target !== watchPanelEl) return;
      if (watchProperty && e.propertyName !== watchProperty) return;
      panelSettled = true;
      session.cleanupTransitionListener?.();
      session.cleanupTransitionListener = null;
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
      if (elapsed >= duration - 8) {
        minDurationMet = true;
      }
      tryFinish();
    };
    watchPanelEl.addEventListener('transitionend', onTransitionEnd);
    session.cleanupTransitionListener = () => {
      watchPanelEl.removeEventListener('transitionend', onTransitionEnd);
    };
  }

  const minTimer = setTimeout(() => {
    minDurationMet = true;
    tryFinish();
  }, duration + 24);

  // Hard fallback in case CSS transition was skipped or cancelled externally
  const fallbackTimer = setTimeout(() => {
    if (ACTIVE_SESSIONS.get(scrollEl) === session) {
      finishSession(scrollEl, { captureLive: false });
    }
  }, duration + 95);

  session.finishTimer = fallbackTimer;
  const origCleanup = session.cleanupTransitionListener;
  session.cleanupTransitionListener = () => {
    clearTimeout(minTimer);
    if (origCleanup) origCleanup();
  };

  ACTIVE_SESSIONS.set(scrollEl, session);
  return true;
}

/**
 * Freezes `#genai-messages` at its current width while `#genai-sidebar` dismisses from
 * fullscreen so text doesn't squish into a thin column during the fade/slide-out.
 */
function freezeContainerDuringDismiss(scrollEl, freezeWidth, durationMs = 460) {
  if (!scrollEl || !freezeWidth || freezeWidth < 40) return;
  finishSession(scrollEl, { captureLive: false });
  scrollEl.classList.add('is-text-reflowing');
  scrollEl.style.setProperty('width', `${freezeWidth}px`, 'important');
  scrollEl.style.setProperty('min-width', `${freezeWidth}px`, 'important');
  scrollEl.style.setProperty('max-width', `${freezeWidth}px`, 'important');
  scrollEl.style.setProperty('align-self', 'flex-end', 'important');

  const session = {
    scrollEl,
    animations: [],
    animatedElements: [],
    ghostEntries: [],
    flyEntries: [],
    textHostEls: [],
    atomicShieldEls: [],
    ghostLayer: null,
    wordLayer: null,
    anchorEl: null,
    finishTimer: null,
    cleanupTransitionListener: null,
  };
  session.finishTimer = setTimeout(() => {
    finishSession(scrollEl, { captureLive: false });
  }, durationMs);
  ACTIVE_SESSIONS.set(scrollEl, session);
}

/**
 * Locks `#main-content`'s active view at `widthPx` so it never squishes below its
 * resting width during fullscreen collapse/expand (also preserves `#chat-messages.scrollTop`).
 */
export function lockMainContentWidth(widthPx, releaseAfterMs = null) {
  const mainEl = document.getElementById('main-content');
  if (!mainEl) return;

  if (mainWidthLockTimer) {
    clearTimeout(mainWidthLockTimer);
    mainWidthLockTimer = null;
  }
  const gen = ++mainWidthLockGen;

  if (widthPx && widthPx > 80) {
    mainEl.style.setProperty('--main-locked-width', `${Math.round(widthPx * 100) / 100}px`);
    mainEl.classList.add('is-main-width-locked');
  }

  if (typeof releaseAfterMs === 'number' && releaseAfterMs >= 0) {
    mainWidthLockTimer = setTimeout(() => {
      if (gen !== mainWidthLockGen) return;
      mainWidthLockTimer = null;
      if (!document.body.classList.contains('genai-fullscreen')) {
        mainEl.classList.remove('is-main-width-locked');
        mainEl.style.removeProperty('--main-locked-width');
      }
    }, releaseAfterMs);
  }
}

export function unlockMainContentWidth() {
  const mainEl = document.getElementById('main-content');
  if (mainWidthLockTimer) {
    clearTimeout(mainWidthLockTimer);
    mainWidthLockTimer = null;
  }
  mainWidthLockGen++;
  if (mainEl) {
    mainEl.classList.remove('is-main-width-locked');
    mainEl.style.removeProperty('--main-locked-width');
  }
}

/**
 * Main entry point: wraps any body class mutation (`genai-fullscreen`, `genai-sidebar-open`,
 * `ai-sidebar-open`, `sidebar-collapsed`, `genai-char-creation-active`, `genai-skill-creator-active`)
 * with zero-DOM-mutation GPU word-glide FLIP & resting-width curtain protection.
 *
 * @param {Function} mutateFn  Synchronous function that toggles layout classes on `document.body`.
 * @param {Object}   [options]
 * @param {'both'|'genai'|'main'|'auto'} [options.targets='both']
 */
export function animateLayoutTransition(mutateFn, options = {}) {
  if (typeof mutateFn !== 'function') return;

  const body = document.body;
  const targets = options.targets || 'both';
  const reduced = prefersReducedMotion();

  const wasFullscreen = body.classList.contains('genai-fullscreen');
  const wasGenAIOpen = body.classList.contains('genai-sidebar-open');
  const wasCommentsOpen = body.classList.contains('ai-sidebar-open');
  const wasLeftCollapsed = body.classList.contains('sidebar-collapsed');
  const wasSplitActive =
    body.classList.contains('genai-char-creation-active') ||
    body.classList.contains('genai-skill-creator-active');

  const mainEl = document.getElementById('main-content');
  const genaiSidebar = document.getElementById('genai-sidebar');
  const genaiScroll = document.getElementById('genai-messages');
  const mainScroll = getActiveMainScrollContainer();

  // Capture `#main-content` exact subpixel resting inner width before fullscreen enter
  let mainPreRestingW = 0;
  if (!wasFullscreen && mainEl) {
    const mainRectW = mainEl.getBoundingClientRect?.().width;
    const measured = (mainRectW && mainRectW > 120)
      ? Math.round((mainRectW - getHorizontalBorderWidth(mainEl)) * 100) / 100
      : mainEl.clientWidth;
    mainPreRestingW = measured > 120 ? measured : computeMainTargetInnerWidth();
  }

  if (reduced) {
    mutateFn();
    const nowFs = body.classList.contains('genai-fullscreen');
    if (nowFs && !wasFullscreen) {
      lockMainContentWidth(mainPreRestingW || computeMainTargetInnerWidth(), null);
    } else if (!nowFs && wasFullscreen) {
      unlockMainContentWidth();
    }
    return;
  }

  const wantGenai = (targets === 'both' || targets === 'genai' || targets === 'auto')
    && wasGenAIOpen
    && genaiSidebar
    && !genaiSidebar.classList.contains('hidden')
    && genaiScroll;

  const wantMain = (targets === 'both' || targets === 'main' || targets === 'auto')
    && !wasFullscreen
    && mainScroll
    && mainEl
    && mainEl.clientWidth > 80;

  let prevGenaiLive = null;
  let genaiBefore = null;
  if (wantGenai) {
    prevGenaiLive = finishSession(genaiScroll, { captureLive: true });
    genaiBefore = captureContainerBefore(genaiScroll, prevGenaiLive);
  }

  let prevMainLive = null;
  let mainBefore = null;
  if (wantMain) {
    prevMainLive = finishSession(mainScroll, { captureLive: true });
    mainBefore = captureContainerBefore(mainScroll, prevMainLive);
  }

  const genaiPreBoxW = genaiScroll
    ? (genaiScroll.getBoundingClientRect().width || genaiScroll.offsetWidth)
    : 0;

  // Execute the DOM / body class mutation
  mutateFn();

  const isFullscreen = body.classList.contains('genai-fullscreen');
  const isGenAIOpen = body.classList.contains('genai-sidebar-open');
  const isCommentsOpen = body.classList.contains('ai-sidebar-open');
  const isLeftCollapsed = body.classList.contains('sidebar-collapsed');
  const isSplitActive =
    body.classList.contains('genai-char-creation-active') ||
    body.classList.contains('genai-skill-creator-active');

  const fullscreenChanged = wasFullscreen !== isFullscreen;
  const splitChanged = wasSplitActive !== isSplitActive;
  const genaiRightToggled = wasGenAIOpen !== isGenAIOpen;
  const commentsRightToggled = wasCommentsOpen !== isCommentsOpen;
  const rightToggled = genaiRightToggled || commentsRightToggled;
  const leftToggled = wasLeftCollapsed !== isLeftCollapsed;

  // 1. Handle `#main-content` curtain lock during fullscreen enter & exit
  if (fullscreenChanged) {
    if (isFullscreen) {
      if (mainBefore) {
        mainScroll.classList.remove('is-text-reflowing');
        mainBefore = null;
      }
      lockMainContentWidth(mainPreRestingW || computeMainTargetInnerWidth(), null);
    } else {
      const targetMainW = computeMainTargetInnerWidth();
      lockMainContentWidth(targetMainW, 600);
    }
  }

  // 2. Handle `#genai-messages` smooth word-glide FLIP (or dismiss freeze)
  if (genaiBefore) {
    if (isGenAIOpen) {
      const targetGenaiW = computeGenAITargetInnerWidth();
      const duration = fullscreenChanged ? 550 : (splitChanged ? 550 : 450);
      const easing = fullscreenChanged
        ? 'cubic-bezier(0.2, 1, 0.1, 1)'
        : 'cubic-bezier(0.16, 1, 0.3, 1)';
      playContainerReflow(genaiBefore, {
        targetBoxW: targetGenaiW,
        anchorSide: 'right',
        duration,
        easing,
        watchPanelEl: genaiSidebar,
        watchProperty: 'width',
      });
    } else if (wasFullscreen && genaiPreBoxW > 120) {
      freezeContainerDuringDismiss(genaiScroll, genaiPreBoxW, 560);
    } else {
      genaiScroll.classList.remove('is-text-reflowing');
    }
  }

  // 3. Handle `#chat-messages` / `#group-chat-messages` smooth word-glide FLIP
  //    when `#main-content` transitions between two visible widths (sidebar open/close)
  if (mainBefore) {
    if (!isFullscreen && (rightToggled || leftToggled)) {
      const targetMainW = computeMainTargetInnerWidth();
      const anchorSide = (leftToggled && !rightToggled) ? 'right' : 'left';
      // Match exact CSS transition timing of the driving panel:
      // #genai-sidebar uses 0.55s cubic-bezier(0.2, 1, 0.1, 1);
      // #ai-comments-sidebar uses 0.45s cubic-bezier(0.16, 1, 0.3, 1);
      // #sidebar uses 0.42s cubic-bezier(0.16, 1, 0.3, 1).
      let duration = 450;
      let easing = 'cubic-bezier(0.16, 1, 0.3, 1)';
      let watchPanelEl = null;
      let watchProperty = 'margin-right';

      if (leftToggled && !rightToggled) {
        duration = 420;
        easing = 'cubic-bezier(0.16, 1, 0.3, 1)';
        watchPanelEl = document.getElementById('sidebar');
        watchProperty = 'margin-left';
      } else if (genaiRightToggled) {
        duration = 550;
        easing = 'cubic-bezier(0.2, 1, 0.1, 1)';
        watchPanelEl = genaiSidebar;
        watchProperty = 'margin-right';
      } else {
        duration = 450;
        easing = 'cubic-bezier(0.16, 1, 0.3, 1)';
        watchPanelEl = document.getElementById('ai-comments-sidebar');
        watchProperty = 'margin-right';
      }

      playContainerReflow(mainBefore, {
        targetBoxW: targetMainW,
        anchorSide,
        duration,
        easing,
        watchPanelEl,
        watchProperty,
      });
    } else {
      mainScroll.classList.remove('is-text-reflowing');
    }
  }
}
