import {
  HOSTING_PULL_REQUEST_REFRESH_INTERVALS,
  type HostingPullRequestRefreshInterval,
  type HostingPullRequestSchedule,
  type HostingPullRequestSettings,
} from '@atlas/contracts';
import { useEffect, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { relativeTime } from '@/components/git/git-format';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { onTerminalLifecycle } from '@/terminal/state/terminal-events';

/**
 * Turns the automatic pull request refresh on or off and picks its interval (SDD-024 Task
 * 04 Milestones C and D, PLAN-064). While on, new review requests become notifications.
 */
export function AutoRefreshControl() {
  const [schedule, setSchedule] = useState<HostingPullRequestSchedule | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = () =>
      void unwrap(api().hosting.pullRequestSchedule()).then(
        (value) => active && setSchedule(value),
        (caught: unknown) => active && setError(errorMessage(caught)),
      );
    load();
    // Each refresh moves the next one.
    const unsubscribe = onTerminalLifecycle((event) => {
      if (event.type === 'pull-requests') load();
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const save = async (settings: HostingPullRequestSettings) => {
    setSaving(true);
    setError(null);
    try {
      setSchedule(await unwrap(api().hosting.setPullRequestSettings(settings)));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  if (schedule === null) return null;
  const { settings } = schedule;
  const backingOff =
    settings.autoRefresh &&
    schedule.currentDelayMinutes !== null &&
    schedule.currentDelayMinutes > settings.intervalMinutes;

  return (
    <div
      className="flex flex-col gap-1 rounded-lg border p-3 text-sm"
      data-testid="pull-requests-auto-refresh"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex items-center gap-2">
          <Checkbox
            id="pull-requests-auto-refresh"
            checked={settings.autoRefresh}
            disabled={saving}
            onCheckedChange={(checked) => void save({ ...settings, autoRefresh: checked === true })}
          />
          <Label htmlFor="pull-requests-auto-refresh">Refresh automatically every</Label>
        </div>
        <Select
          value={String(settings.intervalMinutes)}
          disabled={saving}
          onValueChange={(value) =>
            void save({
              ...settings,
              intervalMinutes: Number(value) as HostingPullRequestRefreshInterval,
            })
          }
        >
          <SelectTrigger
            className="h-8 w-32"
            aria-label="Automatic refresh interval"
            data-testid="pull-requests-interval"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {HOSTING_PULL_REQUEST_REFRESH_INTERVALS.map((minutes) => (
              <SelectItem key={minutes} value={String(minutes)}>
                {minutes} minutes
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-muted-foreground text-xs" data-testid="pull-requests-next-refresh">
        {settings.autoRefresh
          ? `New review requests for you are notified.${
              schedule.nextRefreshAt === null
                ? ''
                : ` Next refresh ${relativeTime(schedule.nextRefreshAt)}${
                    backingOff ? ', later than usual after provider errors' : ''
                  }.`
            }`
          : 'Off: ATLAS asks the providers only when you refresh.'}
      </p>
      {error && (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
