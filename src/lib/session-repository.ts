import type { AgentType, PiSurface, SessionWorkspace, TabConfig, TerminalMode } from '../types';
import { normalizeTrackedClones, type TrackedClone } from './clone-targets';
import { mergeNeedsRetry, snapshotPattern, type SessionShutdown } from './session-shutdown';
import type { SessionAuthority, AuthoritySession } from './session-authority';
import { createLogger } from './logger';

const logger = createLogger('session-repository');

function logHermesFailure(sessionId: string, generation: number, job: SessionShutdown) {
  logger.error('Hermes consolidation failed', undefined, {
    sessionId, generation, intent: job.intent,
    attempt: job.sourceGeneration !== undefined ? 'retry' : job.delete ? 'delete' : job.idle ? 'idle-stop' : 'stop',
    diagnostic: job.mergeDiagnostic ?? 'shutdown:unclassified',
  });
}

type SessionLifecycleState = 'stopped' | 'starting' | 'running' | 'unreachable' | 'stopping';
export interface D1Session extends AuthoritySession {
  name: string;
  createdAt: string;
  lastAccessedAt: string;
  agentType?: AgentType;
  workspace: SessionWorkspace;
  terminalMode: TerminalMode;
  piSurface?: PiSurface;
  effectivePiSurface?: PiSurface;
  piSurfaceReceiptSequence?: number;
  tabConfig?: TabConfig[];
  clone?: { repo: string; ref?: string };
  clones?: TrackedClone[];
  lifecycleGeneration: number;
  responseRevision: number;
  observationSequence: number;
  lastStartedAt?: string;
  lastActiveAt?: string;
  transitionedAt?: string;
  lifecycleReason?: string;
  editorReady: boolean;
  editorReadyError: boolean;
  cpu?: string;
  memory?: string;
  disk?: string;
  transcriptBytes?: number;
  syncStatus?: string;
  metricsObservedAt?: string;
  lastInputAt?: string;
  unreachableIncidentId?: string;
  unreachableFirstObservedAt?: string;
  unreachableDeadlineMs?: number;
  terminationIntentId?: string;
  terminationGeneration?: number;
  terminationClaimedAt?: string;
  terminationSignalAcceptedAt?: string;
  boundaryActivityId?: string;
  shutdown?: SessionShutdown;
  mergedSnapshotId?: string;
}

type SessionRow = Record<string, string | number | null>;
const json = <T>(value: string | null): T | undefined => value ? JSON.parse(value) as T : undefined;
const optional = (value: string | null): string | undefined => value ?? undefined;

// Bare snapshot IDs were issued by the versioned predecessor and cannot authorize fixed-master reseeding.
const fixedMasterReceiptPrefix = 'fixed:';

