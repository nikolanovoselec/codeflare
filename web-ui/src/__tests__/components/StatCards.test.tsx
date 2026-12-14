import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@solidjs/testing-library';
import { mdiDatabase } from '@mdi/js';
import StatCards from '../../components/StatCards';
import * as storageApi from '../../api/storage';
import { storageStore, _resetForTests } from '../../stores/storage';

describe('StatCards Component', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    _resetForTests();
  });

  it('REQ-STOR-264 AC4: usage shows the configured bucket label, totals and quota, not per-folder values', () => {
    storageStore.setWorkerName('my-worker');
    const stats = {
      bucketName: 'my-worker-Team-A', totalFiles: 42, totalFolders: 1, totalSizeBytes: 1280, maxStorageBytes: 1024 ** 3,
      folderTotals: { 'private/': { count: 3, sizeBytes: 109 } },
    };
    render(() => <StatCards stats={stats} />);
    const bucket = screen.getByText('team-a');
    expect(bucket).toBeVisible();
    expect(bucket.parentElement?.querySelector(`svg[aria-hidden="true"] path[d="${mdiDatabase}"]`)).toBeInTheDocument();
    expect(screen.getByTestId('stat-card-files')).toHaveTextContent('42');
    expect(screen.getByTestId('stat-card-folders')).toHaveTextContent('1');
    expect(screen.getByTestId('stat-card-size')).toHaveTextContent('1.25 KB / 1 GB');
    expect(screen.getByTestId('stat-card-storage')).not.toHaveTextContent(/private|109 B|R2 Storage/);
  });

  it('REQ-STOR-056 AC5: initial failure is not loading or empty and a successful empty read shows real zeroes', async () => {
    vi.spyOn(storageApi, 'getStats').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
      bucketName: 'external-bucket', totalFiles: 0, totalFolders: 0, totalSizeBytes: 0, maxStorageBytes: null,
    });
    render(() => <StatCards stats={storageStore.stats} />);
    expect(screen.getByTestId('stat-card-skeleton-0')).toBeVisible();
    await storageStore.fetchStats();
    expect(screen.queryByTestId('stat-card-skeleton-0')).not.toBeInTheDocument();
    expect(screen.getByText(/unavailable|could not load|unable to load|failed to load/i)).toBeVisible();
    expect(screen.queryByTestId('stat-card-files')).not.toBeInTheDocument();
    expect(screen.queryByText('0 B')).not.toBeInTheDocument();
    await storageStore.fetchStats();
    expect(screen.getByText('external-bucket')).toBeVisible();
    expect(screen.getByTestId('stat-card-files')).toHaveTextContent(/Files\s*0$/);
    expect(screen.getByTestId('stat-card-folders')).toHaveTextContent(/Folders\s*0$/);
    expect(screen.getByTestId('stat-card-size')).toHaveTextContent(/Storage\s*0 B$/);
  });

  describe('rendering with data', () => {
    it('should render a single storage card', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 10, totalFolders: 3, totalSizeBytes: 1024 }} />
      ));

      const card = screen.getByTestId('stat-card-storage');
      expect(card).toBeInTheDocument();
      expect(card).toHaveTextContent('R2 Storage');
    });

    it('should render files count', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 42, totalFolders: 0, totalSizeBytes: 0 }} />
      ));

      const filesMetric = screen.getByTestId('stat-card-files');
      expect(filesMetric).toHaveTextContent('42');
      expect(filesMetric).toHaveTextContent('Files');
    });

    it('should render folders count', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 0, totalFolders: 7, totalSizeBytes: 0 }} />
      ));

      const foldersMetric = screen.getByTestId('stat-card-folders');
      expect(foldersMetric).toHaveTextContent('7');
      expect(foldersMetric).toHaveTextContent('Folders');
    });

    it('should render storage size', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 0, totalFolders: 0, totalSizeBytes: 5242880 }} />
      ));

      const sizeMetric = screen.getByTestId('stat-card-size');
      expect(sizeMetric).toHaveTextContent('5 MB');
      expect(sizeMetric).toHaveTextContent('Storage');
    });
  });

  describe('byte formatting', () => {
    it('should format bytes', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 0, totalFolders: 0, totalSizeBytes: 512 }} />
      ));

      const sizeMetric = screen.getByTestId('stat-card-size');
      expect(sizeMetric).toHaveTextContent('512 B');
    });

    it('should format kilobytes', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 0, totalFolders: 0, totalSizeBytes: 2048 }} />
      ));

      const sizeMetric = screen.getByTestId('stat-card-size');
      expect(sizeMetric).toHaveTextContent('2 KB');
    });

    it('should format megabytes', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 0, totalFolders: 0, totalSizeBytes: 10485760 }} />
      ));

      const sizeMetric = screen.getByTestId('stat-card-size');
      expect(sizeMetric).toHaveTextContent('10 MB');
    });

    it('should format gigabytes', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 0, totalFolders: 0, totalSizeBytes: 2147483648 }} />
      ));

      const sizeMetric = screen.getByTestId('stat-card-size');
      expect(sizeMetric).toHaveTextContent('2 GB');
    });

    it('should handle 0 bytes', () => {
      render(() => (
        <StatCards stats={{ totalFiles: 0, totalFolders: 0, totalSizeBytes: 0 }} />
      ));

      const sizeMetric = screen.getByTestId('stat-card-size');
      expect(sizeMetric).toHaveTextContent('0 B');
    });
  });

  describe('loading state', () => {
    it('should show loading skeleton when stats is null', () => {
      render(() => <StatCards stats={null} />);

      const skeleton = screen.getByTestId('stat-card-skeleton-0');
      expect(skeleton).toBeInTheDocument();
    });

    it('should not show stat values when loading', () => {
      render(() => <StatCards stats={null} />);

      expect(screen.queryByTestId('stat-card-files')).not.toBeInTheDocument();
      expect(screen.queryByTestId('stat-card-folders')).not.toBeInTheDocument();
      expect(screen.queryByTestId('stat-card-size')).not.toBeInTheDocument();
    });
  });
});
