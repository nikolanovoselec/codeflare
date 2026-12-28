import { Component, For, Show, createMemo, createSignal, onSettled } from 'solid-js';
import { setupStore, DEFAULT_ROUTE_CONTEXT_WINDOW, type ReasoningLevel, type ReasoningProfileId } from '../../stores/setup';
import Button from '../ui/Button';
import Input from '../ui/Input';
import ChipListField from '../ui/ChipListField';
import Checkbox from '../ui/Checkbox';
import Select from '../ui/Select';
import PerGroupRoutingCard from './PerGroupRoutingCard';
import { AGENT_OPTIONS } from '../../lib/agent-catalog';
import GitHubProviderChooser from './GitHubProviderChooser';
import CloudflareProviderChooser from './CloudflareProviderChooser';
import SetupSection from './SetupSection';
import ManagedEnvironmentSection from './ManagedEnvironmentSection';
import SetupJourneyNav, { type SetupJourneyPage } from './SetupJourneyNav';
import '../../styles/configure-step.css';

const REASONING_PROFILE_OPTIONS = [
  { value: '', label: 'Select reasoning profile' },
  { value: 'workers-ai-gpt-oss', label: 'Workers AI · GPT-OSS' },
  { value: 'workers-ai-glm-5.3', label: 'Workers AI · GLM 5.3' },
  { value: 'workers-ai-kimi-k2.6', label: 'Workers AI · Kimi K2.6' },
];

const REASONING_OPTIONS = [
  { value: 'off', label: 'reasoning: off' },
  { value: 'minimal', label: 'reasoning: minimal' },
  { value: 'low', label: 'reasoning: low' },
  { value: 'medium', label: 'reasoning: medium' },
  { value: 'high', label: 'reasoning: high' },
  { value: 'xhigh', label: 'reasoning: xhigh' },
  { value: 'max', label: 'reasoning: max' },
];

const PAGE_COPY: Record<Exclude<SetupJourneyPage, 'readiness' | 'apply'>, { title: string; description: string }> = {
  access: { title: 'Access and identity', description: 'Define the domain, administrators, and admission rules.' },
  ai: { title: 'AI Gateway and routing', description: 'Set the required gateway, routes, and fallback policy.' },
  platform: { title: 'Platform controls', description: 'Choose agents, optional Browser Run, security, and governance.' },
  managed: { title: 'Managed environment', description: 'Configure signed resources and persistence policy.' },
  integrations: { title: 'Integrations', description: 'Configure GitHub and the deployment connection.' },
  review: { title: 'Review initial setup', description: 'Confirm the full provisioning sequence before resources change.' },
};

