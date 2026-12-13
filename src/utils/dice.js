/* ════════════════════════════════════════════════════════════════════
   Dice Roll Utilities — /dice slash command & <system-reminder> helpers
   ════════════════════════════════════════════════════════════════════ */

export const DICE_COMMAND = '/dice';
export const DICE_MIN_SIDES = 2;
export const DICE_MAX_SIDES = 20;
export const DEFAULT_DICE_MAX_SIDES = 20;

export const DEFAULT_DICE_SYSTEM_PROMPT =
  'During the conversation, you may encounter <system-reminder> tags at the start of user messages containing a dice roll result (e.g., 1 to 20); the lower the rolled number, the higher the risk of failure in any action, and vice versa — the higher the number, the greater the chance of success.';

/**
 * Clamps the configured maximum dice face count to the supported [2, 20] range.
 */
export function clampDiceMaxSides(value) {
  const num = Number.parseInt(value, 10);
  if (!Number.isFinite(num)) return DEFAULT_DICE_MAX_SIDES;
  return Math.min(DICE_MAX_SIDES, Math.max(DICE_MIN_SIDES, num));
}

/**
 * Rolls a random integer from 1 to maxSides (clamped to 2..20) with no animation.
 */
export function rollDice(maxSides = DEFAULT_DICE_MAX_SIDES) {
  const sides = clampDiceMaxSides(maxSides);
  const value = Math.floor(Math.random() * sides) + 1;
  return { value, maxSides: sides };
}

/**
 * Formats an OpenCode-style <system-reminder> XML tag containing the dice result.
 */
export function formatDiceSystemReminder(diceRoll) {
  if (!diceRoll || diceRoll.value == null) return '';
  const sides = clampDiceMaxSides(diceRoll.maxSides);
  const value = Math.min(sides, Math.max(1, Number.parseInt(diceRoll.value, 10) || 1));
  return `<system-reminder>\nDice rolled: ${value} (range: 1-${sides})\n</system-reminder>`;
}

/**
 * Prepends the <system-reminder> dice tag right before the user's message text.
 */
export function injectDiceReminderIntoUserMessage(content, diceRoll) {
  const reminder = formatDiceSystemReminder(diceRoll);
  if (!reminder) return content;
  const text = content == null ? '' : String(content);
  return text ? `${reminder}\n\n${text}` : reminder;
}

/**
 * Resolves the dice tool prompt line to prepend at the start of the system prompt.
 */
export function getDiceSystemPromptAddition(settings) {
  const src = settings || {};
  if (src.dice_prompt_enabled === false) return '';
  const raw = src.dice_system_prompt !== undefined ? src.dice_system_prompt : DEFAULT_DICE_SYSTEM_PROMPT;
  return String(raw || '').trim();
}
