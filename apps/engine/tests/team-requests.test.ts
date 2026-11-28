import path from 'node:path';
import type {
  BackgroundJob,
  JobExecutionReference,
  TeamRequest,
  TeamRequestOptions,
} from '@atlas/contracts';
import type { TeamRequestService } from '@atlas/context';
import { noopLogger } from '@atlas/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTempDir } from '../../../tests/support/temp.js';
import { FilePreflightLogStore } from '../src/adapters/preflight-storage.js';
import { AuditJobExecutor } from '../src/jobs/audit-executor.js';
import { createEngine, type Engine } from '../src/index.js';

const REQUEST = '00000000-0000-4000-8000-0000000000f1';

describe('AI Team leader jobs (PLAN-066)', () => {
  let temp: ReturnType<typeof createTempDir>;
  beforeEach(() => {
    temp = createTempDir();
  });
  afterEach(() => temp.cleanup());

  it('runs a team-plan AGENT job through the team request service, with its log', async () => {
    const calls: string[] = [];
    const executor = new AuditJobExecutor({
      audits: () => {
        throw new Error('not an audit');
      },
      teamRequests: () =>
        ({
          jobPreparation: async (id: string) => {
            calls.push(`prepare:${id}`);
            return { title: 'Team plan: Prefs', projectId: 'p', workspacePath: '/w' };
          },
          run: async (id: string, hooks: { log(line: string): void }) => {
            calls.push(`run:${id}`);
            hooks.log('ATLAS: token sk-abc123 used');
            return { status: 'COMPLETED', errorSummary: '2 agents planned.' };
          },
        }) as unknown as TeamRequestService,
      logs: new FilePreflightLogStore(path.join(temp.dir, 'logs')),
      redact: (text) => text.replace(/sk-[a-z0-9]+/g, '[redacted]'),
      logger: noopLogger,
    });
    const prepared = await executor.prepare({
      type: 'AGENT',
      kind: 'team-plan',
      requestId: REQUEST,
      priority: 'NORMAL',
    });
    expect(prepared).toMatchObject({
      title: 'Team plan: Prefs',
      payload: { type: 'AGENT', kind: 'team-plan', requestId: REQUEST },
    });
    expect(executor.duplicateKey(prepared.payload)).toBe(`team-plan:${REQUEST}`);
    const references: JobExecutionReference[] = [];
    const job = {
      id: '00000000-0000-4000-8000-0000000000f2',
      payload: prepared.payload,
    } as unknown as BackgroundJob;
    const result = await executor.execute({
      job,
      attempt: 1,
      signal: new AbortController().signal,
      progress: () => undefined,
      reference: (reference) => references.push(reference),
    });
    expect(result).toEqual({ status: 'COMPLETED', errorSummary: '2 agents planned.' });
    expect(references).toEqual([{ type: 'team-plan', requestId: REQUEST }]);
    expect(calls).toEqual([`prepare:${REQUEST}`, `run:${REQUEST}`]);
    const output = await executor.output(job as never, 1, -1, 50);
    expect(JSON.stringify(output)).toContain('[redacted]');
    expect(JSON.stringify(output)).not.toContain('sk-abc123');
  });
});

describe('Engine AI Team requests (PLAN-066)', () => {
  let temp: ReturnType<typeof createTempDir>;
  let engine: Engine;
  let projectId: string;

  beforeEach(async () => {
    temp = createTempDir();
    engine = createEngine({ dataDir: path.join(temp.dir, 'data'), component: 'test' });
    projectId = (await engine.createProject({ name: 'api', workspacePath: temp.dir })).id;
  });
  afterEach(async () => {
    await engine.shutdown();
    temp.cleanup();
  });

  it('keeps drafts, refuses the CLI and explains that leaders run only in the desktop app', async () => {
    const { createEngineDispatcher } = await import('../src/rpc/dispatcher.js');
    const dispatcher = createEngineDispatcher(engine);
    await expect(dispatcher.call('teamRequests.list', [{ projectId }], 'cli')).rejects.toBeTruthy();
    const draft = (await dispatcher.call(
      'teamRequests.create',
      [
        {
          projectId,
          title: 'Prefs',
          context: 'password=hunter2 do it',
          leader: { provider: 'claude', profileId: null },
          analyze: false,
        },
      ],
      'desktop',
    )) as TeamRequest;
    expect(draft).toMatchObject({ status: 'DRAFT' });
    expect(draft.context).not.toContain('hunter2');
    await expect(
      dispatcher.call('teamRequests.analyze', [{ id: draft.id }], 'desktop'),
    ).rejects.toMatchObject({ message: 'Team leaders run only in the ATLAS desktop app.' });
    const options = (await dispatcher.call(
      'teamRequests.options',
      [{ projectId }],
      'desktop',
    )) as TeamRequestOptions;
    expect(options.lastLeader).toEqual({ provider: 'claude', profileId: null });
    expect(await dispatcher.call('teamRequests.list', [{ projectId }], 'desktop')).toHaveLength(1);
    await dispatcher.call('teamRequests.remove', [draft.id], 'desktop');
    expect(await dispatcher.call('teamRequests.list', [{ projectId }], 'desktop')).toEqual([]);
  });
});
