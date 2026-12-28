import { Component, For, Show, createEffect, createMemo, createUniqueId } from 'solid-js';
import {
  mdiCheckCircleOutline,
  mdiLoading,
  mdiCircleOutline,
  mdiOpenInNew,
  mdiAlertCircle,
  mdiRocketLaunchOutline,
  mdiCloudSyncOutline,
  mdiCheckCircle,
  mdiPackageVariant,
  mdiHarddisk,
  mdiShieldCheckOutline,
} from '@mdi/js';
import Icon from './Icon';
import { useStageTimings } from '../hooks/useStageTimings';
import { stageOrder } from '../lib/stages';
import type { InitProgress, InitStage } from '../types';
import '../styles/init-progress.css';

interface InitProgressProps {
  sessionName: string;
  userName?: string;
  sessionId?: string;
  progress: InitProgress | null;
  onOpen?: (event: MouseEvent) => void;
  onReady?: () => void;
  openReady?: boolean;
  connectingTerminal?: string;
}

const USER_EMAIL_DISPLAY_LIMIT = 26;

function displayUserEmail(email: string): string {
  const characters = Array.from(email);
  return characters.length > USER_EMAIL_DISPLAY_LIMIT
    ? `${characters.slice(0, USER_EMAIL_DISPLAY_LIMIT - 3).join('')}...`
    : email;
}

// Verification shares the workspace sync row.
const stages: { key: InitStage; label: string }[] = [
  { key: 'creating', label: 'Creating session' },
  { key: 'starting', label: 'Starting container' },
  { key: 'syncing', label: 'Syncing workspace' },
  { key: 'mounting', label: 'Preparing environment' },
  { key: 'ready', label: 'Loading Terminal' },
];

// Stage-to-icon mapping for the startup header
const stageIcons: Record<string, string> = {
  creating: mdiPackageVariant,
  starting: mdiRocketLaunchOutline,
  syncing: mdiCloudSyncOutline,
  mounting: mdiHarddisk,
  verifying: mdiShieldCheckOutline,
  ready: mdiCheckCircle,
  error: mdiAlertCircle,
};

const surfaceStatuses = { pending: 'Pending', active: 'Loading', completed: 'Completed', error: 'Error' };