function fromRow(row: SessionRow): D1Session {
  const stored = row.hermes_merged_snapshot;
  const mergedSnapshotId = typeof stored === 'string' && stored.startsWith(fixedMasterReceiptPrefix)
    ? stored.slice(fixedMasterReceiptPrefix.length) : '';
  // A receipt written before 0007 still identifies the current live writer.
  // A saved preference by itself does not.
  const piSurfaceReceiptSequence = row.pi_surface_generation === row.lifecycle_generation
    && typeof row.pi_surface_sequence === 'number' && row.pi_surface_sequence > 0 ? row.pi_surface_sequence : undefined;
  const confirmedLiveReceipt = (row.lifecycle_state === 'running' || row.lifecycle_state === 'unreachable')
    && piSurfaceReceiptSequence !== undefined;
  const effectivePiSurface = row.effective_pi_surface ?? (confirmedLiveReceipt ? row.pi_surface : undefined);
  return {
    ownerKey: String(row.owner_key), sessionId: String(row.session_id), name: String(row.name),
    createdAt: String(row.created_at), lastAccessedAt: String(row.last_accessed_at),
    agentType: optional(row.agent_type as string | null) as AgentType | undefined,
    workspace: row.workspace as SessionWorkspace, terminalMode: row.terminal_mode as TerminalMode,
    ...(row.pi_surface === 'terminal' || row.pi_surface === 'chat' ? { piSurface: row.pi_surface } : {}),
    ...(effectivePiSurface === 'terminal' || effectivePiSurface === 'chat' ? { effectivePiSurface } : {}),
    ...(piSurfaceReceiptSequence !== undefined ? { piSurfaceReceiptSequence } : {}),
    tabConfig: json<TabConfig[]>(row.tab_config_json as string | null),
    clone: json<{ repo: string; ref?: string }>(row.clone_json as string | null),
    clones: json<TrackedClone[]>(row.clones_json as string | null),
    lifecycleState: row.lifecycle_state as SessionLifecycleState,
    lifecycleGeneration: Number(row.lifecycle_generation), responseRevision: Number(row.response_revision), observationSequence: Number(row.observation_sequence),
    // Existing live generations predate the explicit start stamp. The running
    // transition clock is their start; a stopped transition is their exit.
    lastStartedAt: optional(row.last_started_at as string | null)
      ?? (row.lifecycle_state === 'running' ? optional(row.transitioned_at as string | null) : undefined),
    lastActiveAt: optional(row.last_active_at as string | null),
    transitionedAt: optional(row.transitioned_at as string | null),
    lifecycleReason: optional(row.lifecycle_reason as string | null),
    editorReady: row.editor_ready === 1, editorReadyError: row.editor_ready_error === 1,
    transcriptBytes: typeof row.transcript_bytes === 'number' ? row.transcript_bytes : undefined,
    cpu: optional(row.cpu as string | null), memory: optional(row.memory as string | null), disk: optional(row.disk as string | null),
    syncStatus: optional(row.sync_status as string | null), metricsObservedAt: optional(row.metrics_observed_at as string | null), lastInputAt: optional(row.last_input_at as string | null),
    unreachableIncidentId: optional(row.unreachable_incident_id as string | null), unreachableFirstObservedAt: optional(row.unreachable_first_observed_at as string | null),
    unreachableDeadlineMs: row.unreachable_deadline_ms === null ? undefined : Number(row.unreachable_deadline_ms),
    terminationIntentId: optional(row.termination_intent_id as string | null), terminationGeneration: row.termination_generation === null ? undefined : Number(row.termination_generation),
    terminationClaimedAt: optional(row.termination_claimed_at as string | null),
    terminationSignalAcceptedAt: optional(row.termination_signal_accepted_at as string | null),
    boundaryActivityId: optional(row.boundary_activity_id as string | null),
    ...(snapshotPattern.test(mergedSnapshotId) ? { mergedSnapshotId } : {}),
    ...(row.shutdown_json ? { shutdown: json<SessionShutdown>(row.shutdown_json as string | null) } : {}),
  };
}

export class D1SessionRepository implements SessionAuthority {
  constructor(private readonly db: D1Database) {}

  async isAdmissionOpen(): Promise<boolean> {
    return (await this.db.prepare('SELECT state FROM session_cutover WHERE id = 1').first<{ state: string }>())?.state === 'complete';
  }

  async create(session: Omit<D1Session, 'lifecycleState' | 'lifecycleGeneration' | 'responseRevision' | 'observationSequence' | 'editorReady' | 'editorReadyError'>): Promise<D1Session> {
    const now = session.createdAt;
    const result = await this.db.prepare(`INSERT INTO runtime_sessions
      (owner_key, session_id, name, created_at, last_accessed_at, agent_type, workspace, terminal_mode,
       tab_config_json, clone_json, clones_json, lifecycle_state, lifecycle_generation, response_revision,
       observation_sequence, editor_ready, editor_ready_error, transitioned_at, pi_surface)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'stopped', 0, 0, -1, 0, 0, ?4, ?12
      WHERE EXISTS (SELECT 1 FROM session_cutover WHERE id=1 AND state='complete')`)
      .bind(session.ownerKey, session.sessionId, session.name, now, session.lastAccessedAt, session.agentType ?? null,
        session.workspace, session.terminalMode, session.tabConfig ? JSON.stringify(session.tabConfig) : null,
        session.clone ? JSON.stringify(session.clone) : null, session.clones ? JSON.stringify(session.clones) : null,
        session.piSurface ?? null).run();
    if (result.meta.changes !== 1) throw new Error('Session admission is closed');
    return {
      ...session,
      lifecycleState: 'stopped',
      lifecycleGeneration: 0,
      responseRevision: 0,
      observationSequence: -1,
      editorReady: false,
      editorReadyError: false,
    };
  }

