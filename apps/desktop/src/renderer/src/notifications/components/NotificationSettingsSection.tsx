import type { NotificationPreferences } from '@atlas/contracts';
import { useEffect, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

/**
 * System notification preferences (SDD-009 Milestone B, PLAN-065): whether high priority
 * notifications also appear in the operating system while ATLAS is not in front, and
 * whether they hide their content (for example on a lock screen).
 */
export function NotificationSettingsSection() {
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    unwrap(api().notifications.preferences()).then(
      (value) => active && setPreferences(value),
      (caught: unknown) => active && setError(errorMessage(caught)),
    );
    return () => {
      active = false;
    };
  }, []);

  const save = async (next: NotificationPreferences) => {
    setSaving(true);
    setError(null);
    try {
      setPreferences(await unwrap(api().notifications.setPreferences(next)));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="bg-card flex flex-col gap-3 rounded-lg border p-4"
      aria-labelledby="notification-settings-title"
      data-testid="notification-settings"
    >
      <h2 id="notification-settings-title" className="font-semibold">
        Notifications
      </h2>
      {preferences === null ? (
        <p className="text-muted-foreground text-sm">{error ?? 'Loading…'}</p>
      ) : (
        <>
          <div className="flex items-start gap-2">
            <Checkbox
              id="notification-system"
              className="mt-0.5"
              checked={preferences.systemNotifications}
              disabled={saving}
              onCheckedChange={(checked) =>
                void save({ ...preferences, systemNotifications: checked === true })
              }
            />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="notification-system">System notifications</Label>
              <p className="text-muted-foreground text-xs">
                Notifications that need action and errors also appear in the system while ATLAS is
                not in front. Clicking one opens it in ATLAS.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Checkbox
              id="notification-hide-content"
              className="mt-0.5"
              checked={preferences.hideContent}
              disabled={saving || !preferences.systemNotifications}
              onCheckedChange={(checked) =>
                void save({ ...preferences, hideContent: checked === true })
              }
            />
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="notification-hide-content">Hide content</Label>
              <p className="text-muted-foreground text-xs">
                System notifications only say that something needs attention, without titles of
                commits, pull requests or projects, for example on a lock screen.
              </p>
            </div>
          </div>
          {error && (
            <p className="text-destructive text-xs" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
