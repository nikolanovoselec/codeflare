import type { MockKV } from './mock-kv';

function row(ownerKey: string, session: Record<string, any>): Record<string, unknown> {
  return {
    owner_key: ownerKey,
    session_id: session.id,
    name: session.name ?? 'Session',
    created_at: session.createdAt ?? new Date(0).toISOString(),
    last_accessed_at: session.lastAccessedAt ?? session.createdAt ?? new Date(0).toISOString(),
    agent_type: session.agentType ?? null,
    workspace: session.workspace ?? 'terminal',
    terminal_mode: session.terminalMode ?? 'classic',
    tab_config_json: session.tabConfig ? JSON.stringify(session.tabConfig) : null,
    clone_json: session.clone ? JSON.stringify(session.clone) : null,
    clones_json: session.clones ? JSON.stringify(session.clones) : null,
    lifecycle_state: session.status === 'initializing' ? 'starting' : (session.status ?? 'stopped'),
    lifecycle_generation: session.lifecycleGeneration ?? 0,
    effective_pi_surface: session.effectivePiSurface ?? null,
    pi_surface: session.piSurface ?? null,
    pi_surface_generation: session.piSurfaceGeneration ?? 0,
    pi_surface_sequence: session.piSurfaceSequence ?? 0,
    response_revision: session.responseRevision ?? 0,
    observation_sequence: session.observationSequence ?? -1,
    hermes_merged_snapshot: session.mergedSnapshotId ? `fixed:${session.mergedSnapshotId}` : null,
    last_started_at: session.lastStartedAt ?? null,
    last_active_at: session.lastActiveAt ?? null,
    editor_ready: session.editorReady ? 1 : 0,
    editor_ready_error: session.editorReadyError ? 1 : 0,
    cpu: session.metrics?.cpu ?? null,
    memory: session.metrics?.mem ?? null,
    transcript_bytes: session.transcriptBytes ?? null,
    disk: session.metrics?.hdd ?? null,
    sync_status: session.metrics?.syncStatus ?? null,
    metrics_observed_at: session.metrics?.updatedAt ?? null,
    shutdown_json: session.shutdown ? JSON.stringify(session.shutdown) : null,
    last_input_at: session.lastInputAt ?? null,
    unreachable_incident_id: session.unreachableIncidentId ?? null,
    unreachable_first_observed_at: session.unreachableFirstObservedAt ?? null,
    unreachable_deadline_ms: session.unreachableDeadlineMs ?? null,
    transitioned_at: session.transitionedAt ?? session.createdAt ?? new Date(0).toISOString(),
    lifecycle_reason: session.lifecycleReason ?? null,
    termination_intent_id: session.terminationIntentId ?? null,
    termination_generation: session.terminationGeneration ?? null,
    termination_claimed_at: session.terminationClaimedAt ?? null,
    termination_signal_accepted_at: session.terminationSignalAcceptedAt ?? null,
    boundary_activity_id: session.boundaryActivityId ?? null,
  };
}