  async getSession(ownerKey: string, sessionId: string): Promise<D1Session | null> {
    const row = await this.db.prepare('SELECT * FROM runtime_sessions WHERE owner_key=?1 AND session_id=?2').bind(ownerKey, sessionId).first<SessionRow>();
    return row ? fromRow(row) : null;
  }

  private catalog(ownerKey: string) {
    return this.db.prepare('SELECT * FROM runtime_sessions WHERE owner_key=?1 ORDER BY last_accessed_at DESC, session_id ASC').bind(ownerKey);
  }

  async listSessions(ownerKey: string): Promise<D1Session[]> {
    return (await this.catalog(ownerKey).all<SessionRow>()).results.map(fromRow);
  }

  /** Fence the optional saved-size observation against Start, Delete, configuration
   * changes and live metrics. Read the resulting catalog in the same transaction:
   * the first list must outrank an earlier, concurrent batch-status response. */
  async projectSavedSizes(ownerKey: string, sessions: D1Session[], sizes: Map<string, number>): Promise<D1Session[]> {
    const updates: D1PreparedStatement[] = [];
    for (const session of sessions) {
      const bytes = sizes.get(session.sessionId);
      if (session.ownerKey !== ownerKey || bytes === undefined || bytes === session.transcriptBytes) continue;
      updates.push(this.db.prepare(`UPDATE runtime_sessions SET transcript_bytes=?5, response_revision=response_revision+1
        WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND response_revision=?4
          AND (lifecycle_state='stopped' OR (lifecycle_state='running' AND transcript_bytes IS NULL))`)
        .bind(ownerKey, session.sessionId, session.lifecycleGeneration, session.responseRevision, bytes));
    }
    if (!updates.length) return sessions;
    const result = await this.db.batch<SessionRow>([...updates, this.catalog(ownerKey)]);
    return result[updates.length].results.map(fromRow);
  }

