import type { JobOutputPage, JobPayload } from '@atlas/contracts';
import type { ProjectAuditService } from '@atlas/audit';
import type { TeamRequestService } from '@atlas/context';
import type {
  CreateJobRequest,
  JobExecutionContext,
  JobExecutionResult,
  JobExecutor,
  JobRecord,
  PreparedJob,
} from '@atlas/jobs';
import { LogBuffer, type PreflightLogStore } from '@atlas/preflight';
import { AtlasError, describeError, type Logger } from '@atlas/shared';
import { readJobOutput } from './job-log.js';

type AgentPayload = Extract<JobPayload, { type: 'AGENT' }>;

export interface AuditJobExecutorOptions {
  audits: () => ProjectAuditService;
  /** AI Team leaders (PLAN-066) also run as AGENT jobs. */
  teamRequests: () => TeamRequestService;
  /** Output of finished attempts: `<jobId>/<attempt>.json`. */
  logs: PreflightLogStore;
  /** Removes credentials from a line of output. */
  redact: (text: string) => string;
  logger: Logger;
}

/**
 * Runs the AGENT jobs: a project audit the user confirmed (SDD-026 FR-005) or an AI Team
 * leader's analysis (PLAN-066). The audit or team request service does the work; the job
 * gives it a queue, cancellation, progress and a redacted log. They are never retried: a
 * new audit or analysis is started instead.
 */
export class AuditJobExecutor implements JobExecutor {
  readonly type = 'AGENT' as const;
  readonly cancellable = true;
  readonly retryable = false;
  readonly notifiesOutcome = false;
  private readonly buffers = new Map<string, LogBuffer>();

  constructor(private readonly options: AuditJobExecutorOptions) {}

  duplicateKey(payload: JobPayload): string | null {
    if (payload.type !== 'AGENT') return null;
    return payload.kind === 'project-audit' ? payload.auditId : `team-plan:${payload.requestId}`;
  }

  async prepare(request: CreateJobRequest): Promise<PreparedJob> {
    if (request.type !== 'AGENT') throw new AtlasError('VALIDATION_FAILED');
    const prepared =
      request.kind === 'project-audit'
        ? await this.options.audits().jobPreparation(request.auditId)
        : await this.options.teamRequests().jobPreparation(request.requestId);
    const payload: AgentPayload =
      request.kind === 'project-audit'
        ? { type: 'AGENT', kind: 'project-audit', auditId: request.auditId }
        : { type: 'AGENT', kind: 'team-plan', requestId: request.requestId };
    return {
      title: prepared.title,
      description: null,
      projectId: prepared.projectId,
      workspacePath: prepared.workspacePath,
      payload,
    };
  }

  async execute(context: JobExecutionContext): Promise<JobExecutionResult> {
    const { job } = context;
    const { payload } = job;
    if (payload.type !== 'AGENT') throw new AtlasError('VALIDATION_FAILED');
    context.reference(
      payload.kind === 'project-audit'
        ? { type: 'project-audit', auditId: payload.auditId }
        : { type: 'team-plan', requestId: payload.requestId },
    );
    const key = `${job.id}:${context.attempt}`;
    const buffer = new LogBuffer(this.options.redact);
    this.buffers.set(key, buffer);
    try {
      const hooks = {
        signal: context.signal,
        log: (line: string) => {
          buffer.note(line);
          context.progress({});
        },
        output: (chunk: string) => {
          buffer.append('err', chunk);
          context.progress({});
        },
        progress: (stage: string) => context.progress({ stage, message: null }),
      };
      const result =
        payload.kind === 'project-audit'
          ? await this.options.audits().execute(payload.auditId, hooks)
          : await this.options.teamRequests().run(payload.requestId, hooks);
      return { status: result.status, errorSummary: result.errorSummary };
    } finally {
      buffer.finish();
      try {
        await this.options.logs.write(job.id, context.attempt, buffer.snapshot());
      } catch (error) {
        this.options.logger.warn('Background job log could not be saved', {
          jobId: job.id,
          error: describeError(error),
        });
      }
      this.buffers.delete(key);
    }
  }

  output(job: JobRecord, attempt: number, after: number, limit: number): Promise<JobOutputPage> {
    return readJobOutput(
      { job, attempt, after, limit },
      this.buffers.get(`${job.id}:${attempt}`),
      this.options.logs,
    );
  }

  removeLogs(jobId: string): Promise<void> {
    return this.options.logs.remove(jobId);
  }
}
