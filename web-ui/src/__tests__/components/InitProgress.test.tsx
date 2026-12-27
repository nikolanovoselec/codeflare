import { createSignal, flush } from 'solid-js';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';
import InitProgressComponent from '../../components/InitProgress';
import type { InitProgress } from '../../types';

describe('InitProgress Component', () => {
  afterEach(() => {
    cleanup();
  });

  it.each([undefined, false])('shows the signed-in user without identity in progress data (openReady: %s)', openReady => {
    const [userName, setUserName] = createSignal<string>();
    render(() => <InitProgressComponent sessionName="Pi" progress={null} openReady={openReady} userName={userName()} />);
    expect(screen.queryByText('User')).not.toBeInTheDocument();
    flush(() => setUserName('owner@example.com'));
    expect(screen.getByText('User')).toBeVisible();
    expect(screen.getByText('owner@example.com')).toBeVisible();
  });

  it('notifies Code readiness when Open becomes available, without requiring a click', () => {
    const [connecting, setConnecting] = createSignal<string | undefined>('Connecting Terminal');
    const [publication, markReady] = createSignal(false);
    render(() => <>
      <InitProgressComponent sessionName="Pi" progress={{ stage: 'ready', progress: 100, message: 'Ready' }}
        connectingTerminal={connecting()} onReady={() => markReady(true)} />
      {publication() ? 'Graph publication queued' : null}
    </>);
    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
    expect(screen.queryByText('Graph publication queued')).not.toBeInTheDocument();
    flush(() => setConnecting(undefined));
    expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
    expect(screen.getByText('Graph publication queued')).toBeVisible();
  });

  describe('Hero Icon', () => {
    it('should render hero icon with correct testid', () => {
      const progress: InitProgress = {
        stage: 'creating',
        progress: 10,
        message: 'Creating session...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      expect(screen.getByTestId('init-progress-hero-icon')).toBeInTheDocument();
    });

    it('should show rocket icon for starting stage', () => {
      const progress: InitProgress = {
        stage: 'starting',
        progress: 30,
        message: 'Starting container...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const heroIcon = screen.getByTestId('init-progress-hero-icon');
      expect(heroIcon).toBeInTheDocument();
      // The icon changes based on stage - we just verify it renders
    });

    it('should show check icon for ready stage', () => {
      const progress: InitProgress = {
        stage: 'ready',
        progress: 100,
        message: 'Ready!',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const heroIcon = screen.getByTestId('init-progress-hero-icon');
      expect(heroIcon).toHaveClass('animate-bounce');
    });

    it('should apply float animation during loading stages', () => {
      const progress: InitProgress = {
        stage: 'syncing',
        progress: 50,
        message: 'Syncing workspace...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const heroIcon = screen.getByTestId('init-progress-hero-icon');
      expect(heroIcon).toHaveClass('animate-float');
    });
  });

  describe('Progress Bar', () => {
    it('should render progress bar with correct testid', () => {
      const progress: InitProgress = {
        stage: 'creating',
        progress: 25,
        message: 'Creating...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      expect(screen.getByTestId('init-progress-bar')).toBeInTheDocument();
    });

    it('should set progress bar width based on progress value', () => {
      const progress: InitProgress = {
        stage: 'syncing',
        progress: 50,
        message: 'Syncing...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const progressFill = screen.getByTestId('init-progress-bar-fill');
      expect(progressFill).toHaveStyle({ width: '50%' });
    });

    it.each(['ready', 'error'] as const)('keeps ready Chat covered until workspace sync resolves: %s', stage => {
      const [progress, setProgress] = createSignal<InitProgress>({ stage: 'syncing', progress: 40, message: 'Syncing workspace' });
      render(() => <InitProgressComponent sessionName="Pi" progress={progress()} openReady={true} />);
      expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
      flush(() => setProgress({ stage, progress: 100, message: stage === 'ready' ? 'Ready' : 'Restore failed' }));
      const open = screen.queryByRole('button', { name: 'Open' });
      if (stage === 'ready') expect(open).toBeVisible();
      else expect(open).not.toBeInTheDocument();
    });

    it.each(['Vibe', 'Code'])('reserves the full bar and 100% for Open in %s', mode => {
      const [attached, setAttached] = createSignal(false);
      const [progress, setProgress] = createSignal<InitProgress>({ stage: 'ready', progress: 100, message: 'Container ready' });
      render(() => <InitProgressComponent sessionName="Pi" progress={progress()}
        openReady={mode === 'Vibe' ? attached() : undefined}
        connectingTerminal={mode === 'Code' && !attached() ? 'Connecting Terminal' : undefined} />);
      const fill = screen.getByTestId('init-progress-bar-fill');
      expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
      expect(screen.getByText('95%')).toBeVisible();
      expect(fill).toHaveStyle({ width: '95%' });
      flush(() => setAttached(true));
      expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
      expect(screen.getByText('100%')).toBeVisible();
      expect(fill).toHaveStyle({ width: '100%' });
      flush(() => setProgress({ stage: 'error', progress: 100, message: 'Connection lost' }));
      expect(screen.queryByText('100%')).not.toBeInTheDocument();
      expect(fill).not.toHaveStyle({ width: '100%' });
    });

    it('should show complete styling when progress is 100%', () => {
      const progress: InitProgress = {
        stage: 'ready',
        progress: 100,
        message: 'Ready!',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const progressBar = screen.getByTestId('init-progress-bar');
      expect(progressBar).toHaveClass('init-progress-bar--complete');
    });

    it('should show error styling on error stage', () => {
      const progress: InitProgress = {
        stage: 'error',
        progress: 30,
        message: 'Failed to start container',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const progressBar = screen.getByTestId('init-progress-bar');
      expect(progressBar).toHaveClass('init-progress-bar--error');
    });
  });

  describe('Steps', () => {
    it('keeps a single workspace sync row active through verification', () => {
      const [progress, setProgress] = createSignal<InitProgress>({ stage: 'syncing', progress: 40, message: 'Syncing workspace' });
      render(() => <InitProgressComponent sessionName="Pi" progress={progress()} />);
      const row = screen.getByText('Syncing workspace', { selector: '.init-progress-stage-label' }).closest('li');
      expect(row).toHaveClass('init-progress-stage--active');
      flush(() => setProgress({ stage: 'verifying', progress: 60, message: 'Verifying workspace' }));
      expect(screen.queryByText('Verifying workspace')).not.toBeInTheDocument();
      expect(row).toHaveClass('init-progress-stage--active');
      flush(() => setProgress({ stage: 'mounting', progress: 80, message: 'Preparing terminal...' }));
      expect(row).toHaveClass('init-progress-stage--completed');
      expect(screen.queryByText(/Preparing terminal/i)).not.toBeInTheDocument();
      expect(screen.getAllByText('Preparing environment')).toHaveLength(2);
    });

    it('should render step time elements', () => {
      const progress: InitProgress = {
        stage: 'syncing',
        progress: 40,
        message: 'Syncing...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      expect(screen.getByTestId('init-progress-step-0-time')).toBeInTheDocument();
      expect(screen.getByTestId('init-progress-step-1-time')).toBeInTheDocument();
      expect(screen.getByTestId('init-progress-step-2-time')).toBeInTheDocument();
    });

    it('should apply completed class to completed steps', () => {
      const progress: InitProgress = {
        stage: 'syncing',
        progress: 40,
        message: 'Syncing...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const step0 = screen.getByTestId('init-progress-step-0');
      const step1 = screen.getByTestId('init-progress-step-1');
      const step2 = screen.getByTestId('init-progress-step-2');

      expect(step0).toHaveClass('init-progress-stage--completed');
      expect(step1).toHaveClass('init-progress-stage--completed');
      expect(step2).toHaveClass('init-progress-stage--active');
    });

    it('should apply pending class to pending steps', () => {
      const progress: InitProgress = {
        stage: 'creating',
        progress: 10,
        message: 'Creating...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const step3 = screen.getByTestId('init-progress-step-3');
      const step4 = screen.getByText('Loading Terminal').closest('li');

      expect(step3).toHaveClass('init-progress-stage--pending');
      expect(step4).toBeVisible();
      expect(step4).toHaveAccessibleDescription('Pending');
    });
  });

  describe('Error State', () => {
    it('should apply shake animation class on error', () => {
      const progress: InitProgress = {
        stage: 'error',
        progress: 30,
        message: 'Connection failed',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const modal = screen.getByTestId('init-progress');
      expect(modal).toHaveClass('animate-shake');
    });

    it.each(['Loading Terminal', 'Loading Vibes'])('shows the startup error and describes %s as Error', (label) => {
      const progress: InitProgress = {
        stage: 'error',
        progress: 30,
        message: 'Failed to connect to server',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
          openReady={label === 'Loading Vibes' ? false : undefined}
        />
      ));

      // Error message appears in both subtitle and error box, use getAllByText
      const errorMessages = screen.getAllByText('Failed to connect to server');
      expect(errorMessages.length).toBeGreaterThanOrEqual(1);
      // Verify at least one is in the error message box
      const errorBox = errorMessages.find(el => el.classList.contains('init-progress-error-msg'));
      expect(errorBox).toBeInTheDocument();
      expect(screen.getByText(label).closest('li')).toHaveAccessibleDescription('Error');
    });
  });

  describe('Ready State', () => {
    it('counts elapsed Chat preparation without showing Ready or Open prematurely', () => {
      vi.useFakeTimers();
      try {
        const [openReady, setOpenReady] = createSignal(false);
        const [progress, setProgress] = createSignal<InitProgress>({ stage: 'syncing', progress: 60, message: 'Syncing workspace' });
        render(() => <InitProgressComponent sessionName="Pi" openReady={openReady()} progress={progress()} />);
        const row = () => screen.getByText('Loading Vibes', { selector: '.init-progress-stage-label' }).closest('li');
        const initialRow = row();
        expect(initialRow).toHaveClass('init-progress-stage--pending');
        flush(() => setProgress({ stage: 'ready', progress: 100, message: 'Container ready' }));
        expect(row()).toBe(initialRow);
        expect(screen.getAllByRole('listitem')[4]).toBe(initialRow);
        expect(row()).toHaveClass('init-progress-stage--active');
        expect(row()).toHaveAccessibleDescription('Loading');
        expect(screen.queryByText('Startup complete')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
        expect(screen.getAllByText('Loading Vibes')).toHaveLength(2);
        expect(screen.getByText('0.0s')).toBeVisible();
        flush(() => vi.advanceTimersByTime(3100));
        expect(screen.getByText('3.1s')).toBeVisible();
        vi.advanceTimersByTime(60);
        flush(() => setOpenReady(true));
        expect(row()).toBe(initialRow);
        expect(row()).toHaveClass('init-progress-stage--completed');
        const elapsed = () => row()?.querySelector('.init-progress-stage-time');
        expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
        expect(elapsed()).toHaveTextContent('3.2s');
        flush(() => vi.advanceTimersByTime(2000));
        expect(elapsed()).toBeVisible();
        expect(elapsed()).toHaveTextContent('3.2s');
      } finally { cleanup(); vi.useRealTimers(); }
    });

    it.each([[true, '—'], [false, '2.0s']] as const)('shows observed environment timing and omits the terminal detail in Vibe (skipped: %s)', (skipped, duration) => {
      render(() => <InitProgressComponent sessionName="Pi" openReady={false} progress={{
        stage: 'ready', progress: 100, message: 'Container ready',
        stageStartedAt: { syncing: 1000, ...(!skipped && { mounting: 3000 }), ready: 5000 },
        details: [{ key: 'Container', value: 'Running' }, { key: 'Terminal', value: 'Ready' }],
      }} />);
      const environment = screen.getByText('Preparing environment', { selector: '.init-progress-stage-label' }).closest('li');
      expect(environment).toHaveTextContent(duration);
      expect(screen.queryByText('Terminal', { exact: true })).not.toBeInTheDocument();
      expect(screen.getByText('Container', { exact: true })).toBeVisible();
    });

    it.each(['Loading Terminal', 'Loading Vibes'])('keeps all five rows through a fast %s transition', (label) => {
      const [progress, setProgress] = createSignal<InitProgress>({ stage: 'starting', progress: 10, message: 'Starting container' });
      render(() => <InitProgressComponent sessionName="Pi" openReady={label === 'Loading Vibes' ? true : undefined}
        progress={progress()} />);
      expect(screen.getAllByRole('listitem')).toHaveLength(5);
      const row = screen.getByText(label).closest('li');
      expect(screen.getAllByRole('listitem')[4]).toBe(row);
      expect(row).toHaveClass('init-progress-stage--pending');
      expect(row).toHaveAccessibleDescription('Pending');
      expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
      flush(() => setProgress({ stage: 'ready', progress: 100, message: 'Container ready' }));
      expect(screen.getAllByRole('listitem')).toHaveLength(5);
      expect(screen.getAllByRole('listitem')[4]).toBe(row);
      expect(screen.getByText(label).closest('li')).toBe(row);
      expect(row).toHaveClass('init-progress-stage--completed');
      expect(row).toHaveAccessibleDescription('Completed');
      expect(screen.getByTestId('init-progress-step-4-time')).toBeEmptyDOMElement();
      expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
    });

    it('times Loading Terminal until the terminal attaches and freezes the elapsed time', () => {
      vi.useFakeTimers();
      try {
        const [connection, setConnection] = createSignal<string | undefined>('Connecting Terminal');
        const [progress, setProgress] = createSignal<InitProgress>({ stage: 'syncing', progress: 60, message: 'Syncing workspace' });
        render(() => <InitProgressComponent sessionName="Pi" connectingTerminal={connection()} progress={progress()} />);
        const row = () => screen.getByText('Loading Terminal', { selector: '.init-progress-stage-label' }).closest('li');
        const initialRow = row();
        expect(initialRow).toHaveClass('init-progress-stage--pending');
        flush(() => setProgress({ stage: 'ready', progress: 100, message: 'Container ready' }));
        expect(row()).toBe(initialRow);
        expect(screen.getAllByRole('listitem')[4]).toBe(initialRow);
        expect(row()).toHaveClass('init-progress-stage--active');
        expect(row()).toHaveAccessibleDescription('Loading');
        expect(screen.getByText('Connecting Terminal')).toBeVisible();
        expect(screen.getByText('Loading Terminal', { selector: '.init-progress-stage-label' })).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
        flush(() => vi.advanceTimersByTime(1500));
        expect(screen.getByText('1.5s')).toBeVisible();
        flush(() => setConnection(undefined));
        expect(row()).toBe(initialRow);
        expect(row()).toHaveClass('init-progress-stage--completed');
        expect(screen.getByText('Loading Terminal', { selector: '.init-progress-stage-label' })).toBeVisible();
        expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
        flush(() => vi.advanceTimersByTime(2000));
        expect(screen.getByText('1.5s')).toBeVisible();
      } finally { cleanup(); vi.useRealTimers(); }
    });

    it('shows no elapsed placeholder if the workspace was already ready', () => {
      render(() => <InitProgressComponent sessionName="Pi"
        progress={{ stage: 'ready', progress: 100, message: 'Container ready' }} />);
      expect(screen.getByText('Loading Terminal')).toBeVisible();
      expect(screen.queryByText('Startup complete')).not.toBeInTheDocument();
      expect(screen.queryByText('Ready to open')).not.toBeInTheDocument();
      expect(screen.getByTestId('init-progress-step-4-time')).toBeEmptyDOMElement();
      expect(screen.queryByText('...', { exact: true })).not.toBeInTheDocument();
    });

    it('should show open button when ready', () => {
      const progress: InitProgress = {
        stage: 'ready',
        progress: 100,
        message: 'Ready!',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
          onOpen={() => {}}
        />
      ));

      expect(screen.getByText('Open')).toBeInTheDocument();
    });

    it('should call onOpen when open button is clicked', () => {
      const handleOpen = vi.fn();
      const progress: InitProgress = {
        stage: 'ready',
        progress: 100,
        message: 'Ready!',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
          onOpen={handleOpen}
        />
      ));

      const openButton = screen.getByText('Open');
      fireEvent.click(openButton);

      expect(handleOpen).toHaveBeenCalledTimes(1);
    });

    it('should apply bounce animation to hero icon when ready', () => {
      const progress: InitProgress = {
        stage: 'ready',
        progress: 100,
        message: 'Ready!',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test Session"
          progress={progress}
        />
      ));

      const heroIcon = screen.getByTestId('init-progress-hero-icon');
      expect(heroIcon).toHaveClass('animate-bounce');
    });
  });

  it('limits only the startup User email to 26 characters including the ellipsis', () => {
    const prefix = 'abcdefghijklmnopqrstuvw';
    const longEmail = `${prefix}def@example.com`;
    const exactEmail = `${'a'.repeat(14)}@example.com`;
    const [email, setEmail] = createSignal(longEmail);
    render(() => <InitProgressComponent sessionName="Pi" userName={email()} progress={{
      stage: 'starting', progress: 10, message: 'Starting container',
      details: [{ key: 'User', value: 'stale@example.com' }, { key: 'Diagnostic', value: longEmail }],
    }} />);
    expect(screen.queryByText('stale@example.com')).not.toBeInTheDocument();
    expect(screen.getByText(`${prefix}...`)).toBeVisible();
    expect(screen.getByText(longEmail)).toBeVisible();
    flush(() => setEmail(exactEmail));
    expect(screen.getByText(exactEmail)).toBeVisible();
  });

  describe('Session Name', () => {
    it('shows the session, reported progress and separate startup and detail headings', () => {
      const progress: InitProgress = {
        stage: 'creating',
        progress: 10,
        message: 'Creating...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="My Project"
          progress={progress}
        />
      ));

      expect(screen.getByRole('heading', { name: 'Starting session My Project' })).toBeVisible();
      expect(screen.getByText('10%')).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Startup progress' })).toBeVisible();
      expect(screen.getByRole('heading', { name: 'Details' })).toBeVisible();
    });
  });

  describe('Status Message', () => {
    it('should display current status message', () => {
      const progress: InitProgress = {
        stage: 'syncing',
        progress: 50,
        message: 'Synchronizing files...',
      };

      render(() => (
        <InitProgressComponent
          sessionName="Test"
          progress={progress}
        />
      ));

      expect(screen.getByText('Synchronizing files...')).toBeInTheDocument();
    });

    it('should show default message when progress is null', () => {
      render(() => (
        <InitProgressComponent
          sessionName="Test"
          progress={null}
        />
      ));

      expect(screen.getByText('Initializing...')).toBeInTheDocument();
    });
  });
});
