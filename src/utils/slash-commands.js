/* ════════════════════════════════════════════════════════════════════
   Chat Slash Commands — shared definitions & parser for Character Chat and GenAI
   ════════════════════════════════════════════════════════════════════ */

import { getJailbreakSettings, getJailbreakSlashCommands } from './jailbreak.js';
import { DICE_COMMAND, DICE_MIN_SIDES, DICE_MAX_SIDES, clampDiceMaxSides } from './dice.js';

export const BTW_COMMAND = '/btw';
export { DICE_COMMAND };

export const BTW_SYSTEM_REMINDER =
  '<system-reminder>\nThe /btw command is active for this message. This is a temporary side question and will not be saved in the chat prompt history.\n</system-reminder>';

/**
 * Prepends a <system-reminder> notice to a user message when /btw is active.
 */
export function injectBtwReminderIntoUserMessage(content, isBtw = false) {
  if (!isBtw) return content;
  const text = content == null ? '' : String(content);
  return text ? `${BTW_SYSTEM_REMINDER}\n\n${text}` : BTW_SYSTEM_REMINDER;
}

/**
 * Reuses the trailing active /btw branch ID when the previous non-system
 * message is already a /btw message; otherwise creates a fresh branch ID.
 */
export function resolveBtwTurnId(messages) {
  if (Array.isArray(messages) && messages.length > 0) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.role === 'system') continue;
      if (m.isBtw && m.btw_turn_id) {
        return m.btw_turn_id;
      }
      break;
    }
  }
  return `btw_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Counts logical /btw items inside a collapse group.
 * Manually hidden messages (`data-btw-manual="1"`) count individually (e.g. 3 hidden
 * messages -> "3 side questions"), while typed `/btw` turns count per Q&A pair.
 */
export function countBtwGroupItems(group, userSelector = '.message.user') {
  if (!group) return 1;
  const children = Array.from(group.children).filter(el => el.nodeType === 1);
  if (children.length === 0) return 0;

  let manualCount = 0;
  let turnUserCount = 0;
  let turnTotalCount = 0;

  for (const el of children) {
    if (el.dataset && el.dataset.btwManual === '1') {
      manualCount += 1;
    } else {
      turnTotalCount += 1;
      if (el.matches && el.matches(userSelector)) {
        turnUserCount += 1;
      }
    }
  }

  const turnCount = turnTotalCount > 0
    ? (turnUserCount || Math.max(1, Math.ceil(turnTotalCount / 2)))
    : 0;
  return Math.max(1, manualCount + turnCount);
}

/**
 * Formats the collapsed/expanded toggle label for a completed /btw branch.
 */
export function formatBtwCollapseText(questionCount, expanded = false) {
  const count = Math.max(1, questionCount || 0);
  const noun = count === 1 ? 'side question' : 'side questions';
  return expanded ? `${count} ${noun}. Click to hide.` : `${count} ${noun}. Click to reveal.`;
}

/**
 * Wraps a contiguous list of /btw message elements into a smoothly collapsible group.
 */
export function createBtwCollapseGroup(container, msgElements, classes = {}) {
  if (!container || !Array.isArray(msgElements) || msgElements.length === 0) return null;
  const {
    toggleClass = 'btw-collapse-toggle',
    groupClass = 'btw-branch-group',
    userSelector = '.message.user',
  } = classes;

  const firstEl = msgElements[0];
  const group = document.createElement('div');
  group.className = `${groupClass} is-collapsed`;
  group.dataset.collapsed = '1';

  const toggle = document.createElement('div');
  toggle.className = toggleClass;
  toggle.setAttribute('role', 'button');
  toggle.setAttribute('tabindex', '0');

  const updateToggleLabel = () => {
    const qCount = countBtwGroupItems(group, userSelector);
    const expanded = group.dataset.collapsed !== '1' && !group.classList.contains('is-collapsed');
    toggle.textContent = formatBtwCollapseText(qCount, expanded);
  };

  const animateGroupToggle = () => {
    if (group._collapseTimer) {
      clearTimeout(group._collapseTimer);
      group._collapseTimer = null;
    }

    const rowGap = parseFloat(getComputedStyle(container).rowGap) || 0;
    const isCurrentlyCollapsed = group.dataset.collapsed === '1';

    if (isCurrentlyCollapsed) {
      // Expand smoothly
      const wasDisplayNone = group.classList.contains('is-collapsed');
      const currentH = wasDisplayNone ? 0 : group.getBoundingClientRect().height;
      const currentMargin = wasDisplayNone ? -rowGap : (parseFloat(getComputedStyle(group).marginBottom) || 0);
      const currentOpacity = wasDisplayNone ? 0 : (parseFloat(getComputedStyle(group).opacity) || 0);

      group.classList.remove('is-collapsed');
      group.dataset.collapsed = '0';
      updateToggleLabel();

      group.style.transition = 'none';
      group.style.height = 'auto';
      group.style.overflow = 'hidden';
      const targetH = group.scrollHeight;

      group.style.height = `${currentH}px`;
      group.style.marginBottom = `${currentMargin}px`;
      group.style.opacity = `${currentOpacity}`;
      void group.offsetHeight;

      group.style.transition =
        'height 0.42s cubic-bezier(0.22, 1, 0.36, 1), margin-bottom 0.42s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.3s ease';
      group.style.height = `${targetH}px`;
      group.style.marginBottom = '0px';
      group.style.opacity = '1';

      group._collapseTimer = setTimeout(() => {
        group._collapseTimer = null;
        group.style.transition = '';
        group.style.height = '';
        group.style.marginBottom = '';
        group.style.opacity = '';
        group.style.overflow = '';
      }, 440);
    } else {
      // Collapse smoothly
      const currentH = group.getBoundingClientRect().height;
      const currentMargin = parseFloat(getComputedStyle(group).marginBottom) || 0;
      const currentOpacity = parseFloat(getComputedStyle(group).opacity);

      group.dataset.collapsed = '1';
      updateToggleLabel();

      group.style.transition = 'none';
      group.style.height = `${currentH}px`;
      group.style.marginBottom = `${currentMargin}px`;
      group.style.opacity = Number.isFinite(currentOpacity) ? `${currentOpacity}` : '1';
      group.style.overflow = 'hidden';
      void group.offsetHeight;

      group.style.transition =
        'height 0.4s cubic-bezier(0.22, 1, 0.36, 1), margin-bottom 0.4s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.26s ease';
      group.style.height = '0px';
      group.style.marginBottom = `${-rowGap}px`;
      group.style.opacity = '0';

      group._collapseTimer = setTimeout(() => {
        group._collapseTimer = null;
        if (group.dataset.collapsed === '1') {
          group.classList.add('is-collapsed');
        }
        group.style.transition = '';
        group.style.height = '';
        group.style.marginBottom = '';
        group.style.opacity = '';
        group.style.overflow = '';
      }, 420);
    }
  };

  toggle.addEventListener('click', animateGroupToggle);
  toggle.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      animateGroupToggle();
    }
  });

  container.insertBefore(toggle, firstEl);
  container.insertBefore(group, firstEl);
  for (const el of msgElements) {
    el.classList.remove('message-enter', 'genai-msg-enter');
    group.appendChild(el);
  }
  updateToggleLabel();

  return { toggle, group, updateToggleLabel };
}

/**
 * Collapses trailing /btw message elements at the end of a container
 * when a non-/btw continuation is about to be appended.
 */
export function collapseTrailingBtwElements(container, options = {}) {
  if (!container) return null;
  const { btwSelector = '.message.btw-message' } = options;
  const trailingBtw = [];
  const children = Array.from(container.children);
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child.matches && child.matches(btwSelector)) {
      trailingBtw.unshift(child);
    } else {
      break;
    }
  }
  if (trailingBtw.length === 0) return null;
  return createBtwCollapseGroup(container, trailingBtw, options);
}

/**
 * Re-synchronizes /btw collapse groups inside a message container in-place
 * after a message is toggled into or out of /btw mode, using FLIP so siblings
 * below smoothly glide into their new positions instead of teleporting.
 */
export function syncBtwCollapseGroups(container, options = {}) {
  if (!container) return;
  const {
    messageSelector = '.message',
    btwSelector = '.message.btw-message',
    toggleClass = 'btw-collapse-toggle',
    groupClass = 'btw-branch-group',
    userSelector = '.message.user',
    keepExpandedEl = null,
  } = options;

  // 1. FIRST — capture current vertical positions of visible elements and existing group state
  const oldTops = new Map();
  const prevGroupedEls = new Set();
  const expandedMsgEls = new Set();
  if (keepExpandedEl) expandedMsgEls.add(keepExpandedEl);

  const captureVisibleTop = (el) => {
    if (!el || el.nodeType !== 1) return;
    if (el._btwFlipTimer) {
      clearTimeout(el._btwFlipTimer);
      el._btwFlipTimer = null;
      el.style.transition = '';
      el.style.transform = '';
    }
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 || rect.width > 0) {
      oldTops.set(el, rect.top);
    }
  };

  for (const child of Array.from(container.children)) {
    if (child.classList?.contains(groupClass)) {
      const isExpanded = !child.classList.contains('is-collapsed') && child.dataset.collapsed !== '1';
      for (const item of Array.from(child.children)) {
        prevGroupedEls.add(item);
        if (isExpanded) {
          expandedMsgEls.add(item);
          captureVisibleTop(item);
        }
      }
    } else if (!child.classList?.contains(toggleClass)) {
      captureVisibleTop(child);
    }
  }

  // 2. MUTATE — unwrap existing groups without re-triggering entrance animations
  const existingGroups = Array.from(container.querySelectorAll(`:scope > .${groupClass}`));
  for (const group of existingGroups) {
    if (group._collapseTimer) {
      clearTimeout(group._collapseTimer);
      group._collapseTimer = null;
    }
    const toggle = group.previousElementSibling;
    const children = Array.from(group.children);
    for (const child of children) {
      child.classList.remove('message-enter', 'genai-msg-enter');
      container.insertBefore(child, group);
    }
    if (toggle && toggle.classList.contains(toggleClass)) {
      toggle.remove();
    }
    group.remove();
  }

  container.querySelectorAll(`:scope > .${toggleClass}`).forEach(t => t.remove());

  // Re-group contiguous /btw runs (including trailing manually-hidden /btw runs)
  const children = Array.from(container.children);
  let pendingBtwEls = [];
  const newlyCreatedToggles = [];

  const flushPendingGroup = () => {
    if (pendingBtwEls.length === 0) return;
    const hadPreviousGroup = pendingBtwEls.some(el => prevGroupedEls.has(el));
    const shouldExpand = pendingBtwEls.some(el => expandedMsgEls.has(el));
    const created = createBtwCollapseGroup(container, pendingBtwEls, {
      toggleClass,
      groupClass,
      userSelector,
    });
    if (created) {
      if (shouldExpand) {
        created.group.classList.remove('is-collapsed');
        created.group.dataset.collapsed = '0';
        created.updateToggleLabel();
      }
      if (!hadPreviousGroup) {
        newlyCreatedToggles.push(created.toggle);
      }
    }
    pendingBtwEls = [];
  };

  for (const child of children) {
    if (!child.matches) continue;
    if (child.matches(btwSelector)) {
      pendingBtwEls.push(child);
    } else if (child.matches(messageSelector)) {
      flushPendingGroup();
    }
  }

  // Group trailing /btw messages as well when any of them was manually hidden via the /btw button
  if (pendingBtwEls.length > 0 && pendingBtwEls.some(el => el.dataset?.btwManual === '1')) {
    flushPendingGroup();
  }

  // 3. LAST + INVERT + PLAY — smoothly glide all shifted elements into place
  const animatedEls = [];

  for (const [el, oldTop] of oldTops.entries()) {
    if (!el.isConnected) continue;
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;
    const deltaY = oldTop - rect.top;
    if (Math.abs(deltaY) > 0.5) {
      el.classList.remove('message-enter', 'genai-msg-enter');
      el.style.transition = 'none';
      el.style.transform = `translateY(${deltaY}px)`;
      animatedEls.push(el);
    }
  }

  for (const toggle of newlyCreatedToggles) {
    toggle.style.transition = 'none';
    toggle.style.opacity = '0';
    toggle.style.transform = 'translateY(-8px)';
  }

  if (animatedEls.length > 0 || newlyCreatedToggles.length > 0) {
    void container.offsetHeight;

    for (const el of animatedEls) {
      el.style.transition = 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = 'translateY(0)';
      el._btwFlipTimer = setTimeout(() => {
        el._btwFlipTimer = null;
        el.style.transition = '';
        el.style.transform = '';
      }, 450);
    }

    for (const toggle of newlyCreatedToggles) {
      toggle.style.transition =
        'opacity 0.32s cubic-bezier(0.22, 1, 0.36, 1), transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)';
      toggle.style.opacity = '';
      toggle.style.transform = 'translateY(0)';
      toggle._btwFlipTimer = setTimeout(() => {
        toggle._btwFlipTimer = null;
        toggle.style.transition = '';
        toggle.style.transform = '';
      }, 450);
    }
  }
}

const BTW_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
const DICE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/></svg>';

/**
 * Returns the slash commands shown in the autocomplete menu for Character Chat or GenAI.
 */
export function getChatSlashCommands(settings, isGenAI = false) {
  const alwaysJailbreak = getJailbreakSettings(settings, isGenAI).always;
  const commands = [
    {
      command: BTW_COMMAND,
      label: BTW_COMMAND,
      description: 'Ask a one-off question without adding it to chat history',
      icon: BTW_ICON
    },
    ...getJailbreakSlashCommands(alwaysJailbreak)
  ];

  if (!isGenAI) {
    const diceMax = clampDiceMaxSides(settings?.dice_max_sides);
    commands.push({
      command: DICE_COMMAND,
      label: DICE_COMMAND,
      description: `Roll a random dice (1–${diceMax}) for your next message`,
      icon: DICE_ICON,
      immediate: true
    });
  }

  return commands;
}

/**
 * Extracts one or more leading slash commands (/btw, /jailbreak, /jailbreakoff, /dice)
 * from a user message and returns the remaining text plus parsed flags.
 */
export function parseChatSlashCommands(text) {
  let remaining = String(text ?? '').replace(/^\s+/, '');
  let isBtw = false;
  let jailbreakOverride = null;
  let hasDice = false;
  let diceSidesOverride = null;
  const commands = [];

  while (true) {
    const match = remaining.match(/^\/(btw|jailbreakoff|jailbreak|dice)(?=\s|$)/i);
    if (!match) break;

    const cmd = match[1].toLowerCase();
    commands.push(`/${cmd}`);
    remaining = remaining.slice(match[0].length).replace(/^[ \t]+/, '');

    if (cmd === 'btw') {
      isBtw = true;
    } else if (cmd === 'jailbreak') {
      jailbreakOverride = true;
    } else if (cmd === 'jailbreakoff') {
      jailbreakOverride = false;
    } else if (cmd === 'dice') {
      hasDice = true;
      const numOnlyMatch = remaining.match(/^(\d+)\s*$/);
      if (numOnlyMatch) {
        diceSidesOverride = clampDiceMaxSides(numOnlyMatch[1]);
        remaining = '';
      } else {
        const inlineSidesMatch = remaining.match(/^(\d+)(?=\s+)(?:\s+)/);
        if (inlineSidesMatch) {
          const parsed = Number.parseInt(inlineSidesMatch[1], 10);
          if (parsed >= DICE_MIN_SIDES && parsed <= DICE_MAX_SIDES) {
            diceSidesOverride = parsed;
            remaining = remaining.slice(inlineSidesMatch[0].length).replace(/^[ \t]+/, '');
          }
        }
      }
    }
  }

  return {
    text: commands.length > 0 ? remaining : String(text ?? ''),
    isBtw,
    jailbreakOverride,
    hasDice,
    diceSidesOverride,
    hasCommand: commands.length > 0,
    commands
  };
}
