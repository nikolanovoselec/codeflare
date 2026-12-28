import { Component, Show, onSettled } from 'solid-js';
import {
  mdiCheckCircleOutline,
  mdiAlertCircleOutline,
  mdiLoading,
} from '@mdi/js';
import Icon from '../Icon';
import { setupStore } from '../../stores/setup';
import Button from '../ui/Button';
import SetupJourneyNav from './SetupJourneyNav';
import '../../styles/welcome-step.css';

const WelcomeStep: Component<{ initializationComplete?: boolean }> = (props) => {
  const deploymentMode = () => setupStore.enterpriseMode
    ? { id: 'enterprise', label: 'Enterprise' }
    : setupStore.saasMode
      ? { id: 'saas', label: 'SaaS' }
      : setupStore.onboardingMode
        ? { id: 'onboarding', label: 'Onboarding' }
        : { id: 'default', label: 'Default' };

  onSettled(() => {
    setupStore.detectToken();
  });

  return (
    <div class="setup-journey-layout">
      <SetupJourneyNav active="readiness" enterprise={setupStore.enterpriseMode} />
      <div class="welcome-step setup-journey-main">
        <div class="setup-page-heading">
          <div>
            <h2 class="welcome-title">Deployment readiness</h2>
            <p class="welcome-description">{props.initializationComplete
              ? 'Review the existing deployment. For routine changes, use Environment in Administration.'
              : 'Check the deployment mode and API token before creating resources.'}</p>
          </div>
        </div>

        <div class="token-detect-section">
        <div class="readiness-facts">
          <div><span>Deployment mode</span><strong data-deployment-mode={deploymentMode().id}>{deploymentMode().label}</strong></div>
          <div><span>Routine changes</span><strong>Environment</strong></div>
        </div>

        {/* Detecting state */}
        <Show when={setupStore.tokenDetecting}>
          <div class="token-status token-status--detecting">
            <span class="token-status-icon token-status-icon--spin">
              <Icon path={mdiLoading} size={24} />
            </span>
            <div class="token-status-text">
              <strong>Detecting API token...</strong>
              <span>Checking for a pre-configured Cloudflare API token</span>
            </div>
          </div>
        </Show>

        {/* Detected + valid */}
        <Show when={!setupStore.tokenDetecting && setupStore.tokenDetected && setupStore.accountInfo}>{(info) =>
          <>
            <div class="token-status token-status--success">
              <span class="token-status-icon">
                <Icon path={mdiCheckCircleOutline} size={24} />
              </span>
              <div class="token-status-text">
                <strong>API Token Detected</strong>
                <span>
                  Account: {info().name} ({info().id})
                </span>
              </div>
            </div>

            <div class="setup-actions setup-actions--end">
              <Button onClick={() => setupStore.nextStep()}>
                {props.initializationComplete ? 'Review initialization' : 'Start setup'}
              </Button>
            </div>
          </>
        }</Show>

        {/* Detected but invalid / error */}
        <Show when={!setupStore.tokenDetecting && setupStore.tokenDetectError}>
          <div class="token-status token-status--error">
            <span class="token-status-icon">
              <Icon path={mdiAlertCircleOutline} size={24} />
            </span>
            <div class="token-status-text">
              <strong>Token Error</strong>
              <span>{setupStore.tokenDetectError}</span>
            </div>
          </div>

          <div class="token-error-help">
            <p>
              The API token could not be verified. This usually means you need to
              re-deploy with a valid <code>CLOUDFLARE_API_TOKEN</code> secret set
              via GitHub Actions.
            </p>
          </div>

        </Show>

        {/* Not detected at all */}
        <Show when={!setupStore.tokenDetecting && !setupStore.tokenDetected && !setupStore.tokenDetectError}>
          <div class="token-status token-status--error">
            <span class="token-status-icon">
              <Icon path={mdiAlertCircleOutline} size={24} />
            </span>
            <div class="token-status-text">
              <strong>No Token Found</strong>
              <span>
                Deploy via GitHub Actions first with a <code>CLOUDFLARE_API_TOKEN</code> secret
                to set up the API token automatically.
              </span>
            </div>
          </div>

        </Show>
        </div>
      </div>
    </div>
  );
};

export default WelcomeStep;
