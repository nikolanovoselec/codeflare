import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library';
import { afterEach, expect, it, vi } from 'vitest';
import UserManagement from '../../../components/admin/UserManagement';

const api = vi.hoisted(() => ({ getAuthStatus: vi.fn(), updateUserTier: vi.fn() }));
vi.mock('../../../api/client', () => ({
  ...api,
  getUsers: async () => ({ maxUsers: 5, users: ['ada', 'amy', 'ben'].map(name => ({
    email: `${name}@example.test`, role: 'user', subscriptionTier: 'pending', addedAt: '2026-09-01',
  })) }),
  deleteUser: async () => {},
  updateMaxUsers: async () => {},
}));

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it.each([false, true])('shows and approves only matching pending users (SaaS: %s)', async saasMode => {
  api.getAuthStatus.mockResolvedValue({ email: 'owner@example.test', saasMode });
  api.updateUserTier.mockImplementation(async (email: string) => {
    if (email === 'amy@example.test') throw new Error('Try again');
  });
  render(() => <UserManagement onBack={() => {}} />);
  const search = screen.getByRole('textbox', { name: /search by email/i });
  await screen.findByText('ada@example.test');
  fireEvent.input(search, { target: { value: 'ada@' } });
  const approve = screen.getByRole('button', { name: /approve 1 pending/i });
  expect(approve.textContent?.includes('Standard')).toBe(saasMode);
  fireEvent.click(approve);
  expect(approve).toBeDisabled();
  await screen.findByText(saasMode ? 'Starter' : 'Custom', { selector: 'h2' });
  fireEvent.input(search, { target: { value: '' } });
  expect(screen.getByRole('button', { name: /approve 2 pending/i })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /approve 2 pending/i }));
  expect(await screen.findByRole('alert')).toHaveTextContent('amy@example.test: Try again');
  expect(screen.getByRole('button', { name: /approve 1 pending/i })).toBeEnabled();
});

it('names the account at risk and keeps it when deletion is cancelled', async () => {
  api.getAuthStatus.mockResolvedValue({ email: 'owner@example.test', saasMode: false });
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  render(() => <UserManagement onBack={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete live user data for ada@example.test' }));
  expect(screen.getByText('ada@example.test')).toBeVisible();
  fireEvent.input(screen.getByRole('textbox', { name: /search by email/i }), { target: { value: 'absent' } });
  expect(screen.getByText(/no matching users/i)).toBeVisible();
});
