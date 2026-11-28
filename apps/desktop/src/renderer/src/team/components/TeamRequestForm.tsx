import {
  TEAM_REQUEST_CONTEXT_MAX,
  TEAM_REQUEST_TITLE_MAX,
  type TeamRequest,
  type TeamRequestOptions,
} from '@atlas/contracts';
import { Save, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { instanceOptions, instanceValue, parseInstance, type Instance } from '../format';

/**
 * A new request, or the changes of one not analyzed yet (PLAN-066): the leader, its account
 * and what the team must do. "Save for later" keeps a draft without calling any AI.
 */
export function TeamRequestForm({
  projectId,
  options,
  request,
  onSaved,
  onCancel,
}: {
  projectId: string;
  options: TeamRequestOptions | null;
  /** The request being edited; null for a new one. */
  request: TeamRequest | null;
  onSaved: (request: TeamRequest) => void;
  onCancel: () => void;
}) {
  const available = options?.providers.find((item) => item.available)?.provider ?? 'claude';
  const initialLeader: Instance = request?.leader ??
    options?.lastLeader ?? { provider: available, profileId: null };
  const [title, setTitle] = useState(request?.title ?? '');
  const [context, setContext] = useState(request?.context ?? '');
  const [leader, setLeader] = useState(instanceValue(initialLeader));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = instanceOptions(options);
  const unavailable = options?.providers.filter((item) => !item.available) ?? [];
  const valid = title.trim() !== '' && context.trim() !== '';

  const save = async (analyze: boolean) => {
    setSaving(true);
    setError(null);
    try {
      const chosen = parseInstance(leader);
      let saved: TeamRequest;
      if (request === null) {
        saved = await unwrap(
          api().teamRequests.create({ projectId, title, context, leader: chosen, analyze }),
        );
      } else {
        saved = await unwrap(
          api().teamRequests.update({ id: request.id, title, context, leader: chosen }),
        );
        if (analyze) saved = await unwrap(api().teamRequests.analyze({ id: saved.id }));
      }
      onSaved(saved);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) void save(true);
      }}
      data-testid="team-request-form"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="team-request-title">Title</Label>
        <Input
          id="team-request-title"
          value={title}
          maxLength={TEAM_REQUEST_TITLE_MAX}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="e.g. Notification preferences per project"
          autoFocus
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="team-request-leader">Leader</Label>
        <Select value={leader} onValueChange={setLeader}>
          <SelectTrigger
            id="team-request-leader"
            className="w-full sm:w-96"
            data-testid="team-request-leader"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value} disabled={choice.disabled}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">
          The leader only reads the project: it plans the agents and their tasks and changes
          nothing.
          {unavailable.map((item) => ` ${item.reason ?? ''}`).join('')}
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="team-request-context">What do you need?</Label>
        <Textarea
          id="team-request-context"
          value={context}
          maxLength={TEAM_REQUEST_CONTEXT_MAX}
          onChange={(event) => setContext(event.target.value)}
          className="min-h-56 font-mono text-xs"
          placeholder="Describe the goal, the rules to follow and what is done, as you would to a team lead."
        />
        <p className="text-muted-foreground flex flex-wrap justify-between gap-2 text-xs">
          <span>Passwords and tokens are masked before saving. Do not paste personal data.</span>
          <span>
            {context.length.toLocaleString()} / {TEAM_REQUEST_CONTEXT_MAX.toLocaleString()}
          </span>
        </p>
      </div>
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={saving || !valid}
          onClick={() => void save(false)}
          data-testid="team-request-save"
        >
          <Save />
          Save for later
        </Button>
        <Button type="submit" disabled={saving || !valid} data-testid="team-request-analyze">
          <Sparkles />
          Analyze now
        </Button>
      </div>
    </form>
  );
}
