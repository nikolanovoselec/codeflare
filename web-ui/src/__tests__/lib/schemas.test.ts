import { describe, it, expect } from 'vitest';
import {
  AgentTypeSchema,
  SessionWorkspaceSchema,
  UserPreferencesSchema,
  SessionSchema,
  BatchSessionStatusResponseSchema,
  SessionAncillaryStatusResponseSchema,
  StorageStatsResponseSchema,
  StoragePreviewTextResponseSchema,
  StoragePreviewImageResponseSchema,
  StoragePreviewBinaryResponseSchema,
} from '../../lib/schemas';

describe('AgentTypeSchema', () => {
  const validAgentTypes = ['claude-code', 'codex', 'copilot', 'antigravity', 'opencode', 'pi', 'bash'];

  it('contains exactly the expected 7 agent types', () => {
    expect([...AgentTypeSchema.options].sort()).toEqual([...validAgentTypes].sort());
  });

  it('has exactly 7 options', () => {
    expect(AgentTypeSchema.options).toHaveLength(7);
  });

  it.each(validAgentTypes)('accepts "%s" as a valid agent type', (agentType) => {
    expect(AgentTypeSchema.safeParse(agentType).success).toBe(true);
  });

  it('accepts "opencode" via parse', () => {
    expect(AgentTypeSchema.parse('opencode')).toBe('opencode');
  });

  it('rejects invalid agent type strings', () => {
    expect(AgentTypeSchema.safeParse('invalid').success).toBe(false);
    expect(AgentTypeSchema.safeParse('cursor').success).toBe(false);
    expect(AgentTypeSchema.safeParse('').success).toBe(false);
  });

  it('rejects non-string values', () => {
    expect(AgentTypeSchema.safeParse(123).success).toBe(false);
    expect(AgentTypeSchema.safeParse(null).success).toBe(false);
    expect(AgentTypeSchema.safeParse(undefined).success).toBe(false);
    expect(AgentTypeSchema.safeParse(true).success).toBe(false);
  });

  it('safeParse returns data on success', () => {
    const result = AgentTypeSchema.safeParse('opencode');
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe('opencode');
    }
  });

  it('safeParse returns error on failure', () => {
    const result = AgentTypeSchema.safeParse('not-an-agent');
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeDefined();
    }
  });
});

it('REQ-AGENT-019 AC4: preserves strict graph choices on preference load and update', () => {
  for (const strictGraphValidation of [false, true]) {
    expect(UserPreferencesSchema.parse({ strictGraphValidation })).toEqual({ strictGraphValidation });
  }
  expect(UserPreferencesSchema.safeParse({ strictGraphValidation: 'true' }).success).toBe(false);
});

describe('default workspace preference schema', () => {
  it.each(['terminal', 'vscode'] as const)('accepts %s as a session workspace', (workspace) => {
    expect(SessionWorkspaceSchema.parse(workspace)).toBe(workspace);
    expect(UserPreferencesSchema.parse({ defaultWorkspace: workspace })).toEqual({ defaultWorkspace: workspace });
  });

  it('rejects unsupported workspaces', () => {
    expect(SessionWorkspaceSchema.safeParse('browser').success).toBe(false);
  });
});

describe('session workspace and readiness schemas', () => {
  it('defaults historical sessions to Terminal and preserves VS Code readiness', () => {
    const base = { id: 'session-1', name: 'Session', createdAt: '2026-01-01', lastAccessedAt: '2026-01-01' };
    expect(SessionSchema.parse(base).workspace).toBe('terminal');
    expect(SessionSchema.parse({ ...base, workspace: 'vscode', editorReady: true })).toMatchObject({
      workspace: 'vscode', editorReady: true,
    });
  });

  it('carries editor readiness through batch status', () => {
    const parsed = BatchSessionStatusResponseSchema.parse({
      statuses: { 'session-1': { status: 'running', editorReady: true } },
    });
    expect(parsed.statuses['session-1'].editorReady).toBe(true);
  });
});

describe('SessionAncillaryStatusResponseSchema storageStats', () => {
  it('REQ-STOR-023 AC5: transports the closed runtime incompatibility reason without arbitrary diagnostic text', () => {
    const status = {
      maxSessions: 3, managedReleaseStatus: 'update_pending', preseedNeedsUpgrade: false,
      managedReleaseBlockedReason: 'runtime_incompatible',
    };
    expect(SessionAncillaryStatusResponseSchema.parse(status)).toEqual(status);
    expect(SessionAncillaryStatusResponseSchema.safeParse({
      ...status, managedReleaseBlockedReason: 'arbitrary-backend-error',
    }).success).toBe(false);
  });

  it('accepts storageStats field', () => {
    const data = {
      maxSessions: 3,
      storageStats: { totalFiles: 42, totalFolders: 10, totalSizeBytes: 1048576 },
    };
    const result = SessionAncillaryStatusResponseSchema.safeParse(data);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.storageStats).toEqual({
        totalFiles: 42,
        totalFolders: 10,
        totalSizeBytes: 1048576,
      });
    }
  });

  it('accepts response without storageStats', () => {
    const data = { maxSessions: 3 };
    const result = SessionAncillaryStatusResponseSchema.safeParse(data);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.storageStats).toBeUndefined();
    }
  });
});