const InitProgressComponent: Component<InitProgressProps> = (props) => {
  const surfaceStatusId = createUniqueId();
  const isVibeStartup = () => props.openReady !== undefined;
  const preparingChat = () => props.progress?.stage === 'ready' && props.openReady === false;
  const connectingTerminal = () => props.progress?.stage === 'ready' && !!props.connectingTerminal;
  const displayStage = () => props.progress?.stage === 'verifying' ? 'syncing' : props.progress?.stage;
  const isComplete = createMemo(() => props.progress?.stage === 'ready' && props.openReady !== false && !connectingTerminal());
  const readyCallback = createMemo(() => isComplete() ? props.onReady : undefined);
  createEffect(readyCallback, notify => { notify?.(); });
  const { getElapsedTime, formatTotalTime } = useStageTimings(
    displayStage,
    () => props.progress,
    () => preparingChat() || connectingTerminal(),
  );

  const currentStageIndex = () => {
    if (!props.progress) return -1;
    return stageOrder[displayStage()!] ?? -1;
  };

  const getStageStatus = (stageKey: InitStage): 'completed' | 'active' | 'pending' | 'error' => {
    if (!props.progress) return 'pending';
    if (props.progress.stage === 'error') return 'error';

    const idx = currentStageIndex();
    const stageIdx = stageOrder[stageKey];

    if (idx > stageIdx || (stageKey === 'ready' && isComplete())) return 'completed';
    if (idx === stageIdx) return 'active';
    return 'pending';
  };

  // Get details for the current stage, enriched with session info
  const stageDetails = () => {
    const baseDetails = props.progress?.details || [];
    const userName = props.userName;
    const enrichedDetails = baseDetails.filter(detail => detail.key !== 'User' && (!isVibeStartup() || detail.key !== 'Terminal'));
    if (userName) enrichedDetails.push({ key: 'User', value: userName });

    // Add session ID if available
    if (props.sessionId) {
      enrichedDetails.unshift({
        key: 'Session ID',
        value: props.sessionId.slice(0, 8) + '...',
      });
    }

    return enrichedDetails;
  };

  const isError = () => props.progress?.stage === 'error';
  // Host admission follows environment preparation (90%). The browser still
  // has to attach; only the same gate as Open can finish the last step.
  const progressPercent = () => isComplete() ? 100 : Math.min(props.progress?.progress ?? 0, 95);
  const finalLabel = () => isVibeStartup() ? 'Loading Vibes' : 'Loading Terminal';
  const statusMessage = () => {
    if (preparingChat()) return 'Loading Vibes';
    if (connectingTerminal()) return props.connectingTerminal;
    if (isComplete()) return undefined;
    if (props.progress?.stage === 'verifying') return 'Syncing workspace';
    if (displayStage() === 'mounting') return 'Preparing environment';
    return props.progress?.message ?? 'Initializing...';
  };

  // Hero icon based on current stage
  const heroIcon = () => {
    const stage = props.progress?.stage;
    if (preparingChat() || connectingTerminal() || !stage || stage === 'stopped') return mdiLoading;
    return stageIcons[stage] || mdiLoading;
  };

  // Hero icon animation class
  const heroIconClass = () => {
    if (isComplete()) return 'init-progress-hero-icon animate-bounce animate-scaleIn';
    if (isError()) return 'init-progress-hero-icon';
    return 'init-progress-hero-icon animate-float';
  };

  // Modal class for error shake
  const modalClass = () => {
    if (isError()) return 'init-progress animate-shake';
    return 'init-progress';
  };

  // Progress bar color changes to green when complete, red on error
  const progressBarClass = createMemo(() => {
    if (isError()) return 'init-progress-bar-fill init-progress-bar-fill--error';
    if (isComplete()) return 'init-progress-bar-fill init-progress-bar-fill--complete';
    return 'init-progress-bar-fill';
  });

  return (
    <div class={modalClass()} data-testid="init-progress">
      {/* Hero Icon */}
      <div class="init-progress-hero">
        <div class={heroIconClass()} data-testid="init-progress-hero-icon">
          <Icon
            path={heroIcon()}
            size={34}
            class={isComplete() || isError() ? '' : preparingChat() ? 'animate-spin' : 'animate-pulse'}
          />
        </div>
        <h2>Starting session <span>{props.sessionName}</span></h2>
      </div>

      <div class="init-progress-header">
        <Show when={statusMessage()}>{message => <p class="init-progress-subtitle">{message()}</p>}</Show>
        <span class="init-progress-bar-text">{progressPercent()}%</span>
      </div>

      <div
        class={`init-progress-bar ${isComplete() ? 'init-progress-bar--complete' : ''} ${isError() ? 'init-progress-bar--error' : ''}`}
        data-testid="init-progress-bar"
      >
        <div
          class={progressBarClass()}
          style={{ width: `${progressPercent()}%` }}
          data-testid="init-progress-bar-fill"
        />
      </div>

      <h3>Startup progress</h3>
      <ul class="init-progress-stages">
        <For each={stages}>
          {(stage, index) => {
            const status = () => getStageStatus(stage.key);
            const elapsedTime = () => getElapsedTime(stage.key, getStageStatus);
            const environmentUntimed = () => isVibeStartup() && stage.key === 'mounting'
              && status() === 'completed' && !elapsedTime();
            return (
              <li
                class={`init-progress-stage init-progress-stage--${status()}`}
                data-stage={stage.key}
                data-testid={`init-progress-step-${index()}`}
                aria-describedby={stage.key === 'ready' ? surfaceStatusId : undefined}
              >
                <Show when={stage.key === 'ready'}>
                  <span id={surfaceStatusId} hidden>{surfaceStatuses[status()]}</span>
                </Show>
                <div class="init-progress-stage-row">
                  <span class="init-progress-stage-icon">
                    <Show when={status() === 'completed'}>
                      <Icon path={mdiCheckCircleOutline} size={18} />
                    </Show>
                    <Show when={status() === 'active'}>
                      <Icon path={mdiLoading} size={18} class="animate-spin" />
                    </Show>
                    <Show when={status() === 'pending'}>
                      <Icon path={mdiCircleOutline} size={18} />
                    </Show>
                    <Show when={status() === 'error'}>
                      <Icon path={mdiAlertCircle} size={18} />
                    </Show>
                  </span>
                  <span class="init-progress-stage-label">{stage.key === 'ready' ? finalLabel() : stage.label}</span>
                  <span
                    class="init-progress-stage-time"
                    title={environmentUntimed() ? 'Duration not measured' : undefined}
                    data-testid={`init-progress-step-${index()}-time`}
                  >
                    {elapsedTime() || (environmentUntimed() ? '—' : status() === 'active' && !isComplete() ? '...' : '')}
                  </span>
                </div>
              </li>
            );
          }}
        </For>
      </ul>

      {/* Details section - always visible */}
      <div class="init-progress-details-section">
        <h3>Details</h3>
        <div class="init-progress-details-grid">
          <For each={stageDetails()}>
            {(detail) => (
              <div class="init-progress-detail">
                <span class="init-progress-detail-key">{detail.key}</span>
                <span class="init-progress-detail-value" data-state={detail.status}>
                  {detail.key === 'User' ? displayUserEmail(detail.value) : detail.value}
                </span>
              </div>
            )}
          </For>
        </div>
      </div>

      {/* Open button and total time - shown when complete */}
      <Show when={isComplete()}>
        <div class="init-progress-actions">
          <button type="button" class="init-progress-open-btn" data-testid="init-progress-open-btn" onClick={props.onOpen}>
            <Icon path={mdiOpenInNew} size={18} />
            <span>Open</span>
          </button>
          <Show when={formatTotalTime()}>
            <div class="init-progress-total-time">
              Started in {formatTotalTime()}s
            </div>
          </Show>
        </div>
      </Show>

      {/* Error state */}
      <Show when={isError()}>
        <div class="init-progress-error-msg">
          {props.progress?.message || 'An error occurred during startup'}
        </div>
      </Show>
    </div>
  );
};

export default InitProgressComponent;