const ConfigureStep: Component = () => {
  const [page, setPage] = createSignal<Exclude<SetupJourneyPage, 'readiness' | 'apply'>>('access');
  const [aigUrlFormat, setAigUrlFormat] = createSignal<'legacy' | 'account-api'>(!setupStore.aigGatewayUrl || setupStore.aigGatewayUrl.includes('/client/v4/accounts/') ? 'account-api' : 'legacy');
  const pages = createMemo<Array<Exclude<SetupJourneyPage, 'readiness' | 'apply'>>>(() => setupStore.enterpriseMode
    ? ['access', 'ai', 'platform', 'managed', 'integrations', 'review']
    : ['access', 'managed', 'integrations', 'review']);
  const pageIndex = createMemo(() => pages().indexOf(page()));

  // Pre-fill from existing config when re-configuring
  onSettled(() => { void initialize(); });

  async function initialize() {
    try {
      await setupStore.loadExistingConfig();
      setAigUrlFormat(!setupStore.aigGatewayUrl || setupStore.aigGatewayUrl.includes('/client/v4/accounts/') ? 'account-api' : 'legacy');
    } catch {
      // Best-effort pre-fill
    }
  }

  // onAdd callbacks return true when the value is accepted (ChipListField then clears
  // its input), preserving the original "don't clear on invalid" behavior.
  const addAdminEmail = (raw: string): boolean => {
    const email = raw.trim().toLowerCase();
    if (email && /.+@.+\..+/.test(email) && !setupStore.adminUsers.includes(email)) {
      setupStore.addAdminUser(email);
      return true;
    }
    return false;
  };

  const addRegularEmail = (raw: string): boolean => {
    const email = raw.trim().toLowerCase();
    if (email && /.+@.+\..+/.test(email) && !setupStore.allowedUsers.includes(email)) {
      setupStore.addAllowedUser(email);
      return true;
    }
    return false;
  };

  const addGroup = (raw: string): boolean => {
    const name = raw.trim();
    if (name && !setupStore.enterpriseAccessGroups.includes(name)) {
      setupStore.addAccessGroup(name);
      return true;
    }
    return false;
  };

  const addAdminGroup = (raw: string): boolean => {
    const name = raw.trim();
    if (name && !setupStore.adminAccessGroups.includes(name)) {
      setupStore.addAdminAccessGroup(name);
      return true;
    }
    return false;
  };

  const addRoute = (raw: string): boolean => {
    const name = raw.trim();
    if (name && !setupStore.dynamicRoutes.includes(name)) {
      setupStore.addDynamicRoute(name);
      return true;
    }
    return false;
  };

  const managedEnvironmentValid = () => {
    if (!setupStore.managedEnvironmentEnabled) return true;
    const replacementKey = setupStore.managedEnvironmentPublicKey.trim();
    const validKey = replacementKey
      ? /^[0-9a-f]{64}$/.test(replacementKey)
      : Boolean(setupStore.managedEnvironmentPublicKeyFingerprint);
    return Boolean(setupStore.managedEnvironmentRepository.trim()) &&
      (setupStore.managedEnvironmentPersonalAccessTokenSet || Boolean(setupStore.managedEnvironmentPersonalAccessToken.trim())) &&
      validKey &&
      (!setupStore.managedEnvironmentImmutableResources || setupStore.strictGatewayEgress);
  };

  const canContinue = createMemo(() => {
    if (page() === 'access') return Boolean(setupStore.customDomain) && setupStore.adminUsers.length > 0;
    if (page() === 'ai') {
      return setupStore.dynamicRoutes.length > 0
        && setupStore.dynamicRoutes.every((route) => setupStore.routeReasoningProfiles[route])
        && Boolean(setupStore.aigGatewayUrl.trim())
        && (aigUrlFormat() !== 'account-api' || Boolean(setupStore.aigGatewayId.trim()))
        && (setupStore.aigTokenSet || Boolean(setupStore.aigToken.trim()));
    }
    if (page() === 'platform') return setupStore.activeAgents.length > 0;
    if (page() === 'managed') return managedEnvironmentValid();
    return true;
  });

  const goBack = () => {
    if (pageIndex() === 0) setupStore.prevStep();
    else setPage(pages()[pageIndex() - 1]!);
  };

  const goForward = () => {
    if (page() === 'review') setupStore.nextStep();
    else setPage(pages()[pageIndex() + 1]!);
  };

  return (
    <div class="setup-journey-layout">
      <SetupJourneyNav active={page()} enterprise={setupStore.enterpriseMode} />
      <div class="configure-step setup-journey-main" data-page={page()}>
        <div class="setup-page-heading">
          <div>
            <span class="setup-page-eyebrow">Environment setup</span>
            <h2 class="configure-title">{PAGE_COPY[page()].title}</h2>
            <p>{PAGE_COPY[page()].description}</p>
          </div>
          <span class="setup-page-status">{pageIndex() + 1} of {pages().length}</span>
        </div>

      {/* Access & Identity — who can reach this instance and how they sign in. */}
      <SetupSection
        page="access"
        title="Access & Identity"
        description="Who can reach this instance and how they sign in."
      >
        {/* Custom Domain (Required) */}
        <div class="setup-field">
          <label class="setup-field-label">Custom Domain</label>
          <p class="setup-field-description">
            Your Cloudflare Access-protected domain (e.g., claude.example.com)
          </p>
          <Input
            value={setupStore.customDomain}
            onInput={(value) => setupStore.setCustomDomain(value)}
            placeholder="claude.example.com"
          />
        </div>

        {/* Admin Users (Required) */}
        <ChipListField
          label="Admin Users"
          description="Full access including user management"
          items={setupStore.adminUsers}
          placeholder="admin@example.com"
          accent
          onAdd={addAdminEmail}
          onRemove={(email) => setupStore.removeAdminUser(email)}
        />

        {/* Regular Users (Optional) — hidden in SaaS mode and enterprise mode.
            REQ-ENTERPRISE-008 AC7: enterprise users are provisioned via Cloudflare
            Access (JIT on first sign-in), not entered by hand, so setup configures
            only admins + the optional Access group. No-op when enterpriseMode unset. */}
        <Show when={!setupStore.saasMode && !setupStore.enterpriseMode}>
          <ChipListField
            label="Regular Users"
            description="Can use Codeflare but cannot manage users"
            items={setupStore.allowedUsers}
            placeholder="user@example.com"
            onAdd={addRegularEmail}
            onRemove={(email) => setupStore.removeAllowedUser(email)}
          />
        </Show>

        {/* Enterprise Access Groups (Optional) — chip list, enterprise only */}
        <Show when={setupStore.enterpriseMode}>
          <ChipListField
            label="Cloudflare Access Groups (optional)"
            description="Restrict Codeflare to members of one or more Cloudflare Access groups. A user in any of them may sign in; leave blank to admit anyone your Access policy lets through. New users are provisioned automatically on first sign-in. The matched groups are forwarded to your AI Gateway for per-group routing and limits."
            items={setupStore.enterpriseAccessGroups}
            placeholder="e.g. codeflare_developers"
            accent
            onAdd={addGroup}
            onRemove={(name) => setupStore.removeAccessGroup(name)}
          />

          {/* REQ-ENTERPRISE-014: admin Access groups — members get admin (= Setup)
              access, parallel to the email-based "Admin Users" list above. These
              groups are NOT used for per-group routing (only the user-access groups
              below appear there); they only widen who can administer the instance. */}
          <ChipListField
            label="Cloudflare Admin Access Groups (optional)"
            description="Grant admin access (including Setup and user management) to members of one or more Cloudflare Access groups, in addition to the Admin Users listed above. Leave blank to keep admin access limited to those named admins. Not used for per-group model routing."
            items={setupStore.adminAccessGroups}
            placeholder="e.g. codeflare_admins"
            accent
            onAdd={addAdminGroup}
            onRemove={(name) => setupStore.removeAdminAccessGroup(name)}
          />
        </Show>
      </SetupSection>

      {/* AI Gateway & Model Routing (enterprise-only). The customer's AI Gateway
          endpoint + token (REQ-ENTERPRISE-017) and the dynamic-route catalog that the
          worker-side LlmInterceptor uses to route each agent request. */}
      <Show when={setupStore.enterpriseMode}>
        <SetupSection
          page="ai"
          title="AI Gateway & Model Routing"
          description="Where agent LLM traffic is sent and how it is routed."
        >
          {/* REQ-ENTERPRISE-017: AI Gateway URL (non-secret) — KV-configured, with the
              deploy-time AIG_GATEWAY_URL secret as an optional fallback. */}
          <div class="setup-field">
            <label class="setup-field-label">Gateway URL format</label>
            <select aria-label="Gateway URL format" value={aigUrlFormat()} onChange={(event) => { setAigUrlFormat(event.currentTarget.value as 'legacy' | 'account-api'); setupStore.setAigGatewayUrl(''); setupStore.setAigGatewayId(''); }}>
              <option value="account-api">Account API (v4)</option><option value="legacy">Legacy gateway URL (v1)</option>
            </select>
          </div>
          <div class="setup-field">
            <label class="setup-field-label">AI Gateway URL</label>
            <p class="setup-field-description">
              Paste either the account API URL or the deprecated full gateway URL. Account API suffixes after the account ID are removed automatically.
            </p>
            <Input
              value={setupStore.aigGatewayUrl}
              onInput={(value) => setupStore.setAigGatewayUrl(value)}
              placeholder={aigUrlFormat() === 'account-api' ? 'https://api.cloudflare.com/client/v4/accounts/<account>/' : 'https://gateway.ai.cloudflare.com/v1/<account>/<gateway>'}
            />
          </div>
          <Show when={aigUrlFormat() === 'account-api'}><div class="setup-field">
            <label class="setup-field-label">AI Gateway name</label>
            <p class="setup-field-description">Required for account API URLs. Used for Dynamic Route discovery and the cf-aig-gateway-id request header.</p>
            <Input value={setupStore.aigGatewayId} onInput={(value) => setupStore.setAigGatewayId(value)} placeholder="codeflare-enterprise" />
          </div></Show>

          {/* REQ-ENTERPRISE-017: AI Gateway token (secret) — stored encrypted, masked on
              prefill, no-clobber on blank. */}
          <div class="setup-field">
            <label class="setup-field-label">AI Gateway Token</label>
            <p class="setup-field-description">
              A Cloudflare API token with Workers AI, AI Gateway Run, and AI Gateway Read scopes; stored encrypted.
              <Show when={setupStore.aigTokenSet}> A token is already saved. Leave blank to keep it, or enter a new one to replace it.</Show>
            </p>
            <Input
              type="password"
              value={setupStore.aigToken}
              onInput={(value) => setupStore.setAigToken(value)}
              placeholder={setupStore.aigTokenSet ? 'Saved. Enter a new token to replace it.' : 'AI Gateway API token...'}
            />
          </div>

          {/* Feature C: Dynamic-route catalog (chip list) */}
          <ChipListField
            label="Dynamic Routes"
            description={'Names of the gateway dynamic routes your agents may select (the slash-free handle, e.g. "development"). At least one is required; the first you add becomes the default an agent uses when it does not name a route.'}
            items={setupStore.dynamicRoutes}
            placeholder="e.g. development"
            accent
            onAdd={addRoute}
            onRemove={(name) => setupStore.removeDynamicRoute(name)}
          />

          {/* REQ-ENTERPRISE-012 / REQ-ENTERPRISE-031: administrators declare the
              context window and audited reasoning protocol for each route. */}
          <Show when={setupStore.dynamicRoutes.length > 0}>
            <div class="setup-field">
              <label class="setup-field-label">Route model configuration</label>
              <p class="setup-field-description">
                Match each route to its model family and context window. Every branch or fallback in a route must use the selected family; split incompatible models into separate routes.
              </p>
              <For each={setupStore.dynamicRoutes}>
                {(name) => (
                  <div class="route-cw-row" data-testid={`route-cw-${name}`}>
                    <span class="route-cw-name">{name}</span>
                    <Select
                      class="route-profile-select"
                      value={setupStore.routeReasoningProfiles[name] ?? ''}
                      options={REASONING_PROFILE_OPTIONS}
                      onChange={(value) => setupStore.setRouteReasoningProfile(name, value as ReasoningProfileId | '')}
                      ariaLabel={`${name} reasoning profile`}
                    />
                    <input
                      class="route-cw-input"
                      type="number"
                      min="1"
                      step="1"
                      aria-label={`${name} context window`}
                      data-testid={`route-cw-input-${name}`}
                      value={setupStore.routeContextWindows[name] ?? DEFAULT_ROUTE_CONTEXT_WINDOW}
                      onInput={(e) => {
                        const n = Number(e.currentTarget.value);
                        setupStore.setRouteContextWindow(name, Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_ROUTE_CONTEXT_WINDOW);
                      }}
                    />
                    <button
                      type="button"
                      class="route-cw-reset"
                      data-testid={`route-cw-reset-${name}`}
                      onClick={() => setupStore.resetRouteContextWindow(name)}
                    >
                      Reset
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>

          {/* Feature C: optional default route + reasoning level. Shown only when no
              Access groups exist — once groups are added, routing is configured
              per-group below (the stored global default still serves as the
              fallback for users who match no configured group). */}
          <Show when={setupStore.dynamicRoutes.length > 0 && setupStore.enterpriseAccessGroups.length === 0}>
            <div class="setup-field">
              <label class="setup-field-label">Default Route</label>
              <p class="setup-field-description">
                The route used when an agent does not name one, and its reasoning level (applied inside the container).
              </p>
              <div class="route-default-row">
                <Select
                  value={setupStore.defaultRouteName}
                  options={setupStore.dynamicRoutes.map((name) => ({ value: name, label: name }))}
                  onChange={(v) => setupStore.setDefaultRouteName(v)}
                />
                <Select
                  value={setupStore.defaultRouteReasoning}
                  options={REASONING_OPTIONS}
                  disabled={!setupStore.defaultRouteName}
                  onChange={(v) => setupStore.setDefaultRouteReasoning(v as ReasoningLevel)}
                />
              </div>
            </div>
          </Show>

          {/* REQ-ENTERPRISE-013: per-group routing — one card per Access group, shown once
              at least one group and one route exist. */}
          <Show when={setupStore.enterpriseAccessGroups.length > 0 && setupStore.dynamicRoutes.length > 0}>
            <div class="setup-field">
              <label class="setup-field-label">Per-Group Routing</label>
              <p class="setup-field-description">
                For each Access group, choose which routes its members may use and the default route + reasoning. A user in several groups uses the first matching group in the list above. Use "Apply to all groups" to copy one group's setup to the rest.
              </p>
              <For each={setupStore.enterpriseAccessGroups}>
                {(group) => (
                  <PerGroupRoutingCard
                    groupName={group}
                    availableRoutes={setupStore.dynamicRoutes}
                    selectedRoutes={setupStore.groupRouting[group]?.routes ?? []}
                    defaultRoute={setupStore.groupRouting[group]?.defaultRoute ?? ''}
                    reasoning={setupStore.groupRouting[group]?.reasoning ?? 'off'}
                    onToggleRoute={(route) => setupStore.toggleGroupRoute(group, route)}
                    onDefaultChange={(route) => setupStore.setGroupDefaultRoute(group, route)}
                    onReasoningChange={(level) => setupStore.setGroupReasoning(group, level)}
                    onApplyToAll={() => setupStore.applyGroupRoutingToAll(group)}
                    showApplyToAll={setupStore.enterpriseAccessGroups.length > 1}
                  />
                )}
              </For>
            </div>
          </Show>
        </SetupSection>

        {/* Coding Agents (enterprise-only). REQ-ENTERPRISE-025: the wizard-governed
            active agent set. One checkbox per gateway-capable coding agent — the
            universe comes from the prefill, so a newly capable agent appears without
            a UI change. At least one must stay active; Bash is always available. */}
        <SetupSection
          page="platform"
          title="Coding Agents"
          description="Choose which coding agents users can pick when starting a session."
        >
          <div class="setup-field">
            <label class="setup-field-label">Active agents</label>
            <p class="setup-field-description">
              Users can start new sessions only with the agents enabled here. At least one must stay active; the plain Bash terminal is always available. Sessions already using a deactivated agent keep working.
            </p>
            <For each={setupStore.configurableAgents}>
              {(agent) => (
                <Checkbox
                  label={AGENT_OPTIONS.find((o) => o.type === agent)?.label ?? agent}
                  checked={setupStore.activeAgents.includes(agent)}
                  disabled={setupStore.activeAgents.includes(agent) && setupStore.activeAgents.length === 1}
                  onChange={() => setupStore.toggleActiveAgent(agent)}
                />
              )}
            </For>
          </div>
        </SetupSection>

        {/* Browser Rendering (enterprise-only). REQ-BROWSER-007: the admin-global
            Cloudflare Browser Rendering token. In enterprise the per-user deploy-keys
            accordion is hidden, so the browser-run feature's token is configured once
            here for every user. */}
        <SetupSection
          page="platform"
          title="Browser Rendering"
          description="The in-session browser tools, configured once for every user."
        >
          <div class="setup-field">
            <label class="setup-field-label">Cloudflare Browser Rendering Token (optional)</label>
            <p class="setup-field-description">
              Enables the in-session browser tools for everyone. Use a Cloudflare API token with only the Browser Rendering: Edit permission; it is stored encrypted. Leave blank to keep the browser tools off.
              <Show when={setupStore.cloudflareBrowserTokenSet}> A token is already saved. Leave blank to keep it, or enter a new one to replace it.</Show>
            </p>
            <Input
              type="password"
              value={setupStore.cloudflareBrowserToken}
              onInput={(value) => setupStore.setCloudflareBrowserToken(value)}
              placeholder={setupStore.cloudflareBrowserTokenSet ? 'Saved. Enter a new token to replace it.' : 'Cloudflare API token...'}
            />
          </div>

          <div class="setup-field">
            <label class="setup-field-label">Cloudflare Account ID (for Browser Rendering)</label>
            <p class="setup-field-description">
              The account that owns Browser Rendering. Required for the token above to work.
            </p>
            <Input
              value={setupStore.cloudflareBrowserAccountId}
              onInput={(value) => setupStore.setCloudflareBrowserAccountId(value)}
              placeholder="32-character account ID"
            />
          </div>
        </SetupSection>

        {/* Security & Egress (enterprise-only). REQ-ENTERPRISE-016: strict gateway egress
            toggle — routes each container's outbound HTTP/HTTPS through your Cloudflare
            Gateway so your Zero Trust egress policies apply. Default OFF. */}
        <SetupSection
          page="platform"
          title="Security & Egress"
          description="Force container traffic through your Cloudflare Gateway for inspection."
        >
          <div class="setup-field">
            <label class="setup-field-label">Strict Gateway Egress (optional)</label>
            <p class="setup-field-description">
              Route every container's outbound HTTP and HTTPS traffic through your Cloudflare Gateway, applying your Zero Trust egress policies. Leave off to let containers reach the internet directly.
            </p>
            <Checkbox
              label="Route container HTTP/HTTPS egress through Cloudflare Gateway"
              checked={setupStore.strictGatewayEgress}
              onChange={(v) => setupStore.setStrictGatewayEgress(v)}
            />
          </div>
        </SetupSection>

        {/* Data Governance (enterprise-only). REQ-ENTERPRISE-018: Governed Mode disables
            R2 SSE-C so corporate-owned bucket data (skills/hooks/extensions) is readable
            and scannable by the company's security tooling. Flipping it losslessly
            re-encrypts each bucket on its next session start, so it requires an explicit
            admin confirmation of the consequence. Default OFF. */}
        <SetupSection
          page="platform"
          title="Data Governance"
          description="Control whether bucket data is company-readable for security scanning."
        >
          <div class="setup-field">
            <label class="setup-field-label">Governed Mode (optional)</label>
            <p class="setup-field-description">
              Disable per-object encryption (SSE-C) so your security tooling can read and scan the agent configuration (skills, hooks, extensions) stored in each user's bucket. Data stays encrypted at rest with Cloudflare-managed keys. Changing this re-encrypts every bucket losslessly the next time each user starts a session.
            </p>
            <Checkbox
              label="Disable R2 SSE-C so company security tooling can scan bucket data"
              checked={setupStore.r2SseDisabled}
              onChange={(v) => {
                // Explicit admin confirmation — flipping the regime triggers a lossless
                // re-encrypt of every bucket on its next session start.
                const proceed = window.confirm(
                  v
                    ? "Enable Governed Mode? Each user's bucket will be re-encrypted (SSE-C removed) on their next session so your security tooling can scan it. Data stays encrypted at rest with Cloudflare-managed keys."
                    : "Disable Governed Mode? Each user's bucket will be re-encrypted with per-object SSE-C on their next session and will no longer be readable by your security tooling."
                );
                if (proceed) setupStore.setR2SseDisabled(v);
              }}
            />
          </div>
          <div class="setup-field">
            <label class="setup-field-label">View-only storage (optional)</label>
            <p class="setup-field-description">
              Block file downloads in the Storage panel so users and agents can open and view files (text, Markdown, HTML, images, PDF) but cannot download them, preventing bulk export of bucket contents.
            </p>
            <Checkbox
              label="Disable file downloads (view-only storage)"
              checked={setupStore.downloadsDisabled}
              onChange={(v) => setupStore.setDownloadsDisabled(v)}
            />
          </div>
        </SetupSection>
      </Show>

      <div class="setup-page setup-page--managed">
        <ManagedEnvironmentSection
          enabled={setupStore.managedEnvironmentEnabled}
          enterpriseMode={setupStore.enterpriseMode}
          immutableResources={setupStore.managedEnvironmentImmutableResources}
          disableUserCreatedResources={setupStore.managedEnvironmentDisableUserCreatedResources}
          repository={setupStore.managedEnvironmentRepository}
          personalAccessToken={setupStore.managedEnvironmentPersonalAccessToken}
          personalAccessTokenSet={setupStore.managedEnvironmentPersonalAccessTokenSet}
          publicKey={setupStore.managedEnvironmentPublicKey}
          publicKeyFingerprint={setupStore.managedEnvironmentPublicKeyFingerprint}
          activeReleaseTag={setupStore.managedEnvironmentActiveReleaseTag}
          activeSequence={setupStore.managedEnvironmentActiveSequence}
          activeDigestPrefix={setupStore.managedEnvironmentActiveDigestPrefix}
          freshness={setupStore.managedEnvironmentFreshness}
          lastCheckedAt={setupStore.managedEnvironmentLastCheckedAt}
          patExpiryState={setupStore.managedEnvironmentPatExpiryState}
          lastError={setupStore.managedEnvironmentLastError}
          onEnabledChange={(value) => setupStore.setManagedEnvironmentEnabled(value)}
          onImmutableResourcesChange={(value) => setupStore.setManagedEnvironmentImmutableResources(value)}
          onDisableUserCreatedResourcesChange={(value) => setupStore.setManagedEnvironmentDisableUserCreatedResources(value)}
          onRepositoryChange={(value) => setupStore.setManagedEnvironmentRepository(value)}
          onPersonalAccessTokenChange={(value) => setupStore.setManagedEnvironmentPersonalAccessToken(value)}
          onPublicKeyChange={(value) => setupStore.setManagedEnvironmentPublicKey(value)}
        />
      </div>

      {/* GitHub (admin, any mode — the Setup wizard is admin-gated everywhere).
          REQ-GITHUB-008: the connect flow uses this dedicated app, distinct from the
          SaaS login OAuth app. */}
      <SetupSection
        page="integrations"
        title="GitHub"
        description="The GitHub app or OAuth client used to connect repositories."
      >
        <GitHubProviderChooser
          providerType={setupStore.githubProviderType}
          appClientId={setupStore.githubAppClientId}
          appClientSecret={setupStore.githubAppClientSecret}
          appClientSecretSet={setupStore.githubAppClientSecretSet}
          oauthClientId={setupStore.githubOauthClientId}
          oauthClientSecret={setupStore.githubOauthClientSecret}
          oauthClientSecretSet={setupStore.githubOauthClientSecretSet}
          onProviderTypeChange={(t) => setupStore.setGithubProviderType(t)}
          onAppClientIdChange={(v) => setupStore.setGithubAppClientId(v)}
          onAppClientSecretChange={(v) => setupStore.setGithubAppClientSecret(v)}
          onOauthClientIdChange={(v) => setupStore.setGithubOauthClientId(v)}
          onOauthClientSecretChange={(v) => setupStore.setGithubOauthClientSecret(v)}
        />
      </SetupSection>

      {/* Cloudflare Connection (admin, non-enterprise). Enterprise has no per-user
          Cloudflare deploy flow, so the chooser is hidden there. */}
      <Show when={!setupStore.enterpriseMode}>
        <SetupSection
          page="integrations"
          title="Cloudflare Connection"
          description="The Cloudflare OAuth client used for per-user deploys."
        >
          <CloudflareProviderChooser
            clientId={setupStore.cloudflareOauthClientId}
            clientSecret={setupStore.cloudflareOauthClientSecret}
            clientSecretSet={setupStore.cloudflareOauthClientSecretSet}
            onClientIdChange={(v) => setupStore.setCloudflareOauthClientId(v)}
            onClientSecretChange={(v) => setupStore.setCloudflareOauthClientSecret(v)}
          />
        </SetupSection>
      </Show>

      <section class="setup-page setup-page--review setup-review" aria-label="Initial setup summary">
        <div class="setup-review-grid">
          <div><span>Domain</span><strong>{setupStore.customDomain || 'Not configured'}</strong></div>
          <div><span>Access</span><strong>{setupStore.adminUsers.length} admins{setupStore.enterpriseMode ? ` · ${setupStore.enterpriseAccessGroups.length} user groups` : ` · ${setupStore.allowedUsers.length} users`}</strong></div>
          <Show when={setupStore.enterpriseMode}>
            <div><span>Routing</span><strong>{setupStore.dynamicRoutes.length} routes · {setupStore.defaultRouteName || 'group policy'}</strong></div>
            <div><span>Platform</span><strong>{setupStore.activeAgents.join(' + ') || 'No agents'}{setupStore.r2SseDisabled ? ' · governed' : ''}</strong></div>
          </Show>
          <div><span>Managed environment</span><strong>{setupStore.managedEnvironmentEnabled ? (setupStore.managedEnvironmentImmutableResources ? 'Immutable resources' : 'Enabled') : 'Not enabled'}</strong></div>
          <div><span>Provisioning</span><strong>Ordered bootstrap tasks · stop on failure</strong></div>
        </div>
        <p class="setup-review-note">Full provisioning runs once. Routine changes move to bounded Environment areas after setup.</p>
      </section>

      <div class="setup-actions">
        <Button onClick={goBack} variant="ghost">Back</Button>
        <Button onClick={goForward} disabled={!canContinue()}>
          {page() === 'review' ? 'Initialize Codeflare' : 'Continue'}
        </Button>
      </div>

      </div>
    </div>
  );
};

export default ConfigureStep;
