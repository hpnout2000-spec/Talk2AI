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
 * Formats the collapsed/expanded toggle label for a completed /btw branch.
 */
export function formatBtwCollapseText(questionCount, expanded = false) {
  const count = Math.max(1, questionCount || 0);
  const noun = count === 1 ? 'side question' : 'side questions';
  return expanded ? `${count} ${noun}. Click to hide.` : `${count} ${noun}. Click to reveal.`;
}

/**
 * Wraps a contiguous list of /btw message elements into a collapsible group.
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

  const toggle = document.createElement('div');
  toggle.className = toggleClass;
  toggle.setAttribute('role', 'button');
  toggle.setAttribute('tabindex', '0');

  const updateToggleLabel = () => {
    const qCount = group.querySelectorAll(userSelector).length || Math.max(1, Math.ceil(group.children.length / 2));
    const expanded = !group.classList.contains('is-collapsed');
    toggle.textContent = formatBtwCollapseText(qCount, expanded);
  };

  const toggleGroup = () => {
    group.classList.toggle('is-collapsed');
    updateToggleLabel();
  };

  toggle.addEventListener('click', toggleGroup);
  toggle.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleGroup();
    }
  });

  container.insertBefore(toggle, firstEl);
  container.insertBefore(group, firstEl);
  for (const el of msgElements) {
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
