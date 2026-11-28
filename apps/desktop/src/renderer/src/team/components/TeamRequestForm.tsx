import {
  TEAM_REQUEST_CONTEXT_MAX,
  TEAM_REQUEST_TITLE_MAX,
  type TeamRequest,
  type TeamRequestOptions,
} from '@atlas/contracts';
import { Loader2, Save, Sparkles } from 'lucide-react';
import { useRef, useState } from 'react';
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

/** The leader a new request starts with: the project's latest one, else an available CLI. */
function defaultLeader(options: TeamRequestOptions | null): Instance {
  const available = options?.providers.find((item) => item.available)?.provider ?? 'claude';
  return options?.lastLeader ?? { provider: available, profileId: null };
}

/**
 * A new request, or the changes of one not analyzed yet (PLAN-066): the project (PLAN-071),
 * the leader, its account and what the team must do. "Save for later" keeps a draft without
 * calling any AI.
 */
export function TeamRequestForm({
  projects,
  projectId: initialProjectId,
  options: initialOptions,
  request,
  onSaved,
  onCancel,
}: {
  /** Registered projects; a new request picks one, an existing request keeps its own. */
  projects: readonly { id: string; name: string }[];
  projectId: string;
  /** Leader options of `projectId` already loaded, if any. */
  options: TeamRequestOptions | null;
  /** The request being edited; null for a new one. */
  request: TeamRequest | null;
  onSaved: (request: TeamRequest) => void;
  onCancel: () => void;
}) {
  const [projectId, setProjectId] = useState(request?.projectId ?? initialProjectId);
  // Options loaded after choosing another project; the given ones apply to `initialProjectId`.
  const [loadedOptions, setLoadedOptions] = useState<TeamRequestOptions | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [title, setTitle] = useState(request?.title ?? '');
  const [context, setContext] = useState(request?.context ?? '');
  // null follows the default leader of the options, which can arrive after the form opens.
  const [chosenLeader, setLeader] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only the options of the last chosen project apply.
  const optionsRequest = useRef(0);
  const options =
    projectId === initialProjectId ? (loadedOptions ?? initialOptions) : loadedOptions;
  const leader = chosenLeader ?? instanceValue(request?.leader ?? defaultLeader(options));
  const choices = instanceOptions(options);
  const unavailable = options?.providers.filter((item) => !item.available) ?? [];
  const valid = title.trim() !== '' && context.trim() !== '' && !loadingOptions;

  const chooseProject = async (next: string) => {
    if (next === projectId) return;
    const current = ++optionsRequest.current;
    setProjectId(next);
    setLoadedOptions(null);
    setLeader(null);
    setLoadingOptions(true);
    setError(null);
    try {
      const loaded = await unwrap(api().teamRequests.options(next));
      if (current !== optionsRequest.current) return;
      setLoadedOptions(loaded);
    } catch (caught) {
      if (current !== optionsRequest.current) return;
      setError(errorMessage(caught));
    } finally {
      if (current === optionsRequest.current) setLoadingOptions(false);
    }
  };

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
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
        <div className="flex min-w-0 flex-col gap-1.5">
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
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor="team-request-project">Project</Label>
          <Select
            value={projectId}
            onValueChange={(value) => void chooseProject(value)}
            // The project of a saved request cannot change.
            disabled={request !== null || saving}
          >
            <SelectTrigger
              id="team-request-project"
              className="w-full"
              data-testid="team-request-project"
            >
              <SelectValue placeholder="Choose a project" />
            </SelectTrigger>
            <SelectContent>
              {projects.map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="team-request-leader" className="flex items-center gap-1.5">
          Leader
          {loadingOptions && (
            <>
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              <span className="sr-only">Loading the leaders of the project</span>
            </>
          )}
        </Label>
        <Select value={leader} onValueChange={setLeader} disabled={loadingOptions}>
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
