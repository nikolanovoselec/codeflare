import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import OperatorManagement, { ManagementAccessPanel } from '../../components/OperatorManagement';

const nobody = { mode: 'nobody', users: [], groups: [] };
const limits = { inference: false, githubRead: false, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('REQ-OPERATOR-224: scoped R2 prerequisites', () => {
  it('uses the newly saved maximum when returning to Catalog without granting storage on registration', async () => {
    window.history.replaceState({}, '', '/operators');
    let ceiling = { capabilities: [] as string[], resourceProfileIds: [] };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const path = new URL(input, location.origin).pathname;
      if (path.endsWith('/options')) return Response.json({ users: [], groups: [], allowGroups: true,
        capabilities: ['storage'], resourceProfileIds: [], ceiling });
      if (path.endsWith('/access')) {
        if (init?.method === 'POST') ceiling = JSON.parse(String(init.body)).ceiling;
        return Response.json({ revision: init?.method === 'POST' ? 2 : 1, managers: { users: [], groups: [] }, ceiling,
          permissions: { use: nobody, createPrivate: nobody, schedule: nobody, manageShared: nobody } });
      }
      return Response.json({ items: [], cursor: null });
    });
    render(() => <OperatorManagement isAdmin />);
    await screen.findByText(/no operators match/i);
    fireEvent.click(screen.getByRole('link', { name: 'Access & Permissions' }));
    fireEvent.click(await screen.findByRole('switch', { name: 'Scoped storage' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save management access' }));
    await screen.findByText(/management access saved/i);
    fireEvent.click(screen.getByRole('link', { name: 'Catalog' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Register operator' }));
    const form = within(screen.getByRole('region', { name: 'Register operator' }));
    expect(await form.findByRole('switch', { name: 'Scoped storage' })).not.toBeChecked();
    expect(form.getByRole('button', { name: 'Register source' })).toBeDisabled();
  });

  it.each(['onboarding', 'Enterprise'])('explains the missing ceiling and saves independent private and curated storage limits in %s', async mode => {
    const enterprise = mode === 'Enterprise';
    const resourceProfileIds = enterprise ? ['review-profile'] : [];
    const ceiling = { capabilities: [], resourceProfileIds };
    const choices = { users: [], groups: [], allowGroups: enterprise, resourceProfileIds, ceiling,
      capabilities: enterprise ? ['session', 'pi', 'storage', 'inference', 'fetch'] : ['storage', 'inference', 'fetch'] };
    let access = { revision: 1, managers: { users: [], groups: [] }, ceiling,
      permissions: { use: nobody, createPrivate: nobody, schedule: nobody, manageShared: nobody },
      capabilityLimits: { private: limits, curated: limits } };
    const saved: unknown[] = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (new URL(input, location.origin).pathname.endsWith('/options')) return Response.json(choices);
      if (init?.method !== 'POST') return Response.json(access);
      const value = JSON.parse(String(init.body));
      saved.push(value);
      access = { ...value, revision: value.revision + 1 };
      return Response.json(access);
    });
    const view = render(() => <ManagementAccessPanel />);
    const maximum = await screen.findByLabelText(/Scoped storage/i, { selector: 'input' });
    const storage = (source: string) => within(screen.getByRole('group', { name: `${source} operators` }))
      .getByLabelText(/R2 storage/i, { selector: 'input' });
    for (const source of ['Private', 'Curated']) {
      expect(storage(source)).toBeDisabled();
      expect(storage(source)).toHaveAccessibleDescription(/scoped storage/i);
    }
    fireEvent.click(maximum);
    for (const source of ['Private', 'Curated']) {
      expect(storage(source)).toBeEnabled();
      expect(storage(source)).not.toBeChecked();
      expect(storage(source)).not.toHaveAccessibleDescription(/(?:enable|turn on|select) scoped storage/i);
    }
    expect(screen.queryByText(/R2.*only.*Conductor/i)).toBeNull();
    fireEvent.click(storage('Private'));
    expect(storage('Curated')).not.toBeChecked();
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save management access' }));
    save();
    await screen.findByText(/management access saved/i);
    expect(saved[0]).toMatchObject({ ceiling: { capabilities: ['storage'], resourceProfileIds },
      capabilityLimits: { private: { ...limits, r2: true }, curated: limits } });
    fireEvent.click(storage('Private'));
    fireEvent.click(storage('Curated'));
    save();
    await waitFor(() => expect(saved[1]).toMatchObject({ revision: 2, ceiling: { capabilities: ['storage'], resourceProfileIds },
      capabilityLimits: { private: limits, curated: { ...limits, r2: true } } }));
    await waitFor(() => expect(storage('Curated')).toBeEnabled());
    view.unmount();
    render(() => <ManagementAccessPanel />);
    const ceilingSwitch = await screen.findByRole('switch', { name: 'Scoped storage' });
    expect(ceilingSwitch).toBeChecked();
    expect(storage('Private')).not.toBeChecked();
    expect(storage('Curated')).toBeChecked();
    fireEvent.click(ceilingSwitch);
    expect(storage('Curated')).toHaveAccessibleDescription(/scoped storage/i);
    expect(screen.getByRole('button', { name: 'Save management access' })).toBeDisabled();
    fireEvent.click(storage('Curated'));
    expect(storage('Curated')).toBeDisabled();
    save();
    await waitFor(() => expect(saved[2]).toMatchObject({ revision: 3, ceiling,
      capabilityLimits: { private: limits, curated: limits } }));
  });
});
