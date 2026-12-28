import { Component, For, Show } from 'solid-js';
import { createRequest } from '../../hooks/createRequest';
import { getAdminUsage } from '../../api/client';
import { useAdministration } from './AdministrationLayout';
import { formatAdminTimestamp } from './administration-presentation';
import { environmentAreas } from './environment-areas';

const AdministrationOverview: Component = () => {
  const configuration = useAdministration();
  const areas = () => environmentAreas(configuration);
  const { data: usage, loading, failed, refetch } = createRequest(() => true, () => getAdminUsage({ period: 'day', start: new Date().toISOString().slice(0, 10), limit: 1 }));
  const runtime = () => {
    const seconds = usage()?.summary.runtimeSeconds ?? 0;
    return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  };
  const domain = () => configuration.sections.domain as { customDomain?: string } | undefined;

  return (
    <div class="admin-page">
      <header class="admin-page-header">
        <div>
          <h1>Overview</h1>
          <p>Deployed settings and organization usage.</p>
        </div>
      </header>

      <dl class="admin-facts" aria-label="Deployment summary">
        <div><dt>Deployment mode</dt><dd>{configuration.mode}</dd></div>
        <div><dt>Custom domain</dt><dd>{domain()?.customDomain || 'Not configured'}</dd></div>
        <div><dt>Environment revision</dt><dd>{configuration.revision} · {configuration.activeRunId ? 'Change running' : 'No active change'}</dd></div>
      </dl>

      <section class="admin-usage-summary">
        <div class="admin-usage-heading">
          <h2>Organization usage</h2>
          <a href="/admin/analytics">Open Analytics</a>
        </div>
        <p>Today’s runtime (UTC). Collected usage can lag behind live sessions.</p>
        <Show when={!loading()} fallback={<p role="status">Loading usage…</p>}>
          <Show when={!failed() && usage()} fallback={<><strong>Usage unavailable</strong> <button type="button" class="admin-secondary-button" onClick={() => void refetch()}>Retry</button></>}>
            {report => <Show when={report().historyUpdatedAt} fallback={<><strong>No collected history yet</strong><p>Live quota usage is tracked separately.</p></>}>
              {updated => <>
                <div class="admin-usage-totals">
                  <strong>{runtime()}</strong>
                  <span>{report().summary.activeUsers} active {report().summary.activeUsers === 1 ? 'user' : 'users'}</span>
                  <span>{report().summary.sessionCount} {report().summary.sessionCount === 1 ? 'session' : 'sessions'}</span>
                </div>
                <p>History updated: <time datetime={updated()}>{formatAdminTimestamp(updated())}</time></p>
              </>}
            </Show>}
          </Show>
        </Show>
      </section>

      <section class="admin-panel">
        <div class="admin-panel-heading"><h2>Environment</h2></div>
        <div class="admin-area-list admin-area-list-compact">
          <For each={areas()}>{(area) => (
            <a class="admin-area-row admin-area-link" href={`/admin/environment/${area.section}`}>
              <div><strong>{area.label}</strong><span>{area.summary}</span></div>
              <span class={`admin-status admin-status-${area.status.toLowerCase().replace(' ', '-')}`}>{area.status}</span>
            </a>
          )}</For>
        </div>
      </section>
    </div>
  );
};

export default AdministrationOverview;