  async start(ownerKey: string, sessionId: string, transitionedAt: string, expectedGeneration?: number,
    resume?: SessionShutdown, piLaunch?: 'saved' | 'terminal'): Promise<D1Session | null> {
    const mergedSnapshot = resume?.phase === 'merged' && resume.mergeVerified && !mergeNeedsRetry(resume) ? resume.snapshotId : undefined;
    const uncertain = resume?.phase === 'uncertain' ? { ...resume, resumed: true, delete: false } : null;
    const row = await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_state='starting',
      lifecycle_generation=lifecycle_generation+1, response_revision=response_revision+1,
      observation_sequence=-1, editor_ready=0, editor_ready_error=0,
      cpu=NULL, memory=NULL, disk=NULL, metrics_observed_at=NULL,
      effective_pi_surface=CASE ?5 WHEN 'saved' THEN COALESCE(pi_surface, 'terminal') WHEN 'terminal' THEN 'terminal' END,
      last_started_at=?3, transcript_bytes=NULL, transitioned_at=?3, lifecycle_reason=NULL${uncertain ? ', shutdown_json=?7' : resume ? ', shutdown_json=NULL, shutdown_order=NULL' : ''}${mergedSnapshot ? ', hermes_merged_snapshot=?7' : ''}
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_state='stopped'
        AND (?4 IS NULL OR lifecycle_generation=?4)
        AND termination_intent_id IS NULL AND boundary_activity_id IS NULL
        AND EXISTS (SELECT 1 FROM session_cutover WHERE id=1 AND state='complete')
        ${resume ? 'AND shutdown_json=?6' : ''}
      RETURNING *`).bind(ownerKey, sessionId, transitionedAt, expectedGeneration ?? null, piLaunch ?? null,
        ...(resume ? [JSON.stringify(resume)] : []), ...(uncertain ? [JSON.stringify(uncertain)] : mergedSnapshot ? [fixedMasterReceiptPrefix + mergedSnapshot] : [])).first<SessionRow>();
    return row ? fromRow(row) : null;
  }

  async recordPiSurface(owner: string, id: string, generation: number, sequence: number, surface: PiSurface,
    terminationIntent?: string): Promise<boolean> {
    if (!Number.isSafeInteger(generation) || generation < 1 || !Number.isSafeInteger(sequence) || sequence < 1) return false;
    const result = await this.db.prepare(`UPDATE runtime_sessions
      SET pi_surface=?5, effective_pi_surface=?5, pi_surface_generation=?3, pi_surface_sequence=?4, response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3
        AND ((lifecycle_state='running' AND termination_intent_id IS NULL AND ?6 IS NULL)
          OR (lifecycle_state='stopping' AND termination_intent_id=?6)) AND boundary_activity_id IS NULL
        AND agent_type='pi' AND workspace='terminal' AND terminal_mode='classic'
        AND (pi_surface_generation < ?3 OR (pi_surface_generation=?3 AND pi_surface_sequence < ?4))`)
      .bind(owner, id, generation, sequence, surface, terminationIntent ?? null).run();
    return result.meta.changes === 1;
  }

  async beginShutdownRetry(session: D1Session, next: SessionShutdown): Promise<D1Session | null> {
    const row = await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_state='starting',
      lifecycle_generation=lifecycle_generation+1, response_revision=response_revision+1,
      observation_sequence=-1, editor_ready=0, editor_ready_error=0,
      cpu=NULL, memory=NULL, disk=NULL, metrics_observed_at=NULL,
      transitioned_at=?5, lifecycle_reason=NULL, effective_pi_surface=NULL, shutdown_json=?6
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND shutdown_json=?4
        AND lifecycle_state='stopped' AND shutdown_order IS NOT NULL
        AND termination_intent_id IS NULL AND boundary_activity_id IS NULL
        AND EXISTS (SELECT 1 FROM session_cutover WHERE id=1 AND state='complete')
      RETURNING *`).bind(session.ownerKey, session.sessionId, session.lifecycleGeneration,
        JSON.stringify(session.shutdown), new Date().toISOString(), JSON.stringify(next)).first<SessionRow>();
    return row ? fromRow(row) : null;
  }

  async shutdownHead(owner: string): Promise<D1Session | null> {
    const row = await this.db.prepare(`SELECT * FROM runtime_sessions WHERE owner_key=?1
      AND shutdown_order IS NOT NULL ORDER BY shutdown_order LIMIT 1`).bind(owner).first<SessionRow>();
    return row ? fromRow(row) : null;
  }

  /** One CAS owns both FIFO placement and the public phase revision. */
  async updateShutdown(session: D1Session, next: SessionShutdown | undefined): Promise<boolean> {
    const place = next?.phase === 'queued' && (!session.shutdown || mergeNeedsRetry(session.shutdown));
    const retry = place && next?.sourceGeneration !== undefined;
    const hold = next && !['memory-not-merged', 'merged'].includes(next.phase);
    const result = await this.db.prepare(`UPDATE runtime_sessions SET shutdown_json=?5,
      shutdown_order=${place
        ? '(SELECT COALESCE(MAX(q.shutdown_order),0)+1 FROM runtime_sessions q WHERE q.owner_key=?1)'
        : hold ? 'shutdown_order' : 'NULL'}, response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND shutdown_json IS ?4
      ${place || next?.phase === 'retry-save' ? `AND lifecycle_state='${retry ? 'stopped' : 'running'}' AND termination_intent_id IS NULL` : ''}`)
      .bind(session.ownerKey, session.sessionId, session.lifecycleGeneration,
        session.shutdown ? JSON.stringify(session.shutdown) : null, next ? JSON.stringify(next) : null).run();
    const updated = result.meta.changes === 1;
    if (updated && next?.phase === 'memory-not-merged' && session.shutdown?.phase !== next.phase) {
      logHermesFailure(session.sessionId, session.lifecycleGeneration, next);
    }
    return updated;
  }

  async deleteAfterShutdown(session: D1Session, expectedRevision?: number): Promise<boolean> {
    const result = await this.db.prepare(`DELETE FROM runtime_sessions WHERE owner_key=?1 AND session_id=?2
      AND lifecycle_generation=?3 AND lifecycle_state='stopped' AND boundary_activity_id IS NULL AND shutdown_json=?4
      AND (?5 IS NULL OR response_revision=?5)`)
      .bind(session.ownerKey, session.sessionId, session.lifecycleGeneration, JSON.stringify(session.shutdown), expectedRevision ?? null).run();
    const deleted = result.meta.changes === 1;
    if (deleted && session.shutdown?.phase === 'finishing-pending') {
      logHermesFailure(session.sessionId, session.lifecycleGeneration, session.shutdown);
    }
    return deleted;
  }

  /** Exceptional-path read only: a missing acknowledgement is not permission to signal. */
  private async reconcileRuntime(ownerKey: string, sessionId: string): Promise<D1Session | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([this.getSession(ownerKey, sessionId), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('D1 lifecycle reconciliation deadline exceeded')), 10_000);
      })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  }

  /** UPDATE-only: retries join the first durable incident, never restart its deadline. */
  async observeUnreachable(ownerKey: string, sessionId: string, generation: number, sequence: number,
    incidentId: string, observedAtMs: number): Promise<D1Session | null> {
    try {
      await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_state='unreachable',
        unreachable_incident_id=COALESCE(unreachable_incident_id,?5),
        unreachable_first_observed_at=COALESCE(unreachable_first_observed_at,?6),
        unreachable_deadline_ms=COALESCE(unreachable_deadline_ms,?7),
        lifecycle_reason='host_transport_loss', observation_sequence=?4, response_revision=response_revision+1
        WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND ?4>observation_sequence
          AND lifecycle_state IN ('starting','running','unreachable') AND termination_intent_id IS NULL`)
        .bind(ownerKey, sessionId, generation, sequence, incidentId, new Date(observedAtMs).toISOString(), observedAtMs + 120_000).run();
    } catch { /* An acknowledged reconciliation read below is the only authority after ambiguity. */ }
    const current = await this.reconcileRuntime(ownerKey, sessionId);
    return current?.lifecycleGeneration === generation && current.unreachableIncidentId !== undefined
      && current.unreachableDeadlineMs !== undefined
      && ((current.lifecycleState === 'unreachable' && current.observationSequence === sequence)
        || current.lifecycleState === 'stopping') ? current : null;
  }

  /** False means an acknowledged refusal; null means readback could not resolve the write. */
  async recoverUnreachable(ownerKey: string, sessionId: string, generation: number, sequence: number,
    incidentId: string, observedAt: string): Promise<boolean | null> {
    let refused = false;
    try {
      const result = await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_state='running', unreachable_incident_id=NULL,
        unreachable_first_observed_at=NULL, unreachable_deadline_ms=NULL, lifecycle_reason=NULL,
        observation_sequence=?4, metrics_observed_at=?6, response_revision=response_revision+1
        WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND ?4>observation_sequence
          AND lifecycle_state='unreachable' AND unreachable_incident_id=?5 AND termination_intent_id IS NULL`)
        .bind(ownerKey, sessionId, generation, sequence, incidentId, observedAt).run();
      if (result.success && result.meta.changes === 1) return true;
      refused = result.success && result.meta.changes === 0;
    } catch { /* Reconcile an accepted write whose acknowledgement was lost. */ }
    const current = await this.reconcileRuntime(ownerKey, sessionId);
    if (current?.lifecycleGeneration === generation && current.observationSequence === sequence
      && current.lifecycleState === 'running' && current.unreachableIncidentId === undefined) return true;
    return refused ? false : null;
  }

  async claimUnreachableTermination(ownerKey: string, sessionId: string, generation: number, incidentId: string,
    deadlineMs: number, intentId: string, nowMs: number): Promise<D1Session | null> {
    try {
      await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_state='stopping',
        termination_intent_id=?6, termination_generation=?3, termination_claimed_at=?7,
        transitioned_at=?7, lifecycle_reason='recovery_expiry', response_revision=response_revision+1
        WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3
          AND lifecycle_state='unreachable' AND unreachable_incident_id=?4 AND unreachable_deadline_ms=?5
          AND ?5<=?8 AND termination_intent_id IS NULL`)
        .bind(ownerKey, sessionId, generation, incidentId, deadlineMs, intentId, new Date(nowMs).toISOString(), nowMs).run();
    } catch { /* A read must prove this exact claim; an error never authorizes a native effect. */ }
    const current = await this.reconcileRuntime(ownerKey, sessionId);
    return current?.lifecycleGeneration === generation && current.lifecycleState === 'stopping'
      && current.unreachableIncidentId === incidentId && current.unreachableDeadlineMs === deadlineMs
      && current.terminationGeneration === generation && current.terminationIntentId === intentId ? current : null;
  }

  async recordTerminationSignal(ownerKey: string, sessionId: string, generation: number, intentId: string, acceptedAt: string): Promise<boolean> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET termination_signal_accepted_at=COALESCE(termination_signal_accepted_at,?5),
      response_revision=response_revision+1 WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3
        AND lifecycle_state='stopping' AND termination_generation=?3 AND termination_intent_id=?4
        AND boundary_activity_id IS NULL`).bind(ownerKey, sessionId, generation, intentId, acceptedAt).run();
    return result.meta.changes === 1;
  }

  /** Only an acknowledged winning CAS authorizes automatic force; ambiguity consumes the attempt, never grants it. */
  async markRecoveryForceStarted(ownerKey: string, sessionId: string, generation: number, intentId: string,
    incidentId: string, deadlineMs: number): Promise<boolean> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_reason='recovery_force_started',
      response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3
        AND lifecycle_state='stopping' AND termination_generation=?3 AND termination_intent_id=?4
        AND unreachable_incident_id=?5 AND unreachable_deadline_ms=?6
        AND lifecycle_reason='recovery_expiry' AND boundary_activity_id IS NULL`)
      .bind(ownerKey, sessionId, generation, intentId, incidentId, deadlineMs).run();
    return result.meta.changes === 1;
  }

  async claimStop(ownerKey: string, sessionId: string, intentId: string, claimedAt: string,
    expectedGeneration?: number, expectedLifecycleState?: SessionLifecycleState): Promise<D1Session | null> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_state='stopping',
      termination_intent_id=?3, termination_generation=lifecycle_generation,
      termination_claimed_at=?4, transitioned_at=?4, response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_state IN ('starting','running','unreachable')
        AND termination_intent_id IS NULL AND (?5 IS NULL OR lifecycle_generation=?5)
        AND (?6 IS NULL OR lifecycle_state=?6)`)
      .bind(ownerKey, sessionId, intentId, claimedAt, expectedGeneration ?? null, expectedLifecycleState ?? null).run();
    return result.meta.changes === 1 ? this.getSession(ownerKey, sessionId) : null;
  }

  async confirmStopped(ownerKey: string, sessionId: string, generation: number, intentId: string, observedAt: string,
    recovery?: { expected?: SessionShutdown; next: SessionShutdown }): Promise<boolean> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET lifecycle_state='stopped', effective_pi_surface=NULL,
      transitioned_at=?5, last_active_at=?5, response_revision=response_revision+1,
      unreachable_incident_id=NULL, unreachable_first_observed_at=NULL, unreachable_deadline_ms=NULL,
      termination_intent_id=NULL, termination_generation=NULL, termination_claimed_at=NULL,
      termination_signal_accepted_at=NULL${recovery ? ', shutdown_json=?7, shutdown_order=NULL' : ''}
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3
        AND lifecycle_state='stopping' AND termination_intent_id=?4
        AND boundary_activity_id IS NULL${recovery ? ' AND shutdown_json IS ?6' : ''}`)
      .bind(ownerKey, sessionId, generation, intentId, observedAt,
        ...(recovery ? [recovery.expected ? JSON.stringify(recovery.expected) : null, JSON.stringify(recovery.next)] : [])).run();
    const confirmed = result.meta.changes === 1;
    if (confirmed && recovery?.next.phase === 'memory-not-merged') logHermesFailure(sessionId, generation, recovery.next);
    return confirmed;
  }

  /** A positive monitor may confirm the same generation before destroy resolves. */
  async confirmStoppedOrObserved(ownerKey: string, sessionId: string, generation: number, intentId: string, observedAt: string): Promise<boolean> {
    if (await this.confirmStopped(ownerKey, sessionId, generation, intentId, observedAt)) return true;
    const current = await this.getSession(ownerKey, sessionId);
    return current?.lifecycleState === 'stopped' && current.lifecycleGeneration === generation;
  }

  async recordBoundaryActionStart(ownerKey: string, sessionId: string, generation: number, activityId: string): Promise<boolean> {
    if (!activityId) return false;
    const result = await this.db.prepare(`UPDATE runtime_sessions SET boundary_activity_id=?4,
      response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3
        AND lifecycle_state='running'
        AND termination_intent_id IS NULL AND boundary_activity_id IS NULL`)
      .bind(ownerKey, sessionId, generation, activityId).run();
    if (result.meta.changes === 1) return true;
    return this.isBoundaryActionPending(ownerKey, sessionId, generation, activityId, true);
  }

  async isBoundaryActionPending(ownerKey: string, sessionId: string, generation: number, activityId: string,
    requireOpen = false): Promise<boolean> {
    if (!activityId) return false;
    const row = await this.db.prepare(`SELECT 1 AS pending FROM runtime_sessions
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND boundary_activity_id=?4
        AND (?5=0 OR (lifecycle_state='running' AND termination_intent_id IS NULL))`)
      .bind(ownerKey, sessionId, generation, activityId, requireOpen ? 1 : 0).first<{ pending: number }>();
    return row?.pending === 1;
  }

  async isBoundaryActionStartCurrent(ownerKey: string, sessionId: string, generation: number, activityId: string): Promise<boolean> {
    return this.isBoundaryActionPending(ownerKey, sessionId, generation, activityId, true);
  }

  /** Only a consumed, successfully completed Activity result may release the singleton for another review. */
  async releaseCompletedBoundaryAction(ownerKey: string, sessionId: string, generation: number, activityId: string): Promise<boolean> {
    if (!activityId) return false;
    const result = await this.db.prepare(`UPDATE runtime_sessions SET boundary_activity_id=NULL,
      response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND boundary_activity_id=?4
        AND lifecycle_state='running' AND termination_intent_id IS NULL`)
      .bind(ownerKey, sessionId, generation, activityId).run();
    return result.meta.changes === 1;
  }

  async acknowledgeBoundaryCancellation(ownerKey: string, sessionId: string, generation: number, activityId: string): Promise<boolean> {
    if (!activityId) return false;
    const result = await this.db.prepare(`UPDATE runtime_sessions SET boundary_activity_id=NULL,
      response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND boundary_activity_id=?4
        AND lifecycle_state='stopping' AND termination_intent_id IS NOT NULL`)
      .bind(ownerKey, sessionId, generation, activityId).run();
    return result.meta.changes === 1;
  }

  async project(ownerKey: string, sessionId: string, generation: number, sequence: number, projection: {
    lifecycleState?: 'starting' | 'running'; lastInputAt?: string; cpu?: string; memory?: string; disk?: string;
    transcriptBytes?: number; syncStatus?: string; editorReady?: boolean; editorReadyError?: boolean; observedAt: string; hermesRestoredSnapshot?: string;
  }): Promise<boolean> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET
      lifecycle_state=COALESCE(?5,lifecycle_state), last_input_at=COALESCE(?6,last_input_at),
      cpu=?7, memory=?8, disk=?9, sync_status=?10, editor_ready=?11,
      editor_ready_error=?12, metrics_observed_at=?13, observation_sequence=?4,
      transcript_bytes=COALESCE(?14,transcript_bytes), response_revision=response_revision+1${projection.hermesRestoredSnapshot ? `,
      hermes_merged_snapshot=CASE WHEN hermes_merged_snapshot=?15 THEN NULL ELSE hermes_merged_snapshot END` : ''}
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3 AND ?4>observation_sequence
        AND lifecycle_state IN ('starting','running') AND unreachable_incident_id IS NULL
        AND termination_intent_id IS NULL`)
      .bind(ownerKey, sessionId, generation, sequence, projection.lifecycleState ?? null,
        projection.lastInputAt ?? null, projection.cpu ?? null, projection.memory ?? null, projection.disk ?? null,
        projection.syncStatus ?? null, projection.editorReady ? 1 : 0, projection.editorReadyError ? 1 : 0,
        projection.observedAt, projection.transcriptBytes ?? null,
        ...(projection.hermesRestoredSnapshot ? [fixedMasterReceiptPrefix + projection.hermesRestoredSnapshot] : [])).run();
    return result.meta.changes === 1;
  }

  async updateReadiness(ownerKey: string, sessionId: string, generation: number, editorReady: boolean, editorReadyError: boolean,
    runningOnly = false): Promise<boolean> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET
      editor_ready=?4, editor_ready_error=?5, response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2 AND lifecycle_generation=?3
        AND lifecycle_state IN ('starting','running','unreachable')
        AND (?6=0 OR lifecycle_state='running') AND termination_intent_id IS NULL`)
      .bind(ownerKey, sessionId, generation, editorReady ? 1 : 0, editorReadyError ? 1 : 0, runningOnly ? 1 : 0).run();
    return result.meta.changes === 1;
  }

  async appendTrackedClone(ownerKey: string, sessionId: string, clone: TrackedClone): Promise<'tracked' | 'missing' | 'conflict'> {
    // Network cloning has already finished. Retry only the inventory write,
    // without allowing a stale snapshot to replace a concurrent update.
    for (let attempt = 0; attempt < 3; attempt++) {
      const session = await this.getSession(ownerKey, sessionId);
      if (!session) return 'missing';
      const clones = normalizeTrackedClones([...(session.clones ?? []), clone]);
      const result = await this.db.prepare(`UPDATE runtime_sessions SET clones_json=?3, response_revision=response_revision+1
        WHERE owner_key=?1 AND session_id=?2 AND response_revision=?4`)
        .bind(ownerKey, sessionId, JSON.stringify(clones), session.responseRevision).run();
      if (result.meta.changes === 1) return 'tracked';
    }
    return 'conflict';
  }

  async updateTrackedClones(ownerKey: string, sessionId: string, clones: TrackedClone[],
    observation?: { generation: number; sequence: number; responseRevision?: number }): Promise<boolean> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET clones_json=?3, response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2
        AND (?4 IS NULL OR (lifecycle_generation=?4 AND ?5>observation_sequence
          AND lifecycle_state IN ('starting','running') AND unreachable_incident_id IS NULL
          AND termination_intent_id IS NULL)) AND (?6 IS NULL OR response_revision=?6)`)
      .bind(ownerKey, sessionId, JSON.stringify(clones), observation?.generation ?? null,
        observation?.sequence ?? null, observation?.responseRevision ?? null).run();
    return result.meta.changes === 1;
  }

  async updateMutable(ownerKey: string, sessionId: string, update: { name?: string; tabConfig?: TabConfig[]; lastAccessedAt: string }): Promise<D1Session | null> {
    const result = await this.db.prepare(`UPDATE runtime_sessions SET
      name=COALESCE(?3, name), tab_config_json=COALESCE(?4, tab_config_json),
      last_accessed_at=?5, response_revision=response_revision+1
      WHERE owner_key=?1 AND session_id=?2`)
      .bind(ownerKey, sessionId, update.name ?? null, update.tabConfig ? JSON.stringify(update.tabConfig) : null, update.lastAccessedAt).run();
    return result.meta.changes === 1 ? this.getSession(ownerKey, sessionId) : null;
  }

  async deleteOwnerSessions(ownerKey: string): Promise<number> {
    const result = await this.db.prepare('DELETE FROM runtime_sessions WHERE owner_key=?1 AND boundary_activity_id IS NULL').bind(ownerKey).run();
    return result.meta.changes;
  }

  async deleteConfirmed(ownerKey: string, sessionId: string, generation: number): Promise<boolean> {
    const result = await this.db.prepare(`DELETE FROM runtime_sessions WHERE owner_key=?1 AND session_id=?2
      AND lifecycle_generation=?3 AND lifecycle_state='stopped' AND boundary_activity_id IS NULL`)
      .bind(ownerKey, sessionId, generation).run();
    return result.meta.changes === 1;
  }
}
