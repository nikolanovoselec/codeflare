import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Env } from '../../types';
import type { AuthVariables } from '../../middleware/auth';
import { ValidationError } from '../../lib/error-types';
import { createMockKV } from '../helpers/mock-kv';

// Track mock state for assertions - vi.hoisted() ensures these are available when vi.mock() factory runs
const { mockFetch, mockCreateR2Client, mockGetR2Url, mockParseListObjectsXml } = vi.hoisted(() => {
  const mockFetch = vi.fn();
  return {
    mockFetch,
    mockCreateR2Client: vi.fn(() => ({ fetch: mockFetch })),
    mockGetR2Url: vi.fn((endpoint: string, bucket: string) => `${endpoint}/${bucket}`),
    mockParseListObjectsXml: vi.fn(),
  };
});

// Mock r2-client module
vi.mock('../../lib/r2-client', () => ({
  createR2Client: mockCreateR2Client,
  getR2Url: mockGetR2Url,
  parseListObjectsXml: mockParseListObjectsXml,
}));

// Mock r2-config
vi.mock('../../lib/r2-config', () => ({
  getR2Config: vi.fn().mockResolvedValue({
    accountId: 'test-account',
    endpoint: 'https://test.r2.cloudflarestorage.com',
  }),
}));

// Import after mocks are set up
import statsRoutes from '../../routes/storage/stats';

