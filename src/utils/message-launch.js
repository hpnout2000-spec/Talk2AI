/* ════════════════════════════════════════════════════════════════════
   Message Launch Engine — OpenCode / Rune `Tx::launch` Port for DOM
   ────────────────────────────────────────────────────────────────────
   Transfers submitted text smoothly from an input textarea into its
   newly mounted user message bubble:
     • Exact text-origin alignment (pixel-for-pixel handoff on Frame 0)
     • Critically-damped analytic spring (SLIDE: response 0.36s, ζ = 1)
     • Live destination tracking every frame (rides scroll & dock collapse)
     • Dynamic slot clipping (never overlaps toolbar below; unrolls
       scrolled-above lines smoothly with flight progress)
     • Rising curved arc (Rise) when launching from a scrolled-up timeline
     • Bubble fill materializes from transparent (or input surface) in flight
     • Geometric placeholder & caret clearance (80ms min + 4px rect margin,
       120ms smoothstep fade-in, instant cancel on next keystroke)
     • Launch-gated chrome reveal (avatar & footer ease in over 140ms on land)
     • Full `prefers-reduced-motion` support
   ════════════════════════════════════════════════════════════════════ */

const SLIDE_OMEGA = (2 * Math.PI) / 0.36; // ~17.453 rad/s (Rune SLIDE Spring(0.36, 0.0))
const PLACEHOLDER_CLEAR_MS = 80;
const PLACEHOLDER_FADE_IN_MS = 120;
const PLACEHOLDER_CLEARANCE_PX = 4;
const GATE_RELEASE_PX = 1.8;
const SETTLE_EPS_PX = 0.6;
const MAX_FLIGHT_MS = 460;

let flightLayerEl = null;
const activeFlights = new Set();
const placeholderGuards = new WeakMap();

function prefersReducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getFlightLayer() {
  if (flightLayerEl && flightLayerEl.isConnected) return flightLayerEl;
  let existing = document.getElementById('message-flight-layer');
  if (!existing) {
    existing = document.createElement('div');
    existing.id = 'message-flight-layer';
    existing.className = 'message-flight-layer';
    existing.setAttribute('aria-hidden', 'true');
    document.body.appendChild(existing);
  }
  flightLayerEl = existing;
  return existing;
}

/**
 * Critically damped spring progress p(t) in [0, 1] starting at 0 with v(0) = 0.
 * Matches Rune's analytic critically-damped spring (zero overshoot, frame-rate independent).
 */
function springProgress(elapsedSec, omega = SLIDE_OMEGA) {
  if (elapsedSec <= 0) return 0;
  const wt = omega * elapsedSec;
  if (wt > 14) return 1;
  return 1 - (1 + wt) * Math.exp(-wt);
}

/**
 * Wait until the browser has painted the current DOM mutations.
 * Yields one animation frame + macrotask so Frame 0 (user bubble + flight start)
 * is guaranteed to be on screen before heavy persistence / API prep runs.
 */
export function waitForNextPaint() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      setTimeout(resolve, 0);
    });
  });
}

function parseColorRgba(colorStr) {
  if (!colorStr || colorStr === 'transparent') return [0, 0, 0, 0];
  const m = colorStr.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return null;
  return [
    parseFloat(m[1]),
    parseFloat(m[2]),
    parseFloat(m[3]),
    m[4] !== undefined ? parseFloat(m[4]) : 1,
  ];
}

