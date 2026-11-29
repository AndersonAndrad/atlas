import { TEAM_ATTENTION_MINUTES_MAX, TEAM_ATTENTION_MINUTES_MIN } from '@atlas/contracts';

/**
 * Reads the "Ask for attention after (minutes)" field (SDD-028 Q3): a whole number of minutes
 * within the bounds the Engine accepts, or a message that says what to type.
 */
export function parseAttentionMinutes(text: string): { minutes: number } | { error: string } {
  const value = text.trim();
  const range = `${TEAM_ATTENTION_MINUTES_MIN} to ${TEAM_ATTENTION_MINUTES_MAX}`;
  if (value === '') return { error: `Enter a number of minutes from ${range}.` };
  if (!/^\d+$/.test(value)) return { error: `Use whole minutes, from ${range}.` };
  const minutes = Number(value);
  if (minutes < TEAM_ATTENTION_MINUTES_MIN || minutes > TEAM_ATTENTION_MINUTES_MAX) {
    return { error: `Choose from ${range} minutes.` };
  }
  return { minutes };
}
