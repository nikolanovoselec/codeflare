import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// We need to mock modules before importing them
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Import after mocking
import {
  getUser,
  getPreferences,
  updatePreferences,
  getSessions,
  getSessionAncillaryStatus,
  createSession,
  deleteSession,
  updateSession,
  getStartupStatus,
  getContainerSyncStatus,
  startSession,
  stopSession,
  getTerminalWebSocketUrl,
  getLlmKeys,
  updateLlmKeys,
  deleteLlmKeys,
  getAdminConfiguration,
  getAdminUsage,
  getAdminUsageUser,
  getReasoningCatalog,
  getReasoningRouteInventory,
  discoverReasoningCompatibility,
  checkNativeTarget,
  getConfigurationRun,
  getConfigurationRuns,
  getUsageReportDeliveries,
  previewConfiguration,
  sendUsageReportTest,
  startConfigurationRun,
} from '../../api/client';

// REQ-AUTH-014: Auth expiry detection mid-session

describe('API Client', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('REQ-STOR-015 AC6: accepts the daemon timeout on the live health wire', async () => {
    mockFetch.mockResolvedValueOnce(Response.json({ success: true, container: { syncStatus: 'timeout' } }));
    await expect(getContainerSyncStatus('abcdef1234567890abcdef12', new AbortController().signal)).resolves.toBe('timeout');
  });

  it('REQ-AGENT-049: carries the authoritative upgrade target through ancillary status parsing', async () => {
    for (const target of ['target-a', 'target-b']) {
      mockFetch.mockResolvedValueOnce(Response.json({ maxSessions: 3, preseedNeedsUpgrade: true,
        managedReleaseStatus: 'upgrading', preseedUpgradeTarget: target }));
      expect(await getSessionAncillaryStatus()).toMatchObject({
        preseedNeedsUpgrade: true, preseedUpgradeTarget: target,
      });
    }
  });

  it.each([0, '', null, {}])('REQ-AGENT-049: rejects an invalid upgrade target from ancillary status (%s)', async (target) => {
    mockFetch.mockResolvedValueOnce(Response.json({ maxSessions: 3, preseedNeedsUpgrade: true,
      managedReleaseStatus: 'upgrading', preseedUpgradeTarget: target }));
    await expect(getSessionAncillaryStatus()).rejects.toThrow();
  });

  it('REQ-ENTERPRISE-075: retains sanitized Native cache-refusal evidence through API parsing', async () => {
    const diagnostic = { levels: [], stage: 'cache-fill', code: 'provider_refusal', status: 200,
      transport: 'bedrock-eventstream', effectiveFinishReason: 'content_filter',
      cacheWriteTokens: 29779, cacheReadTokens: 0, cacheReadAttempted: false };
    mockFetch.mockResolvedValueOnce(Response.json({ assignable: false, classification: 'Inconclusive',
      diagnostics: [{ ...diagnostic, body: 'PRIVATE_PROVIDER_CONTENT', signature: 'PRIVATE_SIGNATURE' }],
      cacheEvidence: { explanation: 'Provider refused the cache-fill canary; cache read was not attempted.',
        observations: [{ content: 'PRIVATE_PROVIDER_CONTENT' }] },
      rawResponse: 'PRIVATE_PROVIDER_CONTENT' }));
    const result = await checkNativeTarget({ target: { provider: 'aws-bedrock', model: 'eu.anthropic.claude-opus-5',
      label: 'Native refusal fixture', region: 'eu-central-1', transport: 'aig-bedrock-anthropic-eventstream',
      contextWindow: 200000, enabled: false,
      profileRef: { id: 'bedrock-anthropic-native-provider-default', revision: 1, hash: 'a'.repeat(64) } } });
    expect(result).toEqual({ assignable: false, classification: 'Inconclusive', diagnostics: [diagnostic],
      cacheEvidence: { explanation: 'Provider refused the cache-fill canary; cache read was not attempted.' } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_');
    expect(result).not.toHaveProperty('checkId');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  // ==========================================================================
  // fetchApi Tests (tested through public API functions)
  // ==========================================================================
  describe('fetchApi error handling', () => {
    it('should throw ApiError on HTTP 4xx error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: () => Promise.resolve('Not found'),
      });

      await expect(getUser()).rejects.toThrow('Not found');
    });

    it('should throw ApiError on HTTP 5xx error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve('Internal server error'),
      });

      await expect(getUser()).rejects.toThrow('Internal server error');
    });

    it('should use status code in error message when body is empty', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: () => Promise.resolve(''),
      });

      await expect(getUser()).rejects.toThrow('HTTP 503');
    });

    it('should throw on network error', async () => {
      mockFetch.mockRejectedValueOnce(new TypeError('Network error'));

      await expect(getUser()).rejects.toThrow('Network error');
    });
  });

  // ==========================================================================
  // Q12 - JSON error extraction tests
  // ==========================================================================
  describe('JSON error body extraction (Q12)', () => {
    it('extracts error message from JSON error body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: () => Promise.resolve(JSON.stringify({ error: 'Invalid session name' })),
      });

      await expect(getUser()).rejects.toThrow('Invalid session name');
    });

    it('falls back to raw text when body is not JSON', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve('Gateway Timeout'),
      });

      await expect(getUser()).rejects.toThrow('Gateway Timeout');
    });

    it('falls back to raw text when JSON has no error field', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: () => Promise.resolve(JSON.stringify({ message: 'something else' })),
      });

      // Should use the raw JSON text since parsed.error is falsy
      await expect(getUser()).rejects.toThrow();
    });

    it('uses HTTP status code when body is completely empty', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        text: () => Promise.resolve(''),
      });

      await expect(getUser()).rejects.toThrow('HTTP 502');
    });
  });

  describe('non-JSON response handling', () => {
    it('should throw ApiError with descriptive message for non-JSON response body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('Internal Server Error'),
      });

      await expect(getUser()).rejects.toThrow('Invalid JSON response from server');
    });

    it('should classify an HTML API response as expired authentication', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('<html><body>Access login</body></html>'),
      });

      await expect(getUser()).rejects.toThrow('Authentication expired');
    });
  });

  describe('empty response handling', () => {
    it('should handle empty response body for DELETE requests', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(''),
      });

      // deleteSession should not throw on empty response
      await expect(deleteSession('testid01')).resolves.toBeUndefined();
    });

    it('should handle empty response body for POST requests', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(''),
      });

      // stopSession should not throw on empty response
      await expect(stopSession('testid01')).resolves.toBeUndefined();
    });
  });

  // ==========================================================================
  // Zod Validation Tests
  // ==========================================================================
  describe('Zod validation integration', () => {
    it('should validate user response against schema', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          email: 'test@example.com',
          authenticated: true,
          bucketName: 'codeflare-test-example-com',
        })),
      });

      const user = await getUser();
      expect(user.email).toBe('test@example.com');
      expect(user.authenticated).toBe(true);
    });

    it('should throw ZodError when user response is invalid', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          // Missing required 'email' field
          authenticated: true,
        })),
      });

      await expect(getUser()).rejects.toThrow();
    });

    it('should validate sessions response against schema', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          sessions: [
            {
              id: 'session-1',
              name: 'Test Session',
              createdAt: '2024-01-01T00:00:00Z',
              lastAccessedAt: '2024-01-01T00:00:00Z',
            },
          ],
        })),
      });

      const sessions = await getSessions();
      expect(sessions).toHaveLength(1);
      expect(sessions[0].id).toBe('session-1');
    });

    it('should throw ZodError when sessions response is invalid', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          sessions: [
            {
              // Missing required fields
              id: 'session-1',
            },
          ],
        })),
      });

      await expect(getSessions()).rejects.toThrow();
    });

    it('should validate createSession response against schema', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          session: {
            id: 'new-session',
            name: 'New Session',
            createdAt: '2024-01-01T00:00:00Z',
            lastAccessedAt: '2024-01-01T00:00:00Z',
          },
        })),
      });

      const session = await createSession('New Session');
      expect(session.id).toBe('new-session');
      expect(session.name).toBe('New Session');
    });

    it('should throw when createSession response has no session', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({})),
      });

      await expect(createSession('Test')).rejects.toThrow();
    });

    it('should validate startup status response against schema', async () => {
      const validResponse = {
        stage: 'ready',
        progress: 100,
        message: 'Container ready',
        details: {
          userId: 'user-123',
          container: 'container-abc',
          bucket: 'bucket-xyz',
          bucketName: 'my-bucket',
          path: '/workspace',
          email: 'test@example.com',
          containerStatus: 'running',
          syncStatus: 'success',
          terminalServerOk: true,
        },
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify(validResponse)),
      });

      const status = await getStartupStatus('session00001');
      expect(status.stage).toBe('ready');
      expect(status.progress).toBe(100);
      expect(status.details.containerStatus).toBe('running');
    });

    it('should throw ZodError when startup status has invalid stage', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'invalid-stage', // Not a valid InitStage
          progress: 50,
          message: 'Testing',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
          },
        })),
      });

      await expect(getStartupStatus('session00001')).rejects.toThrow();
    });
  });

  // ==========================================================================
  // API Endpoint Tests
  // ==========================================================================
  describe('REQ-SESSION-014: supported preference response wire', () => {
    it.each(['5m', '8h', '12h'] as const)('accepts %s in GET and PATCH responses without expanding the PATCH request', async sleepAfter => {
      const reply = { sleepAfter, sessionMode: 'advanced', fastStartEnabled: true };
      mockFetch.mockResolvedValueOnce(Response.json(reply));
      expect(await getPreferences()).toEqual(reply);
      let submitted: unknown;
      mockFetch.mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        submitted = JSON.parse(String(init?.body));
        return Response.json({ ...reply, fastStartEnabled: false });
      });
      expect(await updatePreferences({ fastStartEnabled: false })).toEqual({ ...reply, fastStartEnabled: false });
      // Intentional PATCH wire: a response's timeout/mode never becomes a new requested mutation.
      expect(submitted).toEqual({ fastStartEnabled: false });
    });

    it.each(['15m', '30m'])('reads the existing legacy %s response unchanged', async sleepAfter => {
      mockFetch.mockResolvedValueOnce(Response.json({ sleepAfter }));
      expect(await getPreferences()).toEqual({ sleepAfter });
    });

    it.each([{ sleepAfter: '45m' }, { sleepAfter: '24h' }, { sleepAfter: 0 }, { sleepAfter: null }])(
      'rejects invalid GET and PATCH response timeout $sleepAfter instead of stripping it', async ({ sleepAfter }) => {
        const reply = { sleepAfter, sessionMode: 'advanced' };
        mockFetch.mockResolvedValueOnce(Response.json(reply));
        await expect(getPreferences()).rejects.toThrow();
        mockFetch.mockResolvedValueOnce(Response.json(reply));
        await expect(updatePreferences({ fastStartEnabled: false })).rejects.toThrow();
      });
  });

  it.each(['chat', 'terminal'] as const)('retains the persisted Pi surface %s in GET and PATCH responses', async defaultPiSurface => {
    const reply = { defaultPiSurface, defaultWorkspace: 'vscode' };
    mockFetch.mockResolvedValueOnce(Response.json(reply));
    expect(await getPreferences()).toEqual(reply);
    mockFetch.mockResolvedValueOnce(Response.json(reply));
    expect(await updatePreferences({ defaultPiSurface })).toEqual(reply);
  });

  describe('REQ-SUB-014: canonical mode availability wire', () => {
    it.each([{ modes: ['default'] }, { modes: ['default', 'advanced'] }, { modes: [] }])(
      'retains the server-authorized mode list $modes', async ({ modes }) => {
      mockFetch.mockResolvedValueOnce(Response.json({ email: 'owner@example.com', authenticated: true,
        bucketName: 'owner-bucket', saasMode: true, allowedModes: modes }));
      // Intentional authenticated response contract; subscribedMode is not substituted.
      expect(await getUser()).toMatchObject({ allowedModes: modes });
    });

    it.each([{ allowedModes: ['pro'] }, { allowedModes: ['advanced', false] }, { allowedModes: null }, { allowedModes: 'advanced' }])(
      'rejects malformed mode availability $allowedModes', async ({ allowedModes }) => {
      mockFetch.mockResolvedValueOnce(Response.json({ email: 'owner@example.com', authenticated: true,
        bucketName: 'owner-bucket', saasMode: true, allowedModes }));
      await expect(getUser()).rejects.toThrow();
    });

    it('retains compatibility with an older Worker that omits availability', async () => {
      mockFetch.mockResolvedValueOnce(Response.json({ email: 'owner@example.com', authenticated: true,
        bucketName: 'owner-bucket' }));
      const user = await getUser();
      expect(user).toMatchObject({ email: 'owner@example.com', authenticated: true });
      expect(user).not.toHaveProperty('allowedModes');
    });
  });

  describe('getUser', () => {
    it('should call correct endpoint', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          email: 'test@example.com',
          authenticated: true,
          bucketName: 'codeflare-test-example-com',
        })),
      });

      await getUser();

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/user',
        expect.objectContaining({
          headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest' }),
        })
      );
    });
  });

  describe('getSessions', () => {
    it('should return empty array when sessions is undefined', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ sessions: [] })),
      });

      const sessions = await getSessions();
      expect(sessions).toEqual([]);
    });

    it('should call correct endpoint', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ sessions: [] })),
      });

      await getSessions();

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/sessions',
        expect.objectContaining({
          headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest' }),
        })
      );
    });
  });

  describe('createSession', () => {
    it('should send session name in request body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          session: {
            id: 'new-session',
            name: 'My Session',
            createdAt: '2024-01-01T00:00:00Z',
            lastAccessedAt: '2024-01-01T00:00:00Z',
          },
        })),
      });

      await createSession('My Session');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/sessions',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ name: 'My Session' }),
        })
      );
    });

    it('REQ-IDE-048 AC1: keeps cloned-session workspace selection server-owned', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          session: {
            id: 'new-session',
            name: 'hello',
            workspace: 'vscode',
            createdAt: '2024-01-01T00:00:00Z',
            lastAccessedAt: '2024-01-01T00:00:00Z',
          },
        })),
      });

      const session = await createSession('hello', 'pi', undefined, { repo: 'octocat/hello' });

      expect(session.workspace).toBe('vscode');
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/sessions',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            name: 'hello',
            agentType: 'pi',
            clone: { repo: 'octocat/hello' },
          }),
        }),
      );
    });
  });

  describe('deleteSession', () => {
    it('should call correct endpoint with DELETE method', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(''),
      });

      await deleteSession('session123abc');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/sessions/session123abc',
        expect.objectContaining({
          method: 'DELETE',
        })
      );
    });
  });

  describe('stopSession', () => {
    it('should call correct endpoint with POST method', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(''),
      });

      await stopSession('session123abc');

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/sessions/session123abc/stop',
        expect.objectContaining({
          method: 'POST',
        })
      );
    });
  });

  // ==========================================================================
  // startSession Polling Tests
  // ==========================================================================
  describe('startSession polling', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should trigger container start and send initial progress', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start request
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Mock startup status - ready immediately
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'ready', generation: 7, revision: 12,
          progress: 100,
          message: 'Container ready',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            containerStatus: 'running',
            syncStatus: 'success',
            terminalServerOk: true,
            repositoryRestore: 'restoring',
            repositoryRestoreRepos: ['octocat/primary', 'octocat/second'],
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      // Allow microtasks to run
      await vi.advanceTimersByTimeAsync(0);

      // Should have called container start
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/container/start?sessionId=session00123',
        expect.objectContaining({ method: 'POST' })
      );

      // Should have called onProgress with creating stage (initial)
      expect(onProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'creating',
          progress: 5,
        })
      );

      // Should have called onProgress with ready stage
      expect(onProgress).toHaveBeenCalledWith(
        expect.objectContaining({
          stage: 'ready',
          progress: 100,
          repositoryRestoreRepos: ['octocat/primary', 'octocat/second'],
        })
      );

      // Should have called onComplete
      expect(onComplete).toHaveBeenCalledWith(7, 12, false);
      expect(onError).not.toHaveBeenCalled();

      cleanup();
    });

    it.each([['starting', true], ['already_running', false]] as const)('REQ-AGENT-275: reports Ready and whether this request claimed Start (%s)', async (status, claimed) => {
      mockFetch.mockResolvedValueOnce(Response.json({ generation: 1, status }))
        .mockResolvedValueOnce(Response.json({ stage: 'ready', generation: 1, revision: 2,
          progress: 100, message: 'Container ready', details: { container: 'container-abc', bucketName: 'bucket-xyz', path: '/workspace' },
        }));
      const ready = vi.fn();
      const failed = vi.fn();
      const cancel = startSession('session00123', () => {}, ready, failed, { surface: 'chat' });
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(ready).toHaveBeenCalledWith(1, 2, claimed);
        expect(failed).not.toHaveBeenCalled();
      } finally { cancel(); }
    });

    it('should call container start with correct endpoint', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Mock ready status
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'ready', generation: 7,
          progress: 100,
          message: 'Ready',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            terminalServerOk: true,
          },
        })),
      });

      const cleanup = startSession('mysessionid0', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/container/start?sessionId=mysessionid0',
        expect.objectContaining({ method: 'POST' })
      );

      cleanup();
    });

    it('should call onError when stage is error', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // First poll - error
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'error',
          progress: 0,
          message: 'Container failed',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
          },
          error: 'Failed to start container',
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      expect(onError).toHaveBeenCalledWith('Failed to start container');
      expect(onComplete).not.toHaveBeenCalled();

      cleanup();
    });

    it.each(['another generation', 'no acknowledgement'] as const)('REQ-SESSION-018 AC4: does not complete Start from %s', async scenario => {
      const complete = vi.fn();
      const progress = vi.fn();
      const failure = vi.fn();
      if (scenario === 'no acknowledgement') mockFetch.mockRejectedValueOnce(new Error('response lost'));
      else mockFetch.mockResolvedValueOnce(Response.json({ generation: 7 }));
      mockFetch.mockResolvedValueOnce(Response.json({ stage: 'mounting', progress: 90, message: 'Mounting', details: {
        bucketName: 'test-bucket', container: 'container-abc', path: '/workspace',
      } }));
      mockFetch.mockResolvedValueOnce(Response.json({ stage: 'ready', generation: 8, progress: 100, message: 'Ready', details: {
        bucketName: 'test-bucket', container: 'container-abc', path: '/workspace',
      } }));
      const cancel = startSession('session00123', progress, complete, failure);
      await vi.advanceTimersByTimeAsync(1500);
      expect(progress.mock.calls.map(([update]) => update.stage)).toEqual(['creating', 'mounting']);
      expect(complete).not.toHaveBeenCalled();
      expect(failure).toHaveBeenCalledWith(expect.any(String), 'SESSION_START_UNCONFIRMED');
      cancel();
    });

    it.each(['terminal', 'chat'] as const)('keeps %s Start progress from rolling back on a transient probe', async surface => {
      const observed: number[] = [];
      const complete = vi.fn();
      const fail = vi.fn();
      const status = (stage: string, progress: number) => Response.json({
        generation: 7, stage, progress, message: stage,
        details: { container: 'container-abc', bucketName: 'bucket-xyz', path: '/workspace' },
      });
      mockFetch.mockResolvedValueOnce(Response.json({ generation: 7, status: 'starting' }))
        .mockResolvedValueOnce(status('mounting', 90))
        .mockResolvedValueOnce(status('starting', 20))
        .mockResolvedValueOnce(status('ready', 100));
      const cancel = startSession('session00123', update => observed.push(update.progress), complete, fail, { surface });
      try {
        await vi.advanceTimersByTimeAsync(3000);
        expect(observed).toEqual([5, 90, 100]);
        expect(complete).toHaveBeenCalledWith(7, undefined, true);
        expect(fail).not.toHaveBeenCalled();
      } finally { cancel(); }
    });

    it('keeps one startup probe in flight until its result arrives', async () => {
      const complete = vi.fn();
      const fail = vi.fn();
      let release!: (response: Response) => void;
      const status = (stage: string, progress: number) => Response.json({
        generation: 7, stage, progress, message: stage,
        details: { container: 'container-abc', bucketName: 'bucket-xyz', path: '/workspace' },
      });
      mockFetch.mockResolvedValueOnce(Response.json({ generation: 7, status: 'starting' }))
        .mockResolvedValueOnce(status('mounting', 90))
        .mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }))
        .mockResolvedValueOnce(status('ready', 100));
      const cancel = startSession('session00123', () => {}, complete, fail);
      try {
        await vi.advanceTimersByTimeAsync(4500);
        expect(complete).not.toHaveBeenCalled();
        release(status('mounting', 90));
        await vi.advanceTimersByTimeAsync(1500);
        expect(complete).toHaveBeenCalledWith(7, undefined, true);
        expect(fail).not.toHaveBeenCalled();
      } finally { cancel(); }
    });

    it('REQ-SESSION-018 AC4: a cancelled startup poll cannot complete after a replacement begins', async () => {
      const completed: string[] = [];
      let deliverOld!: (value: Response) => void;
      const ready = (generation: number) => Response.json({ stage: 'ready', generation, progress: 100, message: 'Container ready', details: {
        bucketName: 'test-bucket', container: 'container-abc', path: '/workspace', containerStatus: 'running',
        syncStatus: 'success', terminalServerOk: true,
      } });
      mockFetch.mockResolvedValueOnce(Response.json({ generation: 7 }));
      mockFetch.mockImplementationOnce(() => new Promise<Response>(resolve => { deliverOld = resolve; }));
      const cancelOld = startSession('session00123', () => {}, () => completed.push('old'), error => { throw Error(error); });
      await vi.advanceTimersByTimeAsync(0);
      cancelOld();
      mockFetch.mockResolvedValueOnce(Response.json({ generation: 8 }));
      mockFetch.mockResolvedValueOnce(ready(8));
      const cancelNew = startSession('session00123', () => {}, () => completed.push('replacement'), error => { throw Error(error); });
      await vi.advanceTimersByTimeAsync(0);
      deliverOld(ready(7));
      await vi.advanceTimersByTimeAsync(0);
      expect(completed).toEqual(['replacement']);
      cancelNew();
    });

    it('REQ-IDE-049 AC3: Retry waits past the prior editor timeout for the active probe', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();
      const details = {
        userId: 'user-123',
        container: 'container-abc',
        bucket: 'bucket-xyz',
        bucketName: 'my-bucket',
        path: '/workspace',
      };

      mockFetch
        .mockResolvedValueOnce({ ok: true, status: 200, text: () => Promise.resolve('{"generation":7}') })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({
            stage: 'error',
            progress: 0,
            message: 'VS Code did not become ready. Retry starting the session.',
            error: 'VS Code did not become ready. Retry starting the session.',
            details,
          })),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({
            stage: 'mounting', progress: 90, message: 'Preparing VS Code...', details,
          })),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          text: () => Promise.resolve(JSON.stringify({
            stage: 'ready', generation: 7, progress: 100, message: 'Container ready', details,
          })),
        });

      const cleanup = startSession(
        'session00123', onProgress, onComplete, onError, { retryEditorTimeout: true },
      );

      await vi.advanceTimersByTimeAsync(0);
      expect(onError).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1500);
      expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ stage: 'mounting' }));
      await vi.advanceTimersByTimeAsync(1500);
      expect(onComplete).toHaveBeenCalledOnce();
      expect(onError).not.toHaveBeenCalled();

      cleanup();
    });

    it('forwards the backend error code alongside the message on a definitive start failure', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Container start rejects with the 409 the Worker emits while a managed
      // release is still converging. The code, not the prose, is the contract
      // the session store keys its status refresh off.
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        text: () => Promise.resolve(JSON.stringify({
          error: 'Managed environment update is pending',
          code: 'MANAGED_ENVIRONMENT_UPDATE_PENDING',
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      expect(onError).toHaveBeenCalledWith(
        'Container start failed: Managed environment update is pending',
        'MANAGED_ENVIRONMENT_UPDATE_PENDING'
      );
      expect(onComplete).not.toHaveBeenCalled();

      cleanup();
    });

    it('should use default error message when error field is missing', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Error without error field
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'error',
          progress: 0,
          message: 'Container failed',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      expect(onError).toHaveBeenCalledWith('Container startup failed');

      cleanup();
    });

    it('REQ-SESSION-017: a stalled Start response body expires and late acknowledgement cannot resume polling', async () => {
      let finish!: (body: string) => void;
      const body = new Promise<string>(resolve => { finish = resolve; });
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200, text: () => body });
      const onComplete = vi.fn();
      const onError = vi.fn();
      const cleanup = startSession('session00123', vi.fn(), onComplete, onError);
      try {
        await vi.advanceTimersByTimeAsync(30_000);
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'SESSION_START_UNCONFIRMED');
        finish('{"generation":7}');
        await vi.advanceTimersByTimeAsync(5_000);
        expect(mockFetch).toHaveBeenCalledOnce();
        expect(onComplete).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledOnce();
      } finally { cleanup(); }
    });

    it('REQ-SESSION-017: Error without an acknowledged Start requests authoritative reconciliation', async () => {
      mockFetch.mockRejectedValueOnce(new Error('POST response lost')).mockResolvedValueOnce(Response.json({
        stage: 'error', generation: 6, progress: 0, message: 'Failed',
        details: { bucketName: 'test', container: 'test', path: '/workspace' },
      }));
      const onError = vi.fn();
      const onComplete = vi.fn();
      const cleanup = startSession('session00123', vi.fn(), onComplete, onError);
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'SESSION_START_UNCONFIRMED');
        expect(onComplete).not.toHaveBeenCalled();
      } finally { cleanup(); }
    });

    it('REQ-SESSION-017 AC3: an unacknowledged Start releases despite repeated successful stopped reads', async () => {
      const onComplete = vi.fn();
      const onError = vi.fn();
      mockFetch.mockRejectedValueOnce(new Error('POST response lost')).mockImplementation(async () => Response.json({
        stage: 'stopped', generation: 6, confirmedStopped: true, progress: 0, message: 'Stopped',
        details: { bucketName: 'test', container: 'test', path: '/workspace' },
      }));
      const cleanup = startSession('session00123', vi.fn(), onComplete, onError);
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(onError).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'SESSION_START_UNCONFIRMED');
        expect(onComplete).not.toHaveBeenCalled();
        expect(mockFetch.mock.calls.length).toBeGreaterThan(2);
      } finally { cleanup(); }
    });

    it('REQ-SESSION-017 AC3: releases Start polling after a same-generation confirmed stop', async () => {
      const onComplete = vi.fn();
      const onError = vi.fn();
      const stopped = { stage: 'stopped', generation: 7, progress: 0, message: 'Container not running',
        details: { bucketName: 'test', container: 'test', path: '/workspace' } };
      const reply = (body: object) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
      mockFetch.mockResolvedValueOnce(reply({ generation: 7 }))
        .mockResolvedValueOnce(reply(stopped))
        .mockResolvedValueOnce(reply({ ...stopped, confirmedStopped: true }));
      const cleanup = startSession('session00123', vi.fn(), onComplete, onError);
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(onError).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1500);
        expect(onError).toHaveBeenCalledWith(expect.any(String), 'SESSION_START_UNCONFIRMED');
        expect(onComplete).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(3000);
        expect(mockFetch).toHaveBeenCalledTimes(3);
      } finally { cleanup(); }
    });

    it('should stop polling when cleanup is called', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // First poll - starting (not ready)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'starting',
          progress: 20,
          message: 'Starting container',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      // Run initial operations
      await vi.advanceTimersByTimeAsync(0);

      // Call cleanup to cancel polling
      cleanup();

      // Reset mock call count
      const callCountAfterCleanup = mockFetch.mock.calls.length;

      // Advance timer - should not trigger more polls
      await vi.advanceTimersByTimeAsync(5000);

      // No new fetch calls after cleanup
      expect(mockFetch.mock.calls.length).toBe(callCountAfterCleanup);
    });

    it('should map status details to InitProgress format', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Poll with full details
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'ready', generation: 7,
          progress: 100,
          message: 'Container ready',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            email: 'user@example.com',
            containerStatus: 'running',
            syncStatus: 'success',
            healthServerOk: true,
            terminalServerOk: true,
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      // Find the progress call with 'ready' stage
      const readyCall = onProgress.mock.calls.find(
        call => call[0].stage === 'ready'
      );
      expect(readyCall).toBeDefined();

      const progress = readyCall![0];
      expect(progress.details).toBeDefined();

      // Check container status mapping
      const containerDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Container'
      );
      expect(containerDetail).toEqual({
        key: 'Container',
        value: 'Running',
        status: 'ok',
      });

      // Check sync status mapping
      const syncDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Sync'
      );
      expect(syncDetail).toEqual({
        key: 'Sync',
        value: 'Synced',
        status: 'ok',
      });

      // Check terminal status mapping
      const terminalDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Terminal'
      );
      expect(terminalDetail).toEqual({
        key: 'Terminal',
        value: 'Ready',
        status: 'ok',
      });

      expect(progress.details.map((detail: { key: string }) => detail.key)).not.toContain('User');

      cleanup();
    });

    it('should handle sync failure status', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Poll with sync failure
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'ready', generation: 7,
          progress: 100,
          message: 'Container ready',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            containerStatus: 'running',
            syncStatus: 'failed',
            syncError: 'R2 connection failed',
            terminalServerOk: true,
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      const readyCall = onProgress.mock.calls.find(
        call => call[0].stage === 'ready'
      );
      const progress = readyCall![0];

      const syncDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Sync'
      );
      expect(syncDetail).toEqual({
        key: 'Sync',
        value: 'R2 connection failed',
        status: 'error',
      });

      cleanup();
    });

    it('should handle sync skipped status', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Poll with sync skipped
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'ready', generation: 7,
          progress: 100,
          message: 'Container ready',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            containerStatus: 'running',
            syncStatus: 'skipped',
            terminalServerOk: true,
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      const readyCall = onProgress.mock.calls.find(
        call => call[0].stage === 'ready'
      );
      const progress = readyCall![0];

      const syncDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Sync'
      );
      expect(syncDetail).toEqual({
        key: 'Sync',
        value: 'Skipped',
        status: 'ok',
      });

      cleanup();
    });

    it('should handle sync syncing status', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Poll with sync in progress - then ready
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'syncing',
          progress: 50,
          message: 'Syncing files',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            containerStatus: 'running',
            syncStatus: 'syncing',
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      const syncingCall = onProgress.mock.calls.find(
        call => call[0].stage === 'syncing'
      );
      expect(syncingCall).toBeDefined();

      const progress = syncingCall![0];
      const syncDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Sync'
      );
      expect(syncDetail).toEqual({
        key: 'Sync',
        value: 'Syncing...',
        status: 'pending',
      });

      cleanup();
    });

    it('should handle container healthy status', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Poll with healthy container
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'ready', generation: 7,
          progress: 100,
          message: 'Container ready',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            containerStatus: 'healthy',
            syncStatus: 'success',
            terminalServerOk: true,
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      const readyCall = onProgress.mock.calls.find(
        call => call[0].stage === 'ready'
      );
      const progress = readyCall![0];

      const containerDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Container'
      );
      expect(containerDetail).toEqual({
        key: 'Container',
        value: 'Running',
        status: 'ok',
      });

      cleanup();
    });

    it('should handle terminal starting state', async () => {
      const onProgress = vi.fn();
      const onComplete = vi.fn();
      const onError = vi.fn();

      // Mock container start
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve('{"generation":7}'),
      });

      // Poll with terminal not ready yet
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          stage: 'verifying',
          progress: 80,
          message: 'Verifying services',
          details: {
            userId: 'user-123',
            container: 'container-abc',
            bucket: 'bucket-xyz',
            bucketName: 'my-bucket',
            path: '/workspace',
            containerStatus: 'running',
            syncStatus: 'success',
            healthServerOk: true,
            terminalServerOk: false,
          },
        })),
      });

      const cleanup = startSession('session00123', onProgress, onComplete, onError);

      await vi.advanceTimersByTimeAsync(0);

      const verifyingCall = onProgress.mock.calls.find(
        call => call[0].stage === 'verifying'
      );
      expect(verifyingCall).toBeDefined();

      const progress = verifyingCall![0];
      const terminalDetail = progress.details.find(
        (d: { key: string }) => d.key === 'Terminal'
      );
      expect(terminalDetail).toEqual({
        key: 'Terminal',
        value: 'Starting...',
        status: 'pending',
      });

      cleanup();
    });
  });

  // ==========================================================================
  // updateSession Tests
  // ==========================================================================
  describe('updateSession', () => {
    it('should call PATCH /api/sessions/:id with JSON body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          session: {
            id: 'session123abc',
            name: 'Renamed Session',
            createdAt: '2024-01-01T00:00:00Z',
            lastAccessedAt: '2024-01-02T00:00:00Z',
          },
        })),
      });

      const result = await updateSession('session123abc', { name: 'Renamed Session' });

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/sessions/session123abc',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ name: 'Renamed Session' }),
          headers: expect.objectContaining({ 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }),
        })
      );
      expect(result.id).toBe('session123abc');
      expect(result.name).toBe('Renamed Session');
    });

    it('should send tabConfig in patch payload', async () => {
      const tabConfig = [
        { id: '1', command: 'claude', label: 'claude' },
        { id: '2', command: 'yazi', label: 'yazi' },
      ];

      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({
          session: {
            id: 'session123abc',
            name: 'Session',
            createdAt: '2024-01-01T00:00:00Z',
            lastAccessedAt: '2024-01-02T00:00:00Z',
            tabConfig,
          },
        })),
      });

      await updateSession('session123abc', { tabConfig });

      expect(mockFetch).toHaveBeenCalledWith(
        '/api/sessions/session123abc',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ tabConfig }),
          headers: expect.objectContaining({ 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }),
        })
      );
    });

    it('should throw on invalid session ID format', async () => {
      await expect(updateSession('INVALID!', { name: 'test' })).rejects.toThrow('Invalid session ID format');
    });

    it('should throw on API error', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: () => Promise.resolve('Session not found'),
      });

      await expect(updateSession('session123abc', { name: 'test' })).rejects.toThrow('Session not found');
    });
  });

  // ==========================================================================
  // WebSocket URL Helper Tests
  // ==========================================================================
  describe('getTerminalWebSocketUrl', () => {
    it('should generate correct WebSocket URL', () => {
      // Mock window.location
      Object.defineProperty(globalThis, 'window', {
        value: {
          location: {
            protocol: 'https:',
            host: 'codeflare.workers.dev',
            href: 'https://codeflare.workers.dev/',
          },
        },
        writable: true,
      });

      const url = getTerminalWebSocketUrl('session123abc', '2');

      expect(url).toBe('wss://codeflare.workers.dev/api/terminal/session123abc-2/ws');
    });

    it('should use ws: protocol for http:', () => {
      Object.defineProperty(globalThis, 'window', {
        value: {
          location: {
            protocol: 'http:',
            host: 'localhost:3000',
            href: 'http://localhost:3000/',
          },
        },
        writable: true,
      });

      const url = getTerminalWebSocketUrl('session123abc', '1');

      expect(url).toBe('ws://localhost:3000/api/terminal/session123abc-1/ws');
    });

    it('should default to terminal ID 1', () => {
      Object.defineProperty(globalThis, 'window', {
        value: {
          location: {
            protocol: 'https:',
            host: 'codeflare.workers.dev',
            href: 'https://codeflare.workers.dev/',
          },
        },
        writable: true,
      });

      const url = getTerminalWebSocketUrl('session123abc');

      expect(url).toMatch(/\/api\/terminal\/session123abc-1\/ws/);
    });
  });

  // ==========================================================================
  // LLM Keys API Tests
  // ==========================================================================
  describe('Administration API contracts', () => {
    const response = (body: unknown) => ({
      ok: true,
      status: 200,
      text: () => Promise.resolve(JSON.stringify(body)),
    });
    const run = {
      version: 1 as const,
      runId: 'run-1',
      section: 'domain' as const,
      baseRevision: 1,
      initiatedBy: 'admin@example.com',
      state: 'succeeded' as const,
      tasks: [],
      createdAt: '2026-08-30T00:00:00.000Z',
      updatedAt: '2026-08-30T00:01:00.000Z',
    };

    it.each(['default', 'onboarding', 'saas', 'enterprise'])('REQ-AGENT-227 AC1: accepts the portal Environment response contract in %s', async mode => {
      const configuration = {
        mode, revision: 1, applicableSections: ['domain', 'mcpPortals'],
        sections: { mcpPortals: { portals: [{ name: 'tools', url: 'https://portal.example.com/mcp' }] } },
        activeRunId: null, latest: {},
      };
      mockFetch.mockResolvedValueOnce(response(configuration));
      expect(await getAdminConfiguration()).toEqual(configuration);
    });

    it('REQ-AGENT-227 AC1: portal presentation does not widen executable configuration contracts', async () => {
      mockFetch.mockResolvedValueOnce(response({ ...run, section: 'mcpPortals' }));
      await expect(getConfigurationRun('run-1')).rejects.toThrow();
      mockFetch.mockResolvedValueOnce(response({
        mode: 'default', revision: 1, applicableSections: ['unknownSection'],
        sections: {}, activeRunId: null, latest: {},
      }));
      await expect(getAdminConfiguration()).rejects.toThrow();
    });

    it('requests bounded administration reads with their supplied cursors', async () => {
      mockFetch
        .mockResolvedValueOnce(response({ mode: 'default', revision: 1, applicableSections: ['domain'], sections: {}, activeRunId: null, latest: {} }))
        .mockResolvedValueOnce(response({ period: 'day', start: '2026-08-30', timezone: 'UTC', sort: 'runtimeSeconds', direction: 'desc', summary: { runtimeSeconds: 0, sessionCount: 0, activeUsers: 0 }, series: [], dataSince: null, historyUpdatedAt: null, users: [], nextCursor: 'usage-next' }))
        .mockResolvedValueOnce(response({ userKey: 'a'.repeat(64), email: 'user@example.com', accountStatus: 'active', dataSince: '2026-08-30', deletedAt: null, runtimeSeconds: 1, sessionCount: 1, historyUpdatedAt: '2026-08-30T00:00:00.000Z', period: 'day', start: '2026-08-30', timezone: 'UTC' }))
        .mockResolvedValueOnce(response({ items: [run], nextCursor: 'run-next' }))
        .mockResolvedValueOnce(response(run))
        .mockResolvedValueOnce(response({ deliveries: [], nextCursor: 'delivery-next' }));

      await getAdminConfiguration();
      await getAdminUsage({ period: 'day', start: '2026-08-30', cursor: 'usage-cursor', limit: 50 });
      await getAdminUsageUser('a'.repeat(64), 'day', '2026-08-30');
      await getConfigurationRuns('run-cursor');
      await getConfigurationRun('run-1');
      await getUsageReportDeliveries('delivery-cursor');

      expect(mockFetch.mock.calls.map(([url]) => url)).toEqual([
        '/api/admin/configuration',
        '/api/admin/usage?period=day&start=2026-08-30&cursor=usage-cursor&limit=50',
        `/api/admin/usage/users/${'a'.repeat(64)}?period=day&start=2026-08-30`,
        '/api/admin/configuration-runs?limit=50&cursor=run-cursor',
        '/api/admin/configuration-runs/run-1',
        '/api/admin/usage-report-deliveries?limit=50&cursor=delivery-cursor',
      ]);
      expect(mockFetch.mock.calls.every(([, options]) => options.credentials === 'same-origin')).toBe(true);
    });

    it('validates exact reasoning catalog, inventory, and discovery contracts', async () => {
      const hash = 'a'.repeat(64);
      mockFetch
        .mockResolvedValueOnce(response({
          schemaVersion: 1,
          profiles: [{ id: 'workers-ai-glm-thinking', name: 'GLM thinking', revision: 1, hash, supportedLevels: ['off', 'medium'] }],
          notices: [{ id: 'gpt-oss-tool-replay', title: 'GPT-OSS tool replay unsupported', assignable: false }],
          usage: [{ profileRef: { id: 'workers-ai-glm-thinking', revision: 1, hash }, routes: ['development'] }],
          routes: ['development'],
          routeCatalogStatus: 'ready',
        }))
        .mockResolvedValueOnce(response({ schemaVersion: 1, route: 'development', routeVersion: 'route-v1', legs: [{ nodeId: 'primary', provider: 'workers-ai', declaredModel: '@cf/zai-org/glm' }], paths: [], warnings: [] }))
        .mockResolvedValueOnce(response({ classification: 'Verified', accounting: { logicalProbes: 2, httpAttempts: 3 }, normalizedDraft: { schemaVersion: 1 } }))
        .mockResolvedValueOnce(response({ route: 'development', classification: 'Verified', assignable: true, matchedCandidateProfileId: 'workers-ai-glm-thinking', profileDraft: { schemaVersion: 1 } }));

      const catalog = await getReasoningCatalog();
      await getReasoningRouteInventory('development');
      await discoverReasoningCompatibility({ route: 'development', profileRef: { id: 'workers-ai-glm-thinking', revision: 1, hash }, maxCompletionTokens: 32 });
      const generated = await discoverReasoningCompatibility({ route: 'development', maxCompletionTokens: 512 });

      expect(catalog.notices[0].name).toBe('GPT-OSS tool replay unsupported');
      expect(catalog.routes).toEqual(['development']);
      expect(mockFetch).toHaveBeenNthCalledWith(1, '/api/admin/reasoning/catalog', expect.objectContaining({ credentials: 'same-origin' }));
      expect(mockFetch).toHaveBeenNthCalledWith(2, '/api/admin/reasoning/routes/development/inventory', expect.objectContaining({ credentials: 'same-origin' }));
      expect(mockFetch).toHaveBeenNthCalledWith(3, '/api/admin/reasoning/discover', expect.objectContaining({ method: 'POST', body: JSON.stringify({ route: 'development', profileRef: { id: 'workers-ai-glm-thinking', revision: 1, hash }, maxCompletionTokens: 32 }) }));
      expect(mockFetch).toHaveBeenNthCalledWith(4, '/api/admin/reasoning/discover', expect.objectContaining({ method: 'POST', body: JSON.stringify({ route: 'development', maxCompletionTokens: 512 }) }));
      expect(generated.profileDraft).toEqual({ schemaVersion: 1 });
    });

    it('submits exact preview, run, and report-test contracts', async () => {
      mockFetch
        .mockResolvedValueOnce(response({ section: 'domain', baseRevision: 1, currentRevision: 1, changes: [], tasks: [], warnings: [], exclusions: [] }))
        .mockResolvedValueOnce({ ok: true, status: 202 })
        .mockResolvedValueOnce(response({ dispatchId: 'test-1', deliveryKind: 'test', state: 'pending' }));
      const values = { customDomain: 'example.com' };
      const body = JSON.stringify({ section: 'domain', baseRevision: 1, values });

      await previewConfiguration('domain', 1, values);
      await expect(startConfigurationRun('domain', 1, values)).resolves.toMatchObject({ status: 202 });
      await sendUsageReportTest();

      expect(mockFetch).toHaveBeenNthCalledWith(1, '/api/admin/configuration-previews', expect.objectContaining({ method: 'POST', body }));
      expect(mockFetch).toHaveBeenNthCalledWith(2, '/api/admin/configuration-runs', expect.objectContaining({ method: 'POST', body, credentials: 'same-origin' }));
      expect(mockFetch).toHaveBeenNthCalledWith(3, '/api/admin/usage-report-tests', expect.objectContaining({ method: 'POST' }));
    });

    it('REQ-ENTERPRISE-081: preserves authoritative preview validation fields in a typed request error', async () => {
      const body = {
        error: 'Environment values are invalid',
        fields: { reasoningConfiguration: ['Route development requires an exact verification'] },
      };
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: () => Promise.resolve(JSON.stringify(body)),
      });

      await expect(previewConfiguration('aiRouting', 7, {})).rejects.toMatchObject({ status: 400, body });
    });

    it('REQ-ENTERPRISE-081: preserves a plain-text preview failure message', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 502,
        statusText: 'Bad Gateway',
        text: () => Promise.resolve('Gateway validation is temporarily unavailable'),
      });

      await expect(previewConfiguration('aiRouting', 7, {})).rejects.toMatchObject({
        status: 502,
        message: 'Gateway validation is temporarily unavailable',
      });
    });

    it('submits explicit warning confirmations with the reviewed revision', async () => {
      mockFetch.mockResolvedValueOnce({ ok: true, status: 202 });
      const values = { dynamicRoutes: ['development'] };
      await startConfigurationRun('aiRouting', 7, values, ['reasoning_profile_unverified']);
      expect(mockFetch).toHaveBeenCalledWith('/api/admin/configuration-runs', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ section: 'aiRouting', baseRevision: 7, values, confirmedWarnings: ['reasoning_profile_unverified'] }),
      }));
    });

    it('returns a typed configuration conflict from a failed run request', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        json: () => Promise.resolve({ error: 'revision_conflict', currentRevision: 2 }),
      });

      await expect(startConfigurationRun('domain', 1, {})).rejects.toMatchObject({
        status: 409,
        body: { error: 'revision_conflict', currentRevision: 2 },
      });
    });
  });

  describe('LLM Keys API', () => {
    it('getLlmKeys calls GET /api/llm-keys', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ openaiApiKey: '****1234' })),
      });

      const result = await getLlmKeys();
      expect(result.openaiApiKey).toBe('****1234');
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/llm-keys',
        expect.objectContaining({ credentials: 'same-origin' }),
      );
    });

    it('updateLlmKeys calls PUT /api/llm-keys with body', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ openaiApiKey: '****test' })),
      });

      const result = await updateLlmKeys({ openaiApiKey: 'sk-new-key', geminiApiKey: null });
      expect(result.openaiApiKey).toBe('****test');
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/llm-keys',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ openaiApiKey: 'sk-new-key', geminiApiKey: null }),
        }),
      );
    });

    it('deleteLlmKeys calls DELETE /api/llm-keys', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify({ success: true })),
      });

      await deleteLlmKeys();
      expect(mockFetch).toHaveBeenCalledWith(
        '/api/llm-keys',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
  });
});