function mixRgba(from, to, t) {
  const c = Math.max(0, Math.min(1, t));
  const r = Math.round(from[0] + (to[0] - from[0]) * c);
  const g = Math.round(from[1] + (to[1] - from[1]) * c);
  const b = Math.round(from[2] + (to[2] - from[2]) * c);
  const a = from[3] + (to[3] - from[3]) * c;
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(4)})`;
}

/**
 * Find the screen-space origin [left, top] of the first visible text inside `bubbleEl`.
 * Falls back to the inner text container's content box (e.g. for image-only messages).
 */
function measureFirstTextOrigin(bubbleEl, textSelector) {
  const bubbleRect = bubbleEl.getBoundingClientRect();
  const root = (textSelector && bubbleEl.querySelector(textSelector)) || bubbleEl;

  // Walk text nodes to find the first rendered non-whitespace glyph run
  try {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const val = node.nodeValue;
      if (!val || !val.trim()) continue;
      const firstNonWs = val.search(/\S/);
      if (firstNonWs < 0) continue;
      const range = document.createRange();
      range.setStart(node, firstNonWs);
      range.setEnd(node, Math.min(val.length, firstNonWs + 1));
      const rect = range.getBoundingClientRect();
      if (rect && (rect.width > 0 || rect.height > 0)) {
        return { x: rect.left, y: rect.top };
      }
    }
  } catch {
    // Fall through to box measurement
  }

  const cs = getComputedStyle(root);
  const r = root.getBoundingClientRect();
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padT = parseFloat(cs.paddingTop) || 0;
  const bdrL = parseFloat(cs.borderLeftWidth) || 0;
  const bdrT = parseFloat(cs.borderTopWidth) || 0;
  return {
    x: (r.width > 0 ? r.left : bubbleRect.left) + bdrL + padL,
    y: (r.height > 0 ? r.top : bubbleRect.top) + bdrT + padT,
  };
}

/**
 * Step 1 (BEFORE clearing textarea, collapsing dock, or appending new messages):
 * Capture exact text origin, visible slot bounds, scroll state, and surface fill.
 */
export function captureMessageLaunch(inputEl, {
  slotEl = null,
  scrollContainer = null,
} = {}) {
  if (!inputEl || prefersReducedMotion()) return null;

  const inputRect = inputEl.getBoundingClientRect();
  if (!inputRect || inputRect.width <= 0 || inputRect.height <= 0) return null;

  const cs = getComputedStyle(inputEl);
  const padL = parseFloat(cs.paddingLeft) || 0;
  const padT = parseFloat(cs.paddingTop) || 0;
  const bdrL = parseFloat(cs.borderLeftWidth) || 0;
  const bdrT = parseFloat(cs.borderTopWidth) || 0;
  const scrollTop = inputEl.scrollTop || 0;

  const resolvedSlotEl = slotEl || inputEl.closest('.chat-pod-input, .genai-pod-input') || inputEl;
  const slotRect = resolvedSlotEl.getBoundingClientRect();

  // Compute text origin in screen coordinates (matching textarea's first line)
  const fromX = inputRect.left + bdrL + padL;
  const fromY = inputRect.top + bdrT + padT - scrollTop;

  // Determine whether the messages viewport was scrolled up before sending,
  // and snapshot its exact starting scrollTop so the feed can rise smoothly in lockstep with the flight.
  let wasScrolledUp = false;
  let scrollDistanceFromEnd = 0;
  let prevScrollTop = 0;
  if (scrollContainer) {
    prevScrollTop = scrollContainer.scrollTop;
    scrollDistanceFromEnd = Math.max(
      0,
      scrollContainer.scrollHeight - prevScrollTop - scrollContainer.clientHeight
    );
    wasScrolledUp = scrollDistanceFromEnd > 48;
  }

  // Sample input pod surface color for rising launches over scrolling text
  const slotCs = getComputedStyle(resolvedSlotEl);
  const slotFill = parseColorRgba(slotCs.backgroundColor);

  return {
    inputEl,
    slotEl: resolvedSlotEl,
    scrollContainer,
    fromX,
    fromY,
    inputRect: {
      left: inputRect.left,
      top: inputRect.top,
      right: inputRect.right,
      bottom: inputRect.bottom,
      width: inputRect.width,
      height: inputRect.height,
    },
    slotRect: {
      left: slotRect.left,
      top: slotRect.top,
      right: slotRect.right,
      bottom: slotRect.bottom,
      width: slotRect.width,
      height: slotRect.height,
    },
    wasScrolledUp,
    scrollDistanceFromEnd,
    prevScrollTop,
    slotFill,
    capturedAt: performance.now(),
  };
}

/**
 * Geometric placeholder & caret guard (Rune `PlaceholderClear`):
 * Holds placeholder & caret invisible while the departing bubble still overlaps
 * the input's visible rect (+ 4px margin) and for at least 80ms, then fades
 * placeholder back in over 120ms. Typing cancels immediately.
 */
function startPlaceholderGuard(inputEl, launchedAt) {
  if (!inputEl) return null;

  const existing = placeholderGuards.get(inputEl);
  if (existing) {
    existing.cleanup();
  }

  inputEl.classList.remove('launch-placeholder-fading');
  inputEl.classList.add('launch-placeholder-clear');

  const guard = {
    inputEl,
    launchedAt,
    clearedAt: null,
    fadeTimer: null,
    done: false,
    onInput: () => {
      if (inputEl.value.length > 0) {
        guard.cleanup();
      }
    },
    step(now, flyingRect) {
      if (guard.done) return;
      if (!inputEl.isConnected || inputEl.value.length > 0) {
        guard.cleanup();
        return;
      }

      let overlapping = false;
      if (flyingRect) {
        const ir = inputEl.getBoundingClientRect();
        if (ir.width > 0 && ir.height > 0) {
          overlapping =
            flyingRect.left < ir.right + PLACEHOLDER_CLEARANCE_PX &&
            flyingRect.right > ir.left - PLACEHOLDER_CLEARANCE_PX &&
            flyingRect.top < ir.bottom + PLACEHOLDER_CLEARANCE_PX &&
            flyingRect.bottom > ir.top - PLACEHOLDER_CLEARANCE_PX;
        }
      }

      if (overlapping) {
        guard.clearedAt = null;
        return;
      }

      if (guard.clearedAt === null) {
        guard.clearedAt = Math.max(now, guard.launchedAt + PLACEHOLDER_CLEAR_MS);
      }

      if (now >= guard.clearedAt) {
        guard.release();
      }
    },
    release() {
      if (guard.done) return;
      guard.done = true;
      inputEl.removeEventListener('input', guard.onInput);
      inputEl.classList.remove('launch-placeholder-clear');
      inputEl.classList.add('launch-placeholder-fading');
      guard.fadeTimer = setTimeout(() => {
        inputEl.classList.remove('launch-placeholder-fading');
        if (placeholderGuards.get(inputEl) === guard) {
          placeholderGuards.delete(inputEl);
        }
      }, PLACEHOLDER_FADE_IN_MS + 40);
    },
    cleanup() {
      if (guard.done && !guard.fadeTimer) return;
      guard.done = true;
      if (guard.fadeTimer) {
        clearTimeout(guard.fadeTimer);
        guard.fadeTimer = null;
      }
      inputEl.removeEventListener('input', guard.onInput);
      inputEl.classList.remove('launch-placeholder-clear', 'launch-placeholder-fading');
      if (placeholderGuards.get(inputEl) === guard) {
        placeholderGuards.delete(inputEl);
      }
    },
  };

  inputEl.addEventListener('input', guard.onInput);
  placeholderGuards.set(inputEl, guard);
  return guard;
}

/**
 * Step 2 (AFTER mounting the user message + optional gated AI placeholder without snapping scroll):
 * Launch the visual bubble smoothly from the captured input text coordinates
 * to its final resting destination while gliding the feed smoothly up on the exact same SLIDE spring.
 */
export function launchMessageFromInput(snapshot, msgEl, {
  bubbleSelector,
  textSelector = null,
  scrollContainer = null,
  useRisingArc = false,
  gatedEl = null,
} = {}) {
  if (!snapshot || !msgEl || prefersReducedMotion()) {
    if (gatedEl) {
      gatedEl.classList.remove('is-launch-gated');
    }
    return null;
  }

  const bubbleEl = bubbleSelector ? msgEl.querySelector(bubbleSelector) : msgEl;
  if (!bubbleEl) {
    if (gatedEl) {
      gatedEl.classList.remove('is-launch-gated');
    }
    return null;
  }

  const container = scrollContainer || snapshot.scrollContainer;
  const bubbleRect = bubbleEl.getBoundingClientRect();
  if (!bubbleRect || bubbleRect.width <= 0 || bubbleRect.height <= 0) {
    if (gatedEl) {
      gatedEl.classList.remove('is-launch-gated');
    }
    return null;
  }

  // Find exact first-glyph offset inside the destination bubble
  const firstText = measureFirstTextOrigin(bubbleEl, textSelector);
  const relX = firstText.x - bubbleRect.left;
  const relY = firstText.y - bubbleRect.top;

  // Align the destination bubble's first text pixel-for-pixel with the input's text
  let startLeft = snapshot.fromX - relX;
  let startTop = snapshot.fromY - relY;

  // Deeply-scrolled prompt handling (Rune flights.rs:503-511):
  // If origin-aligned bubble sits completely above the input slot, start its top at slot top
  // so it feeds smoothly upward out of the editor instead of skipping invisibly above it.
  let hiddenTop = 0;
  const slotTop = snapshot.slotRect.top;
  const slotBottom = snapshot.slotRect.bottom;
  if (startTop + bubbleRect.height <= slotTop + 24) {
    startTop = slotTop;
  } else {
    hiddenTop = Math.max(0, slotTop - startTop);
  }

  // Lockstep scroll glide: start from the pre-append scrollTop and rise smoothly on the
  // exact same SLIDE spring so the feed opens space for both the user bubble and the gated AI row
  // while the user text is still airborne (zero post-landing jump/teleportation).
  const initialScrollTop = container ? snapshot.prevScrollTop : 0;
  const initialMaxScroll = container
    ? Math.max(0, container.scrollHeight - container.clientHeight)
    : 0;
  let scrollGlideActive = !!(container && initialMaxScroll - initialScrollTop > 1);
  let lastWrittenScrollTop = initialScrollTop;

  const stopScrollGlide = () => {
    if (!scrollGlideActive) return;
    scrollGlideActive = false;
    if (container) {
      container.removeEventListener('wheel', stopScrollGlide);
      container.removeEventListener('touchstart', stopScrollGlide);
    }
  };
  if (scrollGlideActive && container) {
    container.scrollTop = initialScrollTop;
    lastWrittenScrollTop = container.scrollTop;
    container.addEventListener('wheel', stopScrollGlide, { passive: true });
    container.addEventListener('touchstart', stopScrollGlide, { passive: true });
  }

  // Decide whether to bend the flight with Rune's Rise arc (when user was scrolled up)
  const isRising = useRisingArc && snapshot.wasScrolledUp && snapshot.scrollDistanceFromEnd > 64;
  const riseClearance = isRising ? Math.min(96, Math.max(52, snapshot.scrollDistanceFromEnd * 0.25)) : 0;
  const riseDelay = isRising ? Math.min(4.0, 1.35 + Math.pow(Math.max(0, snapshot.scrollDistanceFromEnd / 120), 0.55)) : 1.0;

  // Capture destination styling for smooth fill/border/shadow materialization
  const destCs = getComputedStyle(bubbleEl);
  const destFill = parseColorRgba(destCs.backgroundColor) || [47, 47, 47, 1];
  const destBorder = parseColorRgba(destCs.borderTopColor) || [255, 255, 255, 0];
  const startFill = isRising && snapshot.slotFill && snapshot.slotFill[3] > 0.05
    ? [snapshot.slotFill[0], snapshot.slotFill[1], snapshot.slotFill[2], Math.max(0.85, snapshot.slotFill[3])]
    : [destFill[0], destFill[1], destFill[2], 0];
  const startBorder = [destBorder[0], destBorder[1], destBorder[2], 0];
  const destBoxShadow = destCs.boxShadow;

  // Build the airborne visual carrier on the top-most body layer (escapes overflow & z-index traps).
  // A `display: contents` scope element mirrors `msgEl`'s classes so every scoped descendant
  // selector (e.g. `.user .message-content`, `.genai-msg.genai-user .genai-msg-bubble`) matches 1:1.
  const scope = document.createElement('div');
  const scopeClasses = Array.from(msgEl.classList).filter(
    (c) => c !== 'message-enter' && c !== 'genai-msg-enter' && c !== 'is-launch-airborne' && c !== 'is-launch-landed'
  );
  scope.className = `${scopeClasses.join(' ')} message-flight-scope`.trim();

  const carrier = bubbleEl.cloneNode(true);
  carrier.classList.add('message-flight-carrier');
  carrier.removeAttribute('id');
  carrier.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));

  // Copy computed layout/typography so carrier matches the real bubble 1:1 outside its parent CSS context
  carrier.style.position = 'fixed';
  carrier.style.left = '0px';
  carrier.style.top = '0px';
  carrier.style.margin = '0';
  carrier.style.width = `${bubbleRect.width}px`;
  carrier.style.maxWidth = 'none';
  carrier.style.boxSizing = 'border-box';
  carrier.style.fontFamily = destCs.fontFamily;
  carrier.style.fontSize = destCs.fontSize;
  carrier.style.fontWeight = destCs.fontWeight;
  carrier.style.lineHeight = destCs.lineHeight;
  carrier.style.letterSpacing = destCs.letterSpacing;
  carrier.style.color = destCs.color;
  carrier.style.padding = destCs.padding;
  carrier.style.borderRadius = destCs.borderRadius;
  carrier.style.borderStyle = destCs.borderStyle;
  carrier.style.borderWidth = destCs.borderWidth;
  carrier.style.wordBreak = destCs.wordBreak;
  carrier.style.backgroundColor = mixRgba(startFill, destFill, 0);
  carrier.style.borderColor = mixRgba(startBorder, destBorder, 0);
  carrier.style.boxShadow = 'none';
  carrier.style.pointerEvents = 'none';
  carrier.style.willChange = 'transform, clip-path';

  // Hide real bubble (single-paint ownership!), hold chrome (avatar/footer) & hold gated AI row until landing
  msgEl.classList.remove('message-enter', 'genai-msg-enter');
  msgEl.classList.add('is-launch-airborne');
  bubbleEl.style.visibility = 'hidden';
  if (gatedEl) {
    gatedEl.classList.remove('message-enter', 'genai-msg-enter', 'is-launch-revealed');
    gatedEl.classList.add('is-launch-gated');
  }

  scope.appendChild(carrier);
  const layer = getFlightLayer();
  layer.appendChild(scope);

  const startedAt = performance.now();
  const guard = startPlaceholderGuard(snapshot.inputEl, startedAt);

  let rafId = null;
  let gateReleased = false;
  let finished = false;
  let resolveSettled;
  const settled = new Promise((resolve) => {
    resolveSettled = resolve;
  });

  const releaseChromeGate = () => {
    if (gateReleased) return;
    gateReleased = true;
    msgEl.classList.remove('is-launch-airborne');
    msgEl.classList.add('is-launch-landed');
    setTimeout(() => msgEl.classList.remove('is-launch-landed'), 220);

    if (gatedEl && gatedEl.isConnected) {
      gatedEl.classList.remove('is-launch-gated');
      gatedEl.classList.add('is-launch-revealed');
      setTimeout(() => gatedEl.classList.remove('is-launch-revealed'), 280);
    }
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (scrollGlideActive && container && container.isConnected) {
      const liveMax = Math.max(0, container.scrollHeight - container.clientHeight);
      container.scrollTop = liveMax;
    }
    stopScrollGlide();
    activeFlights.delete(flightHandle);

    bubbleEl.style.visibility = '';
    scope.remove();

    releaseChromeGate();
    if (guard) {
      guard.release();
    }
    resolveSettled();
  };

  const applyFrame = (now) => {
    if (finished) return;
    if (!msgEl.isConnected || !bubbleEl.isConnected) {
      finish();
      return;
    }

    const elapsedMs = now - startedAt;
    const elapsedSec = elapsedMs / 1000;
    const p = springProgress(elapsedSec, SLIDE_OMEGA);

    // Drive lockstep scroll glide BEFORE measuring bubbleEl so feed rises smoothly in sync with the flight
    let remainingScroll = 0;
    if (scrollGlideActive && container && container.isConnected) {
      if (Math.abs(container.scrollTop - lastWrittenScrollTop) > 4) {
        // User or external scroll took over — yield immediately without pulling back
        stopScrollGlide();
      } else {
        const liveMax = Math.max(0, container.scrollHeight - container.clientHeight);
        const nextTop = initialScrollTop + (liveMax - initialScrollTop) * p;
        container.scrollTop = nextTop;
        lastWrittenScrollTop = container.scrollTop;
        remainingScroll = Math.max(0, liveMax - container.scrollTop);
      }
    }

    // Measure live destination EVERY frame; subtract remainingScroll to aim directly at the
    // final resting screen Y (pure single-spring trajectory with zero chasing lag!).
    const liveDest = bubbleEl.getBoundingClientRect();
    const targetLeft = liveDest.left;
    const targetTop = liveDest.top - remainingScroll;
    const liveW = liveDest.width || bubbleRect.width;
    const liveH = liveDest.height || bubbleRect.height;

    if (Math.abs(liveW - parseFloat(carrier.style.width)) > 0.5) {
      carrier.style.width = `${liveW}px`;
    }

    let x = startLeft + (targetLeft - startLeft) * p;
    let y = startTop + (targetTop - startTop) * p;

    // Optional Rune Rise bend when launching across a scrolled-up timeline
    if (isRising) {
      const cross = Math.pow(p, riseDelay);
      const tRel = Math.max(0, Math.min(1, (cross - 0.82) / 0.18));
      const release = tRel * tRel * (3 - 2 * tRel);
      const lift = 1 - Math.pow(1 - p, 2.5);
      const guardTop = startTop - riseClearance;
      const goalY = Math.min(targetTop, guardTop) + Math.max(0, targetTop - guardTop) * release;
      y = startTop + (goalY - startTop) * lift;
      x = targetLeft + (startLeft - targetLeft) * (1 - Math.pow(cross, 2.2));
    }

    carrier.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;

    // Materialize bubble fill & border on the same spring
    const fillT = Math.min(1, p * 1.18);
    carrier.style.backgroundColor = mixRgba(startFill, destFill, fillT);
    if (destBorder[3] > 0) {
      carrier.style.borderColor = mixRgba(startBorder, destBorder, fillT);
    }
    if (destBoxShadow && destBoxShadow !== 'none' && fillT > 0.35) {
      carrier.style.boxShadow = destBoxShadow;
    }

    // Dynamic slot clip (Rune `slot_clip`):
    //  • Bottom edge clipped at input slot bottom while target sits above it (never covers toolbar)
    //  • Top edge unrolls scrolled-above hidden lines smoothly as (1 - p)
    //  • Top edge also respects messages viewport top (below floating header)
    let clipTop = hiddenTop * (1 - p);
    if (container && container.isConnected) {
      const cRect = container.getBoundingClientRect();
      const safeTop = cRect.top + 4;
      if (y < safeTop) {
        clipTop = Math.max(clipTop, safeTop - y);
      }
    }

    let clipBottom = 0;
    const clipsBottom = isRising || targetTop < slotBottom;
    if (clipsBottom && (y + liveH) > slotBottom) {
      clipBottom = Math.max(0, (y + liveH) - slotBottom);
    }

    if (clipTop > 0.25 || clipBottom > 0.25) {
      carrier.style.clipPath = `inset(${clipTop.toFixed(2)}px 0px ${clipBottom.toFixed(2)}px 0px)`;
    } else {
      carrier.style.clipPath = '';
    }

    // Update geometric placeholder guard with actual visible clipped bounds of flying bubble
    if (guard) {
      const visTop = y + clipTop;
      const visBottom = y + liveH - clipBottom;
      const flyingRect = visBottom > visTop
        ? { left: x, top: visTop, right: x + liveW, bottom: visBottom }
        : null;
      guard.step(now, flyingRect);
    }

    // Release chrome & gated AI row once both flight and feed glide are within 1.8px of rest
    const dx = Math.abs(targetLeft - x);
    const dy = Math.abs(liveDest.top - y);
    const dist = Math.max(dx, dy, remainingScroll);

    if (!gateReleased && dist <= GATE_RELEASE_PX && elapsedMs >= 140) {
      releaseChromeGate();
    }

    if ((dist <= SETTLE_EPS_PX && elapsedMs >= 260) || elapsedMs >= MAX_FLIGHT_MS) {
      finish();
      return;
    }

    rafId = requestAnimationFrame(applyFrame);
  };

  const flightHandle = { finish, settled };
  activeFlights.add(flightHandle);

  // Paint Frame 0 immediately (synchronously before first browser paint!)
  applyFrame(startedAt);

  return flightHandle;
}

/**
 * Settle all active message flights immediately (e.g. on chat switch / clear).
 */
export function settleAllMessageFlights() {
  for (const f of Array.from(activeFlights)) {
    f.finish();
  }
}
