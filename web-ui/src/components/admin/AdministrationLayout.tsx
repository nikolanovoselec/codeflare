import type { JSX } from '@solidjs/web';
import { useLocation } from '@solidjs/router';
import { createStore, reconcile, Component, For, Show, createContext, createEffect, createSignal, useContext } from 'solid-js';
import { createRequest } from '../../hooks/createRequest';
import {
  mdiAccountMultipleOutline,
  mdiArrowLeft,
  mdiChartLine,
  mdiCogOutline,
  mdiCreditCardOutline,
  mdiEmailOutline,
  mdiHistory,
  mdiMenu,
  mdiViewDashboardOutline,
  mdiWrenchOutline,
  mdiClose,
} from '@mdi/js';
import Icon from '../Icon';
import { getAdminConfiguration } from '../../api/client';
import type { AdminConfigurationResponse } from '../../types';
import '../../styles/administration.css';

const AdministrationContext = createContext<AdminConfigurationResponse>();
const AdministrationRefreshContext = createContext<() => void>();

export function useAdministrationRefresh(): () => void {
  const refresh = useContext(AdministrationRefreshContext);
  if (!refresh) throw new Error('Administration context is unavailable');
  return refresh;
}

export function useAdministration(): AdminConfigurationResponse {
  const value = useContext(AdministrationContext);
  if (!value) throw new Error('Administration context is unavailable');
  return value;
}

const AdministrationLayout: Component<{ children?: JSX.Element }> = (props) => {
  const [current, setCurrent] = createStore<AdminConfigurationResponse>({} as AdminConfigurationResponse);
  const { data: response, loading, failed, refetch } = createRequest(
    () => true, getAdminConfiguration, value => setCurrent(reconcile(value)),
  );
  const configuration = () => response() ? current : undefined;
  const [drawerOpen, setDrawerOpen] = createSignal(false);
  const location = useLocation();
  let shell: HTMLDivElement | undefined;
  let drawer: HTMLDialogElement | undefined;

  // close() restores focus immediately, but the native close event is queued.
  // Reset the request now so the menu can reopen before that event arrives.
  const closeDrawer = () => {
    setDrawerOpen(false);
    if (drawer?.open) drawer.close();
  };

  // Solid keeps this scroll container mounted across child routes. Query-only
  // edits (e.g. the Analytics period) must not move the reader back to the top.
  createEffect(() => location.pathname, () => {
    closeDrawer();
    if (shell) shell.scrollTop = 0;
  }, { defer: true });

  createEffect(drawerOpen, open => {
    if (!open) return;
    drawer?.showModal();
    const mobile = window.matchMedia('(max-width: 899px)');
    const closeOnExit = () => { if (!mobile.matches) closeDrawer(); };
    mobile.addEventListener('change', closeOnExit);
    return () => mobile.removeEventListener('change', closeOnExit);
  });

  const navigation = () => {
    const mode = configuration()?.mode;
    return [
      { href: '/admin', label: 'Overview', icon: mdiViewDashboardOutline, show: true },
      { href: '/admin/environment', label: 'Environment', icon: mdiCogOutline, show: true },
      // Operator management inherits this shell; it never appears in other deployment modes.
      { href: '/operators', label: 'Operators', icon: mdiWrenchOutline, show: mode === 'enterprise' },
      { href: '/admin/users', label: 'Users', icon: mdiAccountMultipleOutline, show: mode !== 'enterprise' },
      { href: '/admin/subscriptions', label: 'Subscription Tiers', icon: mdiCreditCardOutline, show: mode === 'saas' },
      { href: '/admin/analytics', label: 'Analytics', icon: mdiChartLine, show: true },
      { href: '/admin/reports', label: 'Reports', icon: mdiEmailOutline, show: true },
      { href: '/admin/activity', label: 'Activity', icon: mdiHistory, show: true },
      { href: '/setup', label: 'Initialization', icon: mdiWrenchOutline, show: true },
    ].filter((item) => item.show);
  };

  const isActive = (href: string) => href === '/admin'
    ? location.pathname === href
    : location.pathname.startsWith(href);

  const Navigation = () => (
    <>
      <div class="admin-brand">
        <span class="admin-brand-mark">C</span>
        <span>Administration &amp; Analytics</span>
      </div>
      <nav class="admin-navigation" aria-label="Administration">
        <For each={navigation()}>{(item) => (
          <a
            href={item.href}
            class={['admin-navigation-item', { 'is-active': isActive(item.href) }]}
            aria-current={isActive(item.href) ? 'page' : undefined}
            title={item.label}
            onClick={closeDrawer}
          >
            <Icon path={item.icon} size={18} aria-hidden="true" />
            <span>{item.label}</span>
          </a>
        )}</For>
      </nav>
      <div class="admin-context">
        <span class="admin-context-label">Deployment</span>
        <strong>{configuration()?.mode}</strong>
        <span>{(configuration()?.sections.domain as { customDomain?: string } | undefined)?.customDomain || 'Domain not configured'}</span>
      </div>
      <a class="admin-workspace-link" href="/app/">
        <Icon path={mdiArrowLeft} size={18} aria-hidden="true" />
        <span>Back to workspace</span>
      </a>
    </>
  );

  return (
    <Show
      when={!loading() || Boolean(configuration())}
      fallback={<div class="admin-state-page"><div class="app-loading-spinner" /><p>Loading Administration…</p></div>}
    >
      <Show
        when={!failed() && configuration()}
        fallback={
          <div class="admin-state-page">
            <h1>Administration unavailable</h1>
            <p>Settings could not be loaded. No changes were made.</p>
            <button type="button" class="admin-primary-button" onClick={() => void refetch()}>Retry</button>
            <a href="/app/">Back to workspace</a>
          </div>
        }
      >
        {(resolved) => (
          <AdministrationRefreshContext value={() => { void refetch(); }}>
          <AdministrationContext value={resolved()}>
            <div class="admin-shell" ref={shell}>
              <aside class="admin-sidebar"><Navigation /></aside>
              <header class="admin-mobile-header">
                <button
                  type="button"
                  class="admin-icon-button"
                  aria-label="Open administration navigation"
                  aria-expanded={drawerOpen() ? 'true' : 'false'}
                  onClick={() => setDrawerOpen(true)}
                >
                  <Icon path={mdiMenu} size={22} />
                </button>
                <span>Administration &amp; Analytics</span>
              </header>
              <dialog
                class="admin-drawer"
                aria-label="Administration"
                ref={drawer}
                onCancel={event => { event.preventDefault(); closeDrawer(); }}
                onClose={event => { if (!event.currentTarget.open) setDrawerOpen(false); }}
                onClick={event => {
                  const panel = event.currentTarget;
                  if (event.target === panel && event.clientX >= panel.getBoundingClientRect().right) closeDrawer();
                }}
              >
                <Show when={drawerOpen()}>
                  <button type="button" class="admin-icon-button admin-drawer-close" aria-label="Close navigation" onClick={closeDrawer}>
                    <Icon path={mdiClose} size={22} />
                  </button>
                  <Navigation />
                </Show>
              </dialog>
              <main class="admin-main">{props.children}</main>
            </div>
          </AdministrationContext>
          </AdministrationRefreshContext>
        )}
      </Show>
    </Show>
  );
};

export default AdministrationLayout;
