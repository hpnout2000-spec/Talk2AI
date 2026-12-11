/* ════════════════════════════════════════════════════════════════════
   Chat Slash Commands — shared definitions & parser for Character Chat and GenAI
   ════════════════════════════════════════════════════════════════════ */

import { getJailbreakSettings, getJailbreakSlashCommands } from './jailbreak.js';

export const BTW_COMMAND = '/btw';

const BTW_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';

/**
 * Returns the slash commands shown in the autocomplete menu for Character Chat or GenAI.
 */
export function getChatSlashCommands(settings, isGenAI = false) {
  const alwaysJailbreak = getJailbreakSettings(settings, isGenAI).always;
  return [
    {
      command: BTW_COMMAND,
      label: BTW_COMMAND,
      description: 'Ask a one-off question without adding it to chat history',
      icon: BTW_ICON
    },
    ...getJailbreakSlashCommands(alwaysJailbreak)
  ];
}

/**
 * Extracts one or more leading slash commands (/btw, /jailbreak, /jailbreakoff)
 * from a user message and returns the remaining text plus parsed flags.
 */
export function parseChatSlashCommands(text) {
  let remaining = String(text ?? '').replace(/^\s+/, '');
  let isBtw = false;
  let jailbreakOverride = null;
  const commands = [];

  while (true) {
    const match = remaining.match(/^\/(btw|jailbreakoff|jailbreak)(?=\s|$)/i);
    if (!match) break;

    const cmd = match[1].toLowerCase();
    commands.push(`/${cmd}`);

    if (cmd === 'btw') {
      isBtw = true;
    } else if (cmd === 'jailbreak') {
      jailbreakOverride = true;
    } else if (cmd === 'jailbreakoff') {
      jailbreakOverride = false;
    }

    remaining = remaining.slice(match[0].length).replace(/^[ \t]+/, '');
  }

  return {
    text: commands.length > 0 ? remaining : String(text ?? ''),
    isBtw,
    jailbreakOverride,
    hasCommand: commands.length > 0,
    commands
  };
}