describe('Storage Stats Routes / REQ-STOR-006 (storage stats endpoint reports bytes + object counts per tier quota) / REQ-STOR-014 (R2 object listing pagination via continuationToken)', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    vi.clearAllMocks();

    // Default: non-truncated response with one file inside a folder
    mockParseListObjectsXml.mockReturnValue({
      objects: [
        { key: 'folder/test.txt', size: 100, lastModified: '2024-01-01T00:00:00Z' },
      ],
      prefixes: [],
      isTruncated: false,
    });

    mockFetch.mockResolvedValue(new Response('<ListBucketResult></ListBucketResult>', { status: 200 }));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function createTestApp() {
    const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

    app.onError((err, c) => {
      if (err instanceof ValidationError) {
        return c.json(err.toJSON(), err.statusCode as ContentfulStatusCode);
      }
      return c.json({ error: err.message }, 500);
    });

    app.use('*', async (c, next) => {
      c.env = {
        KV: mockKV as unknown as KVNamespace,
        R2_ACCESS_KEY_ID: 'test-key',
        R2_SECRET_ACCESS_KEY: 'test-secret',
      } as unknown as Env;
      c.set('user', { email: 'test@example.com', authenticated: true });
      c.set('bucketName', 'test-bucket');
      return next();
    });

    app.route('/stats', statsRoutes);
    return app;
  }

  describe('GET /stats', () => {
    it('returns 200 with correct shape', async () => {
      const app = createTestApp();

      const res = await app.request('/stats');
      expect(res.status).toBe(200);

      const body = await res.json() as {
        totalFiles: number;
        totalFolders: number;
        totalSizeBytes: number;
      };
      expect(body).toHaveProperty('totalFiles');
      expect(body).toHaveProperty('totalFolders');
      expect(body).toHaveProperty('totalSizeBytes');
      expect(body.totalFiles).toBe(1);
      expect(body.totalFolders).toBe(1);
      expect(body.totalSizeBytes).toBe(100);
    });

    it('REQ-STOR-014 AC5: returns complete totals when KV throttles the fill and caches the next fresh scan', async () => {
      const app = createTestApp();
      const cacheKey = 'storage-stats:test-bucket';
      const put = mockKV.put.getMockImplementation()!;
      mockKV.put.mockImplementation(async (key, value, options) => {
        if (key !== cacheKey) return put(key, value, options);
        // Only this fill is throttled. Retrying it would cache an obsolete listing.
        mockKV.put.mockImplementation(put);
        throw new Error('KV PUT failed: 429 Too Many Requests');
      });
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const response = await app.request('/stats');
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          bucketName: 'test-bucket', totalFiles: 1, totalFolders: 1, totalSizeBytes: 100,
          folderTotals: { 'folder/': { count: 1, sizeBytes: 100 } }, maxStorageBytes: null,
        });
        expect(await mockKV.get(cacheKey, 'json')).toBeNull();

        mockFetch.mockResolvedValue(new Response('<ListBucketResult></ListBucketResult>'));
        mockParseListObjectsXml.mockReturnValue({ objects: [], prefixes: [], isTruncated: false });
        const fresh = { totalFiles: 0, totalFolders: 0, totalSizeBytes: 0, folderTotals: {}, maxStorageBytes: null };
        expect(await (await app.request('/stats')).json()).toEqual({ ...fresh, bucketName: 'test-bucket' });
        const cached = await mockKV.get(cacheKey, 'json');
        expect(cached).toEqual({ ...fresh, cachedAt: expect.any(Number) });

        // The throttled scan must not overwrite the new totals during upload backoff.
        await vi.advanceTimersByTimeAsync(15_000);
        expect(await mockKV.get(cacheKey, 'json')).toEqual(cached);
      } finally {
        vi.useRealTimers();
      }
    });

    it('REQ-STOR-014 AC5: a non-throttle cache write error still fails the request', async () => {
      const put = mockKV.put.getMockImplementation()!;
      mockKV.put.mockImplementation(async (key, value, options) => {
        if (key === 'storage-stats:test-bucket') throw new Error('KV PUT failed: 403 Forbidden');
        await put(key, value, options);
      });
      const response = await createTestApp().request('/stats');
      expect(response.status).toBe(500);
      expect(await mockKV.get('storage-stats:test-bucket', 'json')).toBeNull();
    });

    it('REQ-STOR-014 AC6: computes exact descendant totals once across the owner listing and reuses the same cache', async () => {
      const { parseListObjectsXml } = await vi.importActual<typeof import('../../lib/r2-client')>('../../lib/r2-client');
      mockParseListObjectsXml.mockImplementation(parseListObjectsXml);
      const pages = [
        '<IsTruncated>true</IsTruncated><NextContinuationToken>next+/=</NextContinuationToken>'
          + '<Contents><Key>A&amp;B/</Key><Size>0</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>'
          + '<Contents><Key>A&amp;B/.nested/empty.txt</Key><Size>0</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>',
        '<IsTruncated>false</IsTruncated>' + [
          ['A&amp;B/.nested/report', 100], ['A&amp;B/direct', 12], ['A&amp;B/empty/', 0],
          ['A&amp;BC/other', 3], ['a&amp;b/lower', 4], ['root', 5],
        ].map(([key, size]) => `<Contents><Key>${key}</Key><Size>${size}</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>`).join(''),
      ];
      const requests: { method: string; path: string; params: Record<string, string> }[] = [];
      mockFetch.mockImplementation(async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        requests.push({ method: init?.method ?? 'GET', path: url.pathname, params: Object.fromEntries(url.searchParams) });
        return new Response(`<ListBucketResult>${pages.shift()}</ListBucketResult>`);
      });
      const app = createTestApp();
      const totals = {
        totalFiles: 6, totalFolders: 5, totalSizeBytes: 124,
        folderTotals: {
          'A&B/': { count: 3, sizeBytes: 112 },
          'A&B/.nested/': { count: 2, sizeBytes: 100 },
          'A&B/empty/': { count: 0, sizeBytes: 0 },
          'A&BC/': { count: 1, sizeBytes: 3 },
          'a&b/': { count: 1, sizeBytes: 4 },
        },
      };
      const response = { ...totals, bucketName: 'test-bucket', maxStorageBytes: null };
      expect(await (await app.request('/stats?bucketName=foreign&prefix=A')).json()).toEqual(response);
      expect(await mockKV.get('storage-stats:test-bucket', 'json')).toEqual({ ...totals, maxStorageBytes: null, cachedAt: expect.any(Number) });
      expect(await (await app.request('/stats')).json()).toEqual(response);
      const params = { 'list-type': '2', 'max-keys': '1000' };
      expect(requests).toEqual([
        { method: 'GET', path: '/test-bucket', params },
        { method: 'GET', path: '/test-bucket', params: { ...params, 'continuation-token': 'next+/=' } },
      ]);
    });

    it('REQ-STOR-014 AC7: a complete 1024-prefix cache hit retains details and quota without listing', async () => {
      const folderTotals = Object.fromEntries(Array.from({ length: 1024 }, (_, n) => [`f${n}/`, { count: 1, sizeBytes: 2 }]));
      const stats = { totalFiles: 1024, totalFolders: 1024, totalSizeBytes: 2048, maxStorageBytes: 8192, folderTotals };
      mockKV._set('storage-stats:test-bucket', { ...stats, cachedAt: Date.now() });
      const requests: string[] = [];
      mockFetch.mockImplementation(async (url: string) => { requests.push(url); return new Response(null, { status: 503 }); });
      expect(await (await createTestApp().request('/stats')).json()).toEqual({ ...stats, bucketName: 'test-bucket' });
      expect(requests).toEqual([]);
    });

    it.each([
      ['entry count', 1025, 'f'],
      ['UTF-8 JSON bytes', 100, '界'.repeat(240)],
    ] as const)('REQ-STOR-014 AC7: exceeding the %s budget drops all details but finishes the bucket scan', async (_budget, count, stem) => {
      const objects = Array.from({ length: count }, (_, n) => ({ key: `${stem}${n}/file`, size: 2 }));
      mockParseListObjectsXml.mockReturnValueOnce({ objects: objects.slice(0, 900), isTruncated: true, nextContinuationToken: 'more' })
        .mockReturnValueOnce({ objects: [...objects.slice(900), { key: 'root-file', size: 7 }], isTruncated: false });
      mockFetch.mockImplementation(async () => new Response('<ListBucketResult/>'));
      const app = createTestApp();
      const totals = { totalFiles: count + 1, totalFolders: count, totalSizeBytes: 2 * count + 7, maxStorageBytes: null };
      expect(await (await app.request('/stats')).json()).toEqual({ ...totals, bucketName: 'test-bucket' });
      expect(await mockKV.get('storage-stats:test-bucket', 'json')).toEqual({ ...totals, cachedAt: expect.any(Number) });
    });

    it.each([
      ['partial', { 'one/': { count: 1, sizeBytes: 5 } }],
      ['invalid', { 'one/': { count: 1, sizeBytes: 5 }, 'two/': { count: 1, sizeBytes: -1 } }],
    ])('REQ-STOR-014 AC7: a %s cached map does not cost a new scan or lose quota', async (_reason, folderTotals) => {
      const totals = { totalFiles: 2, totalFolders: 2, totalSizeBytes: 9, maxStorageBytes: 8192 };
      mockKV._set('storage-stats:test-bucket', { ...totals, folderTotals, cachedAt: Date.now() });
      const requests: string[] = [];
      mockFetch.mockImplementation(async (url: string) => { requests.push(url); return new Response(null, { status: 503 }); });
      expect(await (await createTestApp().request('/stats')).json()).toEqual({ ...totals, bucketName: 'test-bucket' });
      expect(requests).toEqual([]);
    });

    it('paginates through IsTruncated responses', async () => {
      const { parseListObjectsXml } = await vi.importActual<typeof import('../../lib/r2-client')>('../../lib/r2-client');
      mockParseListObjectsXml.mockImplementation(parseListObjectsXml);
      const page = (key: string, size: number, next?: string) => new Response(
        `<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">`
        + `<Name>test-bucket</Name><KeyCount>1</KeyCount><IsTruncated>${Boolean(next)}</IsTruncated>`
        + (next ? `<NextContinuationToken>${next}</NextContinuationToken>` : '')
        + `<Contents><Key>${key}</Key><Size>${size}</Size><LastModified>2024-01-01T00:00:00Z</LastModified></Contents></ListBucketResult>`,
      );
      mockFetch.mockResolvedValueOnce(page('folder1/file1.txt', 50, 'token-abc'))
        .mockResolvedValueOnce(page('folder2/file2.txt', 75));

      const app = createTestApp();

      const res = await app.request('/stats');
      expect(res.status).toBe(200);

      const body = await res.json() as {
        totalFiles: number;
        totalFolders: number;
        totalSizeBytes: number;
      };
      expect(body.totalFiles).toBe(2);
      expect(body.totalFolders).toBe(2);
      expect(body.totalSizeBytes).toBe(125);

      // Should have made 2 fetch calls
      expect(mockFetch).toHaveBeenCalledTimes(2);

      // Second call should include the continuation token
      const secondUrl = mockFetch.mock.calls[1][0] as string;
      const urlParams = new URLSearchParams(secondUrl.split('?')[1]);
      expect(urlParams.get('continuation-token')).toBe('token-abc');
    });

    it.each([
      ['incomplete second page', [
        '<IsTruncated>true</IsTruncated><NextContinuationToken>more</NextContinuationToken><Contents><Key>one/file</Key><Size>3</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>',
        '<IsTruncated>false</IsTruncated><KeyCount>1</KeyCount>',
      ]],
      ['missing continuation', ['<IsTruncated>true</IsTruncated>']],
      ['repeated continuation', Array(2).fill('<IsTruncated>true</IsTruncated><NextContinuationToken>same</NextContinuationToken>') as string[]],
      ['missing truncation state', ['']],
      ['ambiguous truncation state', ['<IsTruncated>false</IsTruncated><IsTruncated>unknown</IsTruncated>']],
      ['ambiguous object size', ['<IsTruncated>false</IsTruncated><Contents><Key>bad.txt</Key><Size>1</Size><Size/><LastModified>2024-01-01T00:00:00Z</LastModified></Contents>']],
      ['invalid object size', ['<IsTruncated>false</IsTruncated><Contents><Key>bad.txt</Key><Size>-1</Size><LastModified>2024-01-01T00:00:00Z</LastModified></Contents>']],
    ] as const)('REQ-STOR-014 AC1: refuses to cache a listing with %s', async (_reason, pages) => {
      const { parseListObjectsXml } = await vi.importActual<typeof import('../../lib/r2-client')>('../../lib/r2-client');
      mockParseListObjectsXml.mockImplementation(parseListObjectsXml);
      for (const page of pages) mockFetch.mockResolvedValueOnce(new Response(`<ListBucketResult>${page}</ListBucketResult>`));
      mockFetch.mockImplementation(async () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'));
      const response = await createTestApp().request('/stats');
      expect(response.status).toBe(500);
      expect(await mockKV.get('storage-stats:test-bucket', 'json')).toBeNull();
    });

    it('REQ-STOR-014 AC1: a continuation 404 is not an empty bucket', async () => {
      mockParseListObjectsXml.mockReturnValueOnce({ objects: [], prefixes: [], isTruncated: true, nextContinuationToken: 'next' });
      mockFetch.mockResolvedValueOnce(new Response('<ListBucketResult/>'))
        .mockResolvedValueOnce(new Response(null, { status: 404 }));
      const response = await createTestApp().request('/stats');
      expect(response.status).toBe(500);
      expect(await mockKV.get('storage-stats:test-bucket', 'json')).toBeNull();
    });

    it('returns zeroes for a first-page 404', async () => {
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
      const response = await createTestApp().request('/stats');
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ totalFiles: 0, totalFolders: 0, totalSizeBytes: 0 });
    });

    it('uses KV cache when fresh (<60s)', async () => {
      const cachedData = {
        totalFiles: 10,
        totalFolders: 3,
        totalSizeBytes: 5000,
        cachedAt: Date.now(),
      };
      mockKV._set('storage-stats:test-bucket', cachedData);

      const app = createTestApp();

      const res = await app.request('/stats');
      expect(res.status).toBe(200);

      const body = await res.json() as {
        totalFiles: number;
        totalFolders: number;
        totalSizeBytes: number;
      };
      expect(body.totalFiles).toBe(10);
      expect(body.totalFolders).toBe(3);
      expect(body.totalSizeBytes).toBe(5000);

      expect(body).not.toHaveProperty('folderTotals');

      // Should NOT have called R2
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('refreshes stale cache (>60s)', async () => {
      const staleData = {
        totalFiles: 10,
        totalFolders: 3,
        totalSizeBytes: 5000,
        cachedAt: Date.now() - 61_000, // 61 seconds ago
      };
      mockKV._set('storage-stats:test-bucket', staleData);

      const app = createTestApp();

      const res = await app.request('/stats');
      expect(res.status).toBe(200);

      const body = await res.json() as {
        totalFiles: number;
        totalFolders: number;
        totalSizeBytes: number;
      };
      // Should return fresh data from R2, not stale cache
      expect(body.totalFiles).toBe(1);
      expect(body.totalFolders).toBe(1);
      expect(body.totalSizeBytes).toBe(100);

      expect(body).toHaveProperty('folderTotals', { 'folder/': { count: 1, sizeBytes: 100 } });

      // Should have called R2
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // Should have updated the cache
      expect(mockKV.put).toHaveBeenCalled();
    });

    it('returns 500 on R2 error', async () => {
      mockFetch.mockResolvedValue(new Response('Error', { status: 403 }));

      const app = createTestApp();

      const res = await app.request('/stats');
      expect(res.status).toBe(500);
    });

    it('derives folder count from object key paths', async () => {
      mockParseListObjectsXml.mockReturnValue({
        objects: [
          { key: 'folder1/a.txt', size: 10, lastModified: '2024-01-01T00:00:00Z' },
          { key: 'folder1/b.txt', size: 20, lastModified: '2024-01-01T00:00:00Z' },
          { key: 'folder2/c.txt', size: 30, lastModified: '2024-01-01T00:00:00Z' },
        ],
        prefixes: [],
        isTruncated: false,
      });

      const app = createTestApp();

      const res = await app.request('/stats');
      expect(res.status).toBe(200);

      const body = await res.json() as {
        totalFiles: number;
        totalFolders: number;
        totalSizeBytes: number;
      };
      expect(body.totalFiles).toBe(3);
      expect(body.totalFolders).toBe(2);
      expect(body.totalSizeBytes).toBe(60);
    });

    it('handles empty bucket', async () => {
      mockParseListObjectsXml.mockReturnValue({
        objects: [],
        prefixes: [],
        isTruncated: false,
      });

      const app = createTestApp();

      const res = await app.request('/stats');
      expect(res.status).toBe(200);

      const body = await res.json() as {
        totalFiles: number;
        totalFolders: number;
        totalSizeBytes: number;
      };
      expect(body.totalFiles).toBe(0);
      expect(body.totalFolders).toBe(0);
      expect(body.totalSizeBytes).toBe(0);
    });
  });
});