describe('Storage Stats Schema', () => {
  it('validates a complete stats response', () => {
    const data = { totalFiles: 42, totalFolders: 5, totalSizeBytes: 1048576 };
    expect(() => StorageStatsResponseSchema.parse(data)).not.toThrow();
    const parsed = StorageStatsResponseSchema.parse(data);
    expect(parsed.totalFiles).toBe(42);
    expect(parsed.totalFolders).toBe(5);
    expect(parsed.totalSizeBytes).toBe(1048576);
  });

  it('rejects missing totalFiles', () => {
    const data = { totalFolders: 5, totalSizeBytes: 1048576 };
    expect(() => StorageStatsResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing totalFolders', () => {
    const data = { totalFiles: 42, totalSizeBytes: 1048576 };
    expect(() => StorageStatsResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing totalSizeBytes', () => {
    const data = { totalFiles: 42, totalFolders: 5 };
    expect(() => StorageStatsResponseSchema.parse(data)).toThrow();
  });

  it('rejects non-number totalFiles', () => {
    const data = { totalFiles: 'many', totalFolders: 5, totalSizeBytes: 1048576 };
    expect(() => StorageStatsResponseSchema.parse(data)).toThrow();
  });

  it('accepts zero values', () => {
    const data = { totalFiles: 0, totalFolders: 0, totalSizeBytes: 0 };
    expect(() => StorageStatsResponseSchema.parse(data)).not.toThrow();
  });
});

describe('Storage Preview Text Schema', () => {
  it('validates a text preview response', () => {
    const data = {
      type: 'text' as const,
      content: 'Hello, world!',
      size: 13,
      lastModified: '2025-01-15T10:30:00Z',
    };
    expect(() => StoragePreviewTextResponseSchema.parse(data)).not.toThrow();
    const parsed = StoragePreviewTextResponseSchema.parse(data);
    expect(parsed.type).toBe('text');
    expect(parsed.content).toBe('Hello, world!');
    expect(parsed.size).toBe(13);
    expect(parsed.lastModified).toBe('2025-01-15T10:30:00Z');
  });

  it('rejects wrong type literal', () => {
    const data = { type: 'image', content: 'text', size: 4, lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewTextResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing content', () => {
    const data = { type: 'text', size: 13, lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewTextResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing size', () => {
    const data = { type: 'text', content: 'hi', lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewTextResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing lastModified', () => {
    const data = { type: 'text', content: 'hi', size: 2 };
    expect(() => StoragePreviewTextResponseSchema.parse(data)).toThrow();
  });
});

describe('Storage Preview Image Schema', () => {
  it('validates an image preview response', () => {
    const data = {
      type: 'image' as const,
      url: 'https://example.com/image.png',
      size: 204800,
      lastModified: '2025-01-15T10:30:00Z',
    };
    expect(() => StoragePreviewImageResponseSchema.parse(data)).not.toThrow();
    const parsed = StoragePreviewImageResponseSchema.parse(data);
    expect(parsed.type).toBe('image');
    expect(parsed.url).toBe('https://example.com/image.png');
  });

  it('rejects wrong type literal', () => {
    const data = { type: 'text', url: 'https://example.com/img.png', size: 100, lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewImageResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing url', () => {
    const data = { type: 'image', size: 100, lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewImageResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing size', () => {
    const data = { type: 'image', url: 'https://example.com/img.png', lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewImageResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing lastModified', () => {
    const data = { type: 'image', url: 'https://example.com/img.png', size: 100 };
    expect(() => StoragePreviewImageResponseSchema.parse(data)).toThrow();
  });
});

describe('Storage Preview Binary Schema', () => {
  it('validates a binary preview response', () => {
    const data = {
      type: 'binary' as const,
      size: 1048576,
      lastModified: '2025-01-15T10:30:00Z',
    };
    expect(() => StoragePreviewBinaryResponseSchema.parse(data)).not.toThrow();
    const parsed = StoragePreviewBinaryResponseSchema.parse(data);
    expect(parsed.type).toBe('binary');
    expect(parsed.size).toBe(1048576);
  });

  it('rejects wrong type literal', () => {
    const data = { type: 'text', size: 100, lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewBinaryResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing size', () => {
    const data = { type: 'binary', lastModified: '2025-01-01T00:00:00Z' };
    expect(() => StoragePreviewBinaryResponseSchema.parse(data)).toThrow();
  });

  it('rejects missing lastModified', () => {
    const data = { type: 'binary', size: 100 };
    expect(() => StoragePreviewBinaryResponseSchema.parse(data)).toThrow();
  });
});
