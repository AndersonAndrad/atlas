/**
 * Lets any view open the Agents console (SDD-028 C), optionally on one team member, without
 * passing callbacks through every component in between. The App listens once and switches to
 * the console.
 */
export interface AgentsOpenTarget {
  teamExecutionId?: string;
  /** The newest team of this task, when the team id is not known (AI Team requests). */
  taskId?: string;
  stageIndex?: number;
}

type Listener = (target: AgentsOpenTarget) => void;

const listeners = new Set<Listener>();

export function openInAgents(target: AgentsOpenTarget = {}): void {
  for (const listener of listeners) listener(target);
}

export function onOpenInAgents(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
