import {
  TEAM_REQUEST_ANSWERS_MAX,
  TEAM_ROLE_LABELS,
  TEAM_WAVE_ORDER_MESSAGE,
  type TeamAdvanceMode,
  type TeamRequest,
  type TeamRequestOptions,
} from '@atlas/contracts';
import { Play, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { api, errorMessage, unwrap } from '@/api';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { instanceOptions, instanceValue, parseInstance } from '../format';
import { WAVE_CHOICES, WAVE_ALONE, checkPlanWaves, parseWaveValue, waveValue } from '../plan-waves';

/**
 * The leader's plan (PLAN-066): how many agents and what each does. The user picks the AI
 * instance of each agent, may leave agents out (their tasks go to the previous agent),
 * answers the leader's questions to plan again, and starts the team.
 */
export function TeamPlanView({
  request,
  options,
  onChanged,
}: {
  request: TeamRequest;
  options: TeamRequestOptions | null;
  onChanged: (request: TeamRequest) => void;
}) {
  const plan = request.plan!;
  const leaderInstance = instanceValue(request.leader);
  const choices = instanceOptions(options);
  const [instances, setInstances] = useState<Record<string, string>>(() =>
    Object.fromEntries(plan.agents.map((agent) => [agent.key, leaderInstance])),
  );
  const [kept, setKept] = useState<Set<string>>(() => new Set(plan.agents.map((a) => a.key)));
  const [advance, setAdvance] = useState<TeamAdvanceMode>('automatic');
  // The user's waves (SDD-028); an agent absent here keeps the leader's wave.
  const [waves, setWaves] = useState<Record<string, number | null>>({});
  const waveCheck = useMemo(() => checkPlanWaves(plan, kept, waves), [plan, kept, waves]);
  // As the Engine reads it: only waves of kept agents are sent.
  const wavesChosen = plan.agents.some((agent) => kept.has(agent.key) && agent.key in waves);
  // The Engine refuses the user's grouping when it breaks a rule; the leader's is fixed by it.
  const wavesBlocked = wavesChosen && (!waveCheck.ordered || waveCheck.overlaps.length > 0);
  // Worktrees (PLAN-067): isolated by default in Git projects (Q3); a request that already
  // has one keeps it.
  const git = options?.git ?? null;
  const hasWorktree = request.worktreeId !== null;
  const [isolated, setIsolated] = useState(git !== null || hasWorktree);
  const [baseBranch, setBaseBranch] = useState(git?.currentBranch ?? git?.branches[0] ?? '');
  const [setupCommand, setSetupCommand] = useState(git?.suggestedSetupCommand ?? '');
  const preparing = request.preparation !== null && request.preparation.failure === null;
  const [answers, setAnswers] = useState(request.answers ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One id per confirmation: a repeated click starts the same team.
  const executionRequestId = useMemo(() => crypto.randomUUID(), []);

  const act = async (work: () => Promise<TeamRequest>) => {
    setBusy(true);
    setError(null);
    try {
      onChanged(await work());
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const run = () =>
    act(() =>
      unwrap(
        api().teamRequests.execute({
          id: request.id,
          executionRequestId,
          advance,
          agents: plan.agents
            .filter((agent) => kept.has(agent.key))
            .map((agent) => ({
              key: agent.key,
              ...parseInstance(instances[agent.key]!),
              ...(agent.key in waves ? { wave: waves[agent.key]! } : {}),
            })),
          worktree: isolated
            ? {
                ...(hasWorktree || baseBranch === '' ? {} : { baseBranch }),
                setupCommand: setupCommand.trim() === '' ? null : setupCommand.trim(),
              }
            : null,
        }),
      ),
    );

  const taskCount = plan.agents.reduce((total, agent) => total + agent.tasks.length, 0);

  return (
    <div className="flex flex-col gap-4" data-testid="team-plan">
      <section className="flex flex-col gap-1" aria-labelledby="team-plan-summary">
        <h3 id="team-plan-summary" className="text-sm font-semibold">
          The leader recommends {plan.agents.length} {plan.agents.length === 1 ? 'agent' : 'agents'}{' '}
          for {taskCount} {taskCount === 1 ? 'task' : 'tasks'}
        </h3>
        <p className="text-sm whitespace-pre-wrap">{plan.summary}</p>
      </section>

      {plan.warnings.length > 0 && (
        <Alert role="status">
          <AlertDescription>
            <ul className="list-disc pl-4 text-xs">
              {plan.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <ol className="flex flex-col gap-3" aria-label="Agents">
        {plan.agents.map((agent, index) => {
          const included = kept.has(agent.key);
          return (
            <li
              key={agent.key}
              className="flex flex-col gap-2 rounded-lg border p-3"
              data-testid="team-plan-agent"
              data-included={included}
            >
              <div className="flex flex-wrap items-center gap-2">
                <Checkbox
                  id={`team-agent-${agent.key}`}
                  checked={included}
                  disabled={busy || (included && kept.size === 1)}
                  onCheckedChange={(checked) =>
                    setKept((current) => {
                      const next = new Set(current);
                      if (checked === true) next.add(agent.key);
                      else next.delete(agent.key);
                      return next;
                    })
                  }
                  aria-label={`Include agent ${index + 1}, ${TEAM_ROLE_LABELS[agent.role]}`}
                />
                <Label htmlFor={`team-agent-${agent.key}`} className="min-w-0 flex-1 font-medium">
                  Agent {index + 1} · {TEAM_ROLE_LABELS[agent.role]}
                </Label>
                <Select
                  value={instances[agent.key]}
                  disabled={busy || !included}
                  onValueChange={(value) =>
                    setInstances((current) => ({ ...current, [agent.key]: value }))
                  }
                >
                  <SelectTrigger
                    className="h-8 w-full sm:w-80"
                    aria-label={`AI instance of agent ${index + 1}`}
                    data-testid="team-plan-instance"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.map((choice) => (
                      <SelectItem
                        key={choice.value}
                        value={choice.value}
                        disabled={choice.disabled}
                      >
                        {choice.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={waveValue(agent.key in waves ? waves[agent.key] : agent.wave)}
                  disabled={busy || !included}
                  onValueChange={(value) =>
                    setWaves((current) => ({ ...current, [agent.key]: parseWaveValue(value) }))
                  }
                >
                  <SelectTrigger
                    className="h-8 w-full sm:w-32"
                    aria-label={`When agent ${index + 1} runs`}
                    data-testid="team-plan-wave"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WAVE_CHOICES.map((value) => (
                      <SelectItem key={value} value={value}>
                        {value === WAVE_ALONE ? 'Alone' : `Wave ${value}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {!included && (
                <p className="text-muted-foreground text-xs">
                  Left out: its tasks go to the agent before it.
                </p>
              )}
              <p className="text-muted-foreground text-xs">{agent.reason}</p>
              <details className="text-xs">
                <summary className="cursor-pointer select-none">
                  Assignment and {agent.tasks.length} {agent.tasks.length === 1 ? 'task' : 'tasks'}
                </summary>
                <p className="mt-2 whitespace-pre-wrap">{agent.brief}</p>
                <ol className="mt-2 flex list-decimal flex-col gap-2 pl-4">
                  {agent.tasks.map((task) => (
                    <li key={task.title}>
                      <p className="font-medium">{task.title}</p>
                      <p className="whitespace-pre-wrap">{task.objective}</p>
                      {task.acceptanceCriteria.length > 0 && (
                        <ul className="text-muted-foreground list-disc pl-4">
                          {task.acceptanceCriteria.map((criterion) => (
                            <li key={criterion}>{criterion}</li>
                          ))}
                        </ul>
                      )}
                      {task.files.length > 0 && (
                        <p className="text-muted-foreground font-mono break-all">
                          {task.files.join(', ')}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            </li>
          );
        })}
      </ol>

      {(!waveCheck.ordered || waveCheck.overlaps.length > 0) && (
        <Alert
          variant={wavesBlocked ? 'destructive' : 'default'}
          role={wavesBlocked ? 'alert' : 'status'}
          data-testid="team-plan-wave-warning"
        >
          <AlertDescription>
            <ul className="list-disc pl-4 text-xs">
              {!waveCheck.ordered && <li>{TEAM_WAVE_ORDER_MESSAGE}</li>}
              {waveCheck.overlaps.map((message) => (
                <li key={message}>{message}</li>
              ))}
              {!wavesBlocked && <li>ATLAS runs these agents one after the other.</li>}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {plan.risks.length > 0 && (
        <section aria-labelledby="team-plan-risks">
          <h3 id="team-plan-risks" className="text-sm font-semibold">
            Risks
          </h3>
          <ul className="text-muted-foreground list-disc pl-4 text-xs">
            {plan.risks.map((risk) => (
              <li key={risk}>{risk}</li>
            ))}
          </ul>
        </section>
      )}

      {plan.questions.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="team-plan-questions">
          <h3 id="team-plan-questions" className="text-sm font-semibold">
            Questions from the leader
          </h3>
          <ul className="list-disc pl-4 text-xs">
            {plan.questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
          <Textarea
            value={answers}
            maxLength={TEAM_REQUEST_ANSWERS_MAX}
            onChange={(event) => setAnswers(event.target.value)}
            aria-label="Your answers to the leader"
            placeholder="Answer the questions; the leader plans again with your answers."
            className="min-h-24 text-xs"
            data-testid="team-plan-answers"
          />
          <Button
            variant="outline"
            className="self-start"
            disabled={busy || answers.trim() === ''}
            onClick={() =>
              void act(() => unwrap(api().teamRequests.analyze({ id: request.id, answers })))
            }
            data-testid="team-plan-replan"
          >
            <RefreshCw />
            Answer and plan again
          </Button>
        </section>
      )}

      <section
        className="flex flex-col gap-2 rounded-lg border p-3"
        aria-labelledby="team-plan-worktree"
        data-testid="team-plan-worktree"
      >
        <div className="flex items-center gap-2">
          <Checkbox
            id="team-plan-isolated"
            checked={isolated}
            disabled={busy || git === null || hasWorktree}
            onCheckedChange={(checked) => setIsolated(checked === true)}
          />
          <Label id="team-plan-worktree" htmlFor="team-plan-isolated" className="font-medium">
            Work in an isolated worktree
          </Label>
        </div>
        {git === null ? (
          <p className="text-muted-foreground text-xs">
            The project is not a Git repository: the team works in the project folder.
          </p>
        ) : hasWorktree ? (
          <p className="text-muted-foreground text-xs">
            This request already has a worktree; the team works there.
          </p>
        ) : isolated ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Select value={baseBranch} onValueChange={setBaseBranch} disabled={busy}>
              <SelectTrigger className="h-8 w-full sm:w-56" aria-label="Base branch">
                <SelectValue placeholder="Base branch" />
              </SelectTrigger>
              <SelectContent>
                {git.branches.map((branch) => (
                  <SelectItem key={branch} value={branch}>
                    From {branch}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              className="h-8 font-mono text-xs"
              value={setupCommand}
              onChange={(event) => setSetupCommand(event.target.value)}
              maxLength={1000}
              placeholder="Setup command (optional), e.g. pnpm install"
              aria-label="Setup command run in the worktree before the agents"
              disabled={busy}
            />
          </div>
        ) : (
          <p className="text-muted-foreground text-xs">
            The team works in the project folder; another team cannot work there at the same time.
          </p>
        )}
        {isolated && git !== null && (
          <p className="text-muted-foreground text-xs">
            A new branch and folder next to the project. Files Git does not track (such as .env) are
            not copied: add them in the setup command if the agents need them. Review and commit in
            the worktree, then merge it in the Worktrees tab.
          </p>
        )}
      </section>

      {request.preparation !== null && (
        <Alert
          variant={request.preparation.failure === null ? 'default' : 'destructive'}
          role="status"
          data-testid="team-plan-preparation"
        >
          <AlertDescription>
            {request.preparation.failure ??
              'Preparing the worktree: the setup command runs in Operations. The team starts when it finishes.'}
          </AlertDescription>
        </Alert>
      )}

      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        <Select value={advance} onValueChange={(value) => setAdvance(value as TeamAdvanceMode)}>
          <SelectTrigger className="h-8 w-full sm:w-72" aria-label="How agents follow each other">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="automatic">Next agent starts when one finishes</SelectItem>
            <SelectItem value="manual">Wait for me between agents</SelectItem>
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => void act(() => unwrap(api().teamRequests.analyze({ id: request.id })))}
        >
          <RefreshCw />
          Plan again
        </Button>
        <Button
          disabled={
            busy ||
            preparing ||
            wavesBlocked ||
            (isolated && !hasWorktree && git !== null && baseBranch === '')
          }
          onClick={() => void run()}
          data-testid="team-plan-run"
        >
          <Play />
          Run team
        </Button>
      </div>
      <p className="text-muted-foreground text-right text-xs">
        {waveCheck.parallel
          ? 'Agents of one wave work at the same time; the next agents start when the whole wave ended. Each agent has its own terminal'
          : 'Agents work one after another, each in its own terminal'}
        {isolated && git !== null ? ' in the worktree' : ' of this project'}.
      </p>
    </div>
  );
}