export function createMockSessionD1(kv: MockKV): D1Database {
  const key = (owner: unknown, id: unknown) => `session:${String(owner)}:${String(id)}`;
  async function get(owner: unknown, id: unknown): Promise<Record<string, any> | null> {
    return await kv.get(key(owner, id), 'json') as Record<string, any> | null;
  }
  async function put(owner: unknown, session: Record<string, any>): Promise<void> {
    await kv.put(key(owner, session.id), JSON.stringify(session), { metadata: { s: session.status === 'running' ? 'r' : session.status === 'starting' || session.status === 'initializing' ? 'i' : 's' } });
  }
  async function list(owner: unknown): Promise<Array<Record<string, unknown>>> {
    const found = await kv.list({ prefix: `session:${String(owner)}:` });
    const rows: Array<Record<string, unknown>> = [];
    for (const item of found.keys) {
      const session = await kv.get(item.name, 'json') as Record<string, any> | null;
      if (session) rows.push(row(String(owner), session));
    }
    return rows.sort((a, b) => String(b.last_accessed_at).localeCompare(String(a.last_accessed_at)) || String(a.session_id).localeCompare(String(b.session_id)));
  }

  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) { args = values; return statement; },
        async first() {
          if (sql.includes('SELECT state FROM session_cutover')) return { state: 'complete' };
          if (/SET\s+lifecycle_state='starting'/.test(sql) && sql.includes('RETURNING')) {
            const session = await get(args[0], args[1]);
            if (!session || session.status !== 'stopped' || session.terminationIntentId || session.boundaryActivityId
                || (args[3] != null && (session.lifecycleGeneration ?? 0) !== args[3])) return null;
            session.status = 'starting'; session.lifecycleGeneration = (session.lifecycleGeneration ?? 0) + 1;
            if (sql.includes('effective_pi_surface=CASE')) {
              session.lastStartedAt = args[2];
              session.transcriptBytes = undefined;
              session.effectivePiSurface = args[4] === 'saved' ? session.piSurface ?? 'terminal' : args[4] ?? undefined;
            }
            session.observationSequence = -1; session.responseRevision = (session.responseRevision ?? 0) + 1;
            session.editorReady = false; session.editorReadyError = false;
            session.transitionedAt = args[2]; session.lifecycleReason = undefined;
            await put(args[0], session);
            return row(String(args[0]), session);
          }
          if (sql.includes('runtime_sessions')) {
            const session = await get(args[0], args[1]);
            return session ? row(String(args[0]), session) : null;
          }
          return null;
        },
        async all() {
          if (sql.includes('runtime_sessions')) return { results: await list(args[0]) };
          return { results: [] };
        },
        async run() {
          if (sql.includes('INSERT INTO runtime_sessions')) {
            const session = { id: args[1], userId: args[0], name: args[2], createdAt: args[3], lastAccessedAt: args[4], agentType: args[5] ?? undefined, workspace: args[6], terminalMode: args[7], tabConfig: args[8] ? JSON.parse(String(args[8])) : undefined, clone: args[9] ? JSON.parse(String(args[9])) : undefined, clones: args[10] ? JSON.parse(String(args[10])) : undefined, piSurface: args[11] ?? undefined, status: 'stopped' };
            await put(args[0], session); return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('DELETE FROM runtime_sessions')) {
            if (args.length === 1) { const found = await kv.list({ prefix: `session:${String(args[0])}:` }); for (const x of found.keys) await kv.delete(x.name); return { success: true, meta: { changes: found.keys.length } }; }
            const session = await get(args[0], args[1]);
            const canDelete = session && (!sql.includes("lifecycle_state='stopped'") || (
              (session.status ?? 'stopped') === 'stopped' && !session.boundaryActivityId
              && (session.lifecycleGeneration ?? 0) === args[2]
            ));
            if (canDelete) await kv.delete(key(args[0], args[1]));
            return { success: true, meta: { changes: canDelete ? 1 : 0 } };
          }
          const session = await get(args[0], args[1]);
          if (!session) return { success: true, meta: { changes: 0 } };
          if (sql.includes('SET pi_surface=?5')) {
            const [,, generation, sequence, surface, intent] = args;
            const canWrite = intent == null ? session.status === 'running' && !session.terminationIntentId
              : session.status === 'stopping' && session.terminationIntentId === intent;
            if (!canWrite || session.lifecycleGeneration !== generation || session.boundaryActivityId
              || session.agentType !== 'pi' || session.workspace !== 'terminal' || session.terminalMode !== 'classic'
              || (session.piSurfaceGeneration === generation && Number(sequence) <= Number(session.piSurfaceSequence))) {
              return { success: true, meta: { changes: 0 } };
            }
            session.piSurface = surface;
            session.effectivePiSurface = surface;
            session.piSurfaceGeneration = generation;
            session.piSurfaceSequence = sequence;
          }
          else if (sql.includes('SET boundary_activity_id=NULL')) {
            const completing = sql.includes("lifecycle_state='running'");
            if (session.status !== (completing ? 'running' : 'stopping')
                || session.boundaryActivityId !== args[3]
                || (session.lifecycleGeneration ?? 0) !== args[2]
                || (completing ? !!session.terminationIntentId : !session.terminationIntentId)) {
              return { success: true, meta: { changes: 0 } };
            }
            session.boundaryActivityId = undefined;
          }
          else if (/SET\s+lifecycle_state='unreachable'/.test(sql)) {
            if (!['starting', 'running', 'unreachable'].includes(session.status) || session.terminationIntentId
                || (session.lifecycleGeneration ?? 0) !== args[2] || Number(args[3]) <= (session.observationSequence ?? -1)) {
              return { success: true, meta: { changes: 0 } };
            }
            session.status = 'unreachable'; session.observationSequence = args[3];
            session.unreachableIncidentId ??= args[4]; session.unreachableFirstObservedAt ??= args[5]; session.unreachableDeadlineMs ??= args[6];
          }
          else if (sql.includes("SET lifecycle_state='running', unreachable_incident_id=NULL")) {
            if (session.status !== 'unreachable' || session.terminationIntentId
                || session.unreachableIncidentId !== args[4] || (session.lifecycleGeneration ?? 0) !== args[2]
                || Number(args[3]) <= (session.observationSequence ?? -1)) return { success: true, meta: { changes: 0 } };
            session.status = 'running'; session.observationSequence = args[3];
            session.unreachableIncidentId = undefined; session.unreachableFirstObservedAt = undefined; session.unreachableDeadlineMs = undefined;
          }
          else if (sql.includes("SET lifecycle_reason='recovery_force_started'")) {
            if (session.status !== 'stopping' || session.terminationIntentId !== args[3]
                || (session.lifecycleGeneration ?? 0) !== args[2] || session.terminationGeneration !== args[2]
                || session.unreachableIncidentId !== args[4] || session.unreachableDeadlineMs !== args[5]
                || session.lifecycleReason !== 'recovery_expiry' || session.boundaryActivityId) return { success: true, meta: { changes: 0 } };
            session.lifecycleReason = 'recovery_force_started';
          }
          else if (sql.includes('SET termination_signal_accepted_at=')) {
            if (session.status !== 'stopping' || session.terminationIntentId !== args[3]
                || (session.lifecycleGeneration ?? 0) !== args[2] || session.boundaryActivityId) return { success: true, meta: { changes: 0 } };
            session.terminationSignalAcceptedAt ??= args[4];
          }
          else if (/SET\s+lifecycle_state='stopping'/.test(sql)) {
            if (!['starting', 'running', 'unreachable'].includes(session.status) || session.terminationIntentId
              || (sql.includes('lifecycle_generation=?5') && args[4] != null && (session.lifecycleGeneration ?? 0) !== args[4])) {
              return { success: true, meta: { changes: 0 } };
            }
            if (sql.includes('unreachable_deadline_ms=?5') && (session.status !== 'unreachable'
                || (session.lifecycleGeneration ?? 0) !== args[2] || session.unreachableIncidentId !== args[3]
                || session.unreachableDeadlineMs !== args[4] || Number(args[4]) > Number(args[7]))) return { success: true, meta: { changes: 0 } };
            const expiry = sql.includes('unreachable_deadline_ms=?5');
            if (expiry) session.lifecycleReason = 'recovery_expiry';
            session.status = 'stopping'; session.terminationIntentId = expiry ? args[5] : args[2];
            session.terminationClaimedAt = expiry ? args[6] : args[3]; session.terminationGeneration = session.lifecycleGeneration ?? 0;
          }
          else if (/SET\s+lifecycle_state='stopped'/.test(sql)) {
            if (session.status !== 'stopping' || session.terminationIntentId !== args[3]
              || (session.lifecycleGeneration ?? 0) !== args[2] || session.boundaryActivityId) return { success: true, meta: { changes: 0 } };
            session.status = 'stopped'; session.effectivePiSurface = undefined; session.lastActiveAt = args[4]; session.terminationIntentId = undefined; session.terminationGeneration = undefined;
            session.terminationClaimedAt = undefined; session.terminationSignalAcceptedAt = undefined;
            session.unreachableIncidentId = undefined; session.unreachableFirstObservedAt = undefined; session.unreachableDeadlineMs = undefined;
          }
          else if (sql.includes('lifecycle_state=COALESCE') && sql.includes('observation_sequence=?4')) {
            if (!['starting', 'running'].includes(session.status) || session.terminationIntentId
                || (session.lifecycleGeneration ?? 0) !== args[2] || Number(args[3]) <= (session.observationSequence ?? -1)) return { success: true, meta: { changes: 0 } };
            if (args[4] != null) session.status = args[4];
            session.lastInputAt = args[5] ?? session.lastInputAt;
            session.metrics = { cpu: args[6] ?? undefined, mem: args[7] ?? undefined, hdd: args[8] ?? undefined, syncStatus: args[9] ?? undefined, updatedAt: args[12] };
            session.editorReady = args[10] === 1;
            session.editorReadyError = args[11] === 1;
            session.observationSequence = args[3];
            session.transcriptBytes = args[13] ?? session.transcriptBytes;
            if (args[14] != null && `fixed:${session.mergedSnapshotId}` === args[14]) delete session.mergedSnapshotId;
          } else if (sql.includes('lifecycle_state=COALESCE')) {
            if (!['starting', 'running', 'unreachable'].includes(session.status) || session.terminationIntentId) return { success: true, meta: { changes: 0 } };
            if (args[3] != null) session.status = args[3];
            if (args[4] === 'lastStartedAt') session.lastStartedAt = args[5];
            if (args[4] === 'lastActiveAt' || (args[3] === 'running' && args[4] === 'lastStartedAt')) session.lastActiveAt = args[5];
          }
          if (sql.includes('editor_ready=?4')) {
            if (args[5] === 1 && ((session.lifecycleGeneration ?? 0) !== args[2] || session.terminationIntentId
              || session.status !== 'running')) return { success: true, meta: { changes: 0 } };
            session.editorReady = args[3] === 1; session.editorReadyError = args[4] === 1;
          }
          if (sql.includes('clones_json=?3')) {
            if (args[5] != null && (session.responseRevision ?? 0) !== args[5]) return { success: true, meta: { changes: 0 } };
            if (sql.includes('AND response_revision=?4')) {
              if ((session.responseRevision ?? 0) !== args[3]) return { success: true, meta: { changes: 0 } };
            } else if (args[3] != null && ((session.lifecycleGeneration ?? 0) !== args[3]
                || Number(args[4]) <= (session.observationSequence ?? -1)
                || !['starting', 'running'].includes(session.status) || session.unreachableIncidentId
                || session.terminationIntentId)) return { success: true, meta: { changes: 0 } };
            session.clones = JSON.parse(String(args[2]));
          }
          if (sql.includes('name=COALESCE')) { if (args[2] != null) session.name = args[2]; if (args[3] != null) session.tabConfig = JSON.parse(String(args[3])); session.lastAccessedAt = args[4]; }
          if (sql.includes('last_accessed_at=?3')) session.lastAccessedAt = args[2];
          // Model UPDATE semantics: deleting the row while this fake statement
          // is in flight yields changes=0 and must never resurrect it.
          if (!await get(args[0], args[1])) return { success: true, meta: { changes: 0 } };
          session.responseRevision = (session.responseRevision ?? 0) + 1;
          await put(args[0], session);
          return { success: true, meta: { changes: 1 } };
        },
      };
      return statement;
    },
  } as unknown as D1Database;
}
