import {
  TEAM_ATTENTION_MINUTES_MAX,
  TEAM_ATTENTION_MINUTES_MIN,
  type TeamPreferences,
} from '@atlas/contracts';
import { Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ApiError, api, errorMessage, unwrap } from '@/api';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { parseAttentionMinutes } from '../attention-minutes';

/**
 * AI Team preferences (SDD-028 Q3): after how many minutes a quiet member, or an ended member
 * nobody opened, asks for attention in the Agents console and in a notification.
 */
export function TeamSettingsSection() {
  const [saved, setSaved] = useState<TeamPreferences | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    unwrap(api().ai.teamPreferences()).then(
      (preferences) => {
        setSaved(preferences);
        setText(String(preferences.attentionMinutes));
      },
      (caught: unknown) => setError(errorMessage(caught)),
    );
  }, []);

  async function save() {
    const parsed = parseAttentionMinutes(text);
    if ('error' in parsed) {
      setFieldError(parsed.error);
      return;
    }
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      const preferences = await unwrap(
        api().ai.setTeamPreferences({ attentionMinutes: parsed.minutes }),
      );
      setSaved(preferences);
      setText(String(preferences.attentionMinutes));
      setStatus('Saved. It applies at the next check, within 30 seconds.');
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.issues[0]
          ? caught.issues[0].message
          : errorMessage(caught),
      );
    } finally {
      setBusy(false);
    }
  }

  const unchanged = saved !== null && text.trim() === String(saved.attentionMinutes);

  return (
    <section
      className="bg-card flex flex-col gap-4 rounded-lg border p-4"
      aria-labelledby="team-settings-title"
      data-testid="team-settings"
    >
      <div className="flex flex-col gap-1">
        <h2 id="team-settings-title" className="font-semibold">
          AI Team
        </h2>
        <p className="text-muted-foreground text-xs">
          A team member needs action when its terminal printed nothing for this long while it runs
          (it often waits for your answer), or when it ended and you did not open it. It is
          highlighted in Agents and you get one notification.
        </p>
      </div>
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription data-testid="team-settings-error">{error}</AlertDescription>
        </Alert>
      )}
      {saved === null ? (
        !error && <p className="text-muted-foreground text-sm">Loading…</p>
      ) : (
        <form
          className="flex flex-col gap-2"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Label htmlFor="team-attention-minutes">Ask for attention after (minutes)</Label>
          <div className="flex flex-wrap items-start gap-2">
            <Input
              id="team-attention-minutes"
              className="w-full sm:w-32"
              type="number"
              inputMode="numeric"
              min={TEAM_ATTENTION_MINUTES_MIN}
              max={TEAM_ATTENTION_MINUTES_MAX}
              step={1}
              value={text}
              aria-invalid={fieldError !== null}
              aria-describedby="team-attention-minutes-help"
              onChange={(event) => {
                setText(event.target.value);
                setFieldError(null);
                setStatus(null);
              }}
              data-testid="team-attention-minutes"
            />
            <Button type="submit" variant="secondary" disabled={busy || unchanged}>
              <Save />
              Save
            </Button>
          </div>
          <p
            id="team-attention-minutes-help"
            className={fieldError ? 'text-destructive text-xs' : 'text-muted-foreground text-xs'}
            role={fieldError ? 'alert' : undefined}
            data-testid="team-attention-minutes-help"
          >
            {fieldError ??
              `From ${TEAM_ATTENTION_MINUTES_MIN} to ${TEAM_ATTENTION_MINUTES_MAX} minutes; 5 by default.`}
          </p>
          {status && (
            <p className="text-success text-xs" role="status">
              {status}
            </p>
          )}
        </form>
      )}
    </section>
  );
}
