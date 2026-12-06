/* ════════════════════════════════════════════════════════════════════
   Jailbreak Prefill — shared settings & slash-command helpers
   ════════════════════════════════════════════════════════════════════ */

export const JAILBREAK_COMMAND = '/jailbreak';
export const JAILBREAK_OFF_COMMAND = '/jailbreakoff';

/**
 * Reads the jailbreak configuration for the selected chat mode.
 * Standard (character) chat and GenAI keep their own independent values,
 * mirroring how force_reasoning / genai_force_reasoning are stored.
 */
export function getJailbreakSettings(settings, isGenAI = false) {
  const src = settings || {};
  if (isGenAI) {
    return {
      always: !!src.genai_jailbreak_always,
      prefill: src.genai_jailbreak_prefill || ''
    };
  }
  return {
    always: !!src.jailbreak_always,
    prefill: src.jailbreak_prefill || ''
  };
}

/**
 * The slash menu exposes a single context-aware command:
 * - When jailbreak is always on, the command turns it off for one message.
 * - When jailbreak is not always on, the command turns it on for one message.
 */
export function getJailbreakSlashCommands(alwaysEnabled) {
  if (alwaysEnabled) {
    return [{
      command: JAILBREAK_OFF_COMMAND,
      label: JAILBREAK_OFF_COMMAND,
      description: 'Disable Jailbreak prefill for this message'
    }];
  }
  return [{
    command: JAILBREAK_COMMAND,
    label: JAILBREAK_COMMAND,
    description: 'Enable Jailbreak prefill for this message'
  }];
}

/**
 * Extracts a jailbreak command from the beginning of a message.
 * Returns the remaining message text plus a per-message override:
 *   true  -> force jailbreak on
 *   false -> force jailbreak off
 *   null  -> no command, use the saved setting
 */
export function parseJailbreakCommand(text) {
  const source = String(text ?? '');
  const leadingTrimmed = source.replace(/^\s+/, '');
  const match = leadingTrimmed.match(/^\/(jailbreakoff|jailbreak)(?=\s|$)/i);

  if (!match) {
    return { text: source, override: null, command: null };
  }

  const remainder = leadingTrimmed.slice(match[0].length).replace(/^[ \t]+/, '');
  return {
    text: remainder,
    override: match[1].toLowerCase() === 'jailbreak',
    command: `/${match[1].toLowerCase()}`
  };
}

/**
 * Resolves whether the jailbreak prefill should be injected for the request.
 * Returns the raw prefill string (caller unescapes it) or an empty string.
 */
export function resolveJailbreakPrefill(settings, override = null, isGenAI = false) {
  const { always, prefill } = getJailbreakSettings(settings, isGenAI);
  const active = override === true || override === false ? override : always;
  if (!active) return '';
  return prefill.trim() ? prefill : '';
}
