import { Route, Router } from '@solidjs/router';
import { cleanup, fireEvent, render, screen, within } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdministrationLayout from '../../../components/admin/AdministrationLayout';
import { EnvironmentAreaDetail } from '../../../components/admin/EnvironmentIndex';
import { applyBranding, branding } from '../../../lib/brand';

const brand = vi.hoisted(() => ({ normalize: vi.fn() }));
vi.mock('../../../lib/brand-icon', () => ({ normalizeBrandIcon: brand.normalize }));

const empty = { allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0, uiScale: 90, fontFamily: '', title: '', accentColor: '', iconVersion: '' } as const;
const initial = { allowPersonalOverrides: false, tipsDefault: false, tipsRevision: 0, uiScale: 90, fontFamily: '', title: 'Dev Hub', accentColor: '#112233', iconVersion: 'a'.repeat(64) };
const png = 'data:image/png;base64,dGVzdA==';
const endpoint = '/api/admin/configuration/branding';
const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body) + '\n', { status });
const input = (name: string, value: string) => fireEvent.input(screen.getByRole('textbox', { name }), { target: { value } });
const upload = (name: string) => fireEvent.change(screen.getByLabelText('Icon'), {
  target: { files: [new File(['source'], name, { type: 'image/webp' })] },
});
const save = () => screen.getByRole('button', { name: 'Save' });
const preview = () => screen.getByRole('img', { name: 'Icon preview' });
const mount = () => render(() => <Router><Route path="/admin" component={AdministrationLayout}>
  <Route path="/environment/:section" component={EnvironmentAreaDetail} />
</Route></Router>);

beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState({}, '', '/admin/environment/domain');
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => url === '/api/admin/configuration' ? Promise.resolve(json({
    mode: 'default', revision: 3, applicableSections: ['domain'], sections: { domain: { customDomain: 'old.example.com' } },
    activeRunId: null, latest: {},
  })) : request(url, init));
  request.mockResolvedValueOnce(json(initial));
});
afterEach(() => { cleanup(); applyBranding(empty); vi.unstubAllGlobals(); });

describe('REQ-SETUP-032: Branding and Domain', () => {
  it('saves the personal override switch independently and restores it on reopen', async () => {
    const enabled = { ...initial, allowPersonalOverrides: true };
    request.mockResolvedValueOnce(json(enabled)).mockResolvedValueOnce(json(enabled));
    const view = mount();
    const policy = () => screen.findByRole('switch', { name: 'Allow personal overrides' });
    const toggle = await policy();
    expect(toggle).not.toBeChecked();
    toggle.focus();
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAccessibleDescription(/controls are hidden/);
    toggle.click();
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/Settings → Appearance/);
    expect(branding().allowPersonalOverrides).toBe(false);
    fireEvent.click(save());
    await screen.findByText('Branding saved.');
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ body: JSON.stringify({ allowPersonalOverrides: true }) }));
    expect(branding().allowPersonalOverrides).toBe(true);
    view.unmount();
    mount();
    expect(await policy()).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Accent color' })).toHaveValue(initial.accentColor);
    expect(save()).toBeDisabled();
  });

  it('saves the dashboard tips default independently and restores it on reopen', async () => {
    const enabled = { ...initial, tipsDefault: true };
    request.mockResolvedValueOnce(json(enabled)).mockResolvedValueOnce(json(enabled));
    const view = mount();
    const toggle = () => screen.findByRole('switch', { name: 'Show dashboard tips by default' });
    expect(await toggle()).not.toBeChecked();
    fireEvent.click(await toggle());
    expect(branding().tipsDefault).toBe(false);
    fireEvent.click(save());
    await screen.findByText('Branding saved.');
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ body: JSON.stringify({ tipsDefault: true }) }));
    expect(branding().tipsDefault).toBe(true);
    view.unmount();
    mount();
    expect(await toggle()).toBeChecked();
  });

  it('confirms resetting all users’ tips separately without saving drafts', async () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    mount();
    const reset = await screen.findByRole('button', { name: 'Reset dashboard tips for all users' });
    input('Title', 'Draft');
    const toggle = screen.getByRole('switch', { name: 'Show dashboard tips by default' });
    fireEvent.click(toggle);
    fireEvent.click(reset);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('saved default'));
    expect(toggle).toBeChecked();
    expect(request).not.toHaveBeenCalledWith(endpoint + '/reset-tips', expect.anything());
    request.mockResolvedValueOnce(json({ error: 'Reset failed.' }, 503))
      .mockResolvedValueOnce(json({ ...initial, tipsRevision: 1 }));
    fireEvent.click(reset);
    expect(await screen.findByRole('alert')).toHaveTextContent('Reset failed.');
    expect(branding().tipsRevision).toBe(0);
    fireEvent.click(reset);
    await screen.findByText('Dashboard tips reset for all users.');
    expect(request).toHaveBeenCalledWith(endpoint + '/reset-tips', expect.objectContaining({ method: 'POST', body: JSON.stringify({ confirm: true }) }));
    expect(branding()).toEqual({ ...initial, tipsRevision: 1 });
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Draft');
    expect(toggle).toBeChecked();
    expect(save()).toBeEnabled();
  });

  it('previews UI scale locally and applies it to the workspace only after save', async () => {
    const saved = { ...initial, uiScale: 120 };
    request.mockResolvedValueOnce(json({ error: 'Try again' }, 503))
      .mockResolvedValueOnce(json(saved)).mockResolvedValueOnce(json(saved)).mockResolvedValueOnce(json(initial));
    const view = mount();
    const picker = await screen.findByRole('combobox', { name: 'UI scale' });
    expect(picker).toHaveValue('90');
    expect(within(picker).getAllByRole('option').map(option => option.getAttribute('value')))
      .toEqual(['80', '90', '100', '110', '120']);
    const sample = screen.getByLabelText('Font preview');
    const terminal = within(sample).getByLabelText('Terminal preview');
    fireEvent.change(screen.getByRole('combobox', { name: 'Font' }), { target: { value: 'fira-code' } });
    expect(terminal.style.fontFamily).toContain('Brand Fira Code');
    fireEvent.change(screen.getByRole('combobox', { name: 'Font' }), { target: { value: 'georgia' } });
    expect(terminal.style.fontFamily).toContain('JetBrains Mono');
    fireEvent.change(screen.getByRole('combobox', { name: 'Font' }), { target: { value: '' } });
    const before = sample.style.fontSize;
    fireEvent.change(picker, { target: { value: '120' } });
    expect(sample.style.fontSize).not.toBe(before);
    expect(branding().uiScale).toBe(90);
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(branding().uiScale).toBe(90);
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(document.documentElement.dataset.brandScale).toBe('120');
    view.unmount();
    mount();
    const reopened = await screen.findByRole('combobox', { name: 'UI scale' });
    expect(reopened).toHaveValue('120');
    fireEvent.change(reopened, { target: { value: '90' } });
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(document.documentElement.dataset.brandScale).toBeUndefined();
  });

  it('previews all bundled families without changing the saved font', async () => {
    mount();
    const picker = await screen.findByRole('combobox', { name: 'Font' });
    const sample = screen.getByLabelText('Font preview');
    const terminal = screen.getByLabelText('Terminal preview');
    const options = within(picker).getAllByRole('option') as HTMLOptionElement[];
    expect(options).toHaveLength(35);
    const proportional = [
      'Inter', 'Source Sans 3', 'IBM Plex Sans', 'Atkinson Hyperlegible', 'Manrope',
      'Nunito Sans', 'Source Serif 4', 'Lora',
      'DM Sans', 'Space Grotesk', 'Fraunces', 'Libre Baskerville',
    ];
    const monospace = [
      'IBM Plex Mono', 'Fira Code',
      'Atkinson Hyperlegible Mono', 'Cascadia Code', 'Cascadia Mono', 'Geist Mono',
      'Google Sans Code', 'Inconsolata', 'Intel One Mono', 'Kode Mono',
      'Martian Mono', 'Noto Sans Mono', 'Red Hat Mono', 'Roboto Mono',
      'Source Code Pro', 'Spline Sans Mono', 'SUSE Mono', 'Victor Mono',
    ];
    for (const name of [...proportional, ...monospace]) {
      const option = options.find(item => item.label === name);
      expect(option?.parentElement).toHaveAttribute('label', monospace.includes(name) ? 'Monospace' : 'Proportional');
      fireEvent.change(picker, { target: { value: option?.value } });
      expect(sample.dataset.brandFont).toBe(name.toLowerCase().replace(/ /g, '-'));
      expect(terminal.style.fontFamily).toContain(monospace.includes(name) ? 'Brand ' + name : 'JetBrains Mono');
      expect(document.documentElement.dataset.brandFont).toBeUndefined();
    }
    request.mockResolvedValueOnce(json({ ...initial, fontFamily: 'victor-mono' }));
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(document.documentElement.dataset.brandFont).toBe('victor-mono');
  });

  it('previews the font locally and saves or resets it independently', async () => {
    const saved = { ...initial, fontFamily: 'georgia' };
    request.mockResolvedValueOnce(json({ error: 'Could not save branding.' }, 503))
      .mockResolvedValueOnce(json(saved)).mockResolvedValueOnce(json(saved)).mockResolvedValueOnce(json(initial));
    const view = mount();
    const picker = await screen.findByRole('combobox', { name: 'Font' });
    expect(picker).toHaveValue('');
    fireEvent.change(picker, { target: { value: 'georgia' } });
    expect(screen.getByLabelText('Font preview')).toHaveAttribute('data-brand-font', 'georgia');
    expect(document.documentElement.dataset.brandFont).toBeUndefined();
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save branding.');
    expect(picker).toHaveValue('georgia');
    expect(document.documentElement.dataset.brandFont).toBeUndefined();
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ body: JSON.stringify({ fontFamily: 'georgia' }) }));
    expect(document.documentElement.dataset.brandFont).toBe('georgia');
    view.unmount();
    mount();
    const reopened = await screen.findByRole('combobox', { name: 'Font' });
    expect(reopened).toHaveValue('georgia');
    fireEvent.change(reopened, { target: { value: '' } });
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ body: JSON.stringify({ fontFamily: '' }) }));
    expect(document.documentElement.dataset.brandFont).toBeUndefined();
  });

  it('saves only changed branding fields and keeps domain review and execution independent', async () => {
    const result = { ...initial, title: 'New Hub', accentColor: '#654321' };
    request.mockResolvedValueOnce(json(result));
    request.mockResolvedValueOnce(json({ section: 'domain', baseRevision: 3, currentRevision: 3,
      changes: [{ field: 'customDomain', after: 'new.example.com' }], tasks: [{ id: 'configure_custom_domain', dependsOn: [] }],
      warnings: [], exclusions: [] }));
    request.mockResolvedValueOnce(json({ type: 'snapshot', run: { section: 'domain', state: 'succeeded', resultingRevision: 4, tasks: [] } }));
    mount();
    expect(await screen.findByRole('heading', { level: 1, name: 'Branding and Domain' })).toBeVisible();
    expect(await screen.findByDisplayValue(initial.title)).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ credentials: 'same-origin' }));
    expect(preview()).toHaveAttribute('src', `/api/branding/icon/${initial.iconVersion}`);
    expect(save()).toBeDisabled();
    input('Custom domain', 'new.example.com');
    input('Title', '  New Hub  ');
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ title: 'New Hub' }) }));
    expect(branding()).toEqual(result);
    expect(screen.getByRole('textbox', { name: 'Accent color' })).toHaveValue(result.accentColor);
    expect(screen.getByRole('textbox', { name: 'Custom domain' })).toHaveValue('new.example.com');
    input('Title', 'Still editing');
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
    expect(await screen.findByText('Update custom domain')).toBeVisible();
    const domain = { section: 'domain', baseRevision: 3, values: { customDomain: 'new.example.com' } };
    expect(request).toHaveBeenCalledWith('/api/admin/configuration-previews', expect.objectContaining({ body: JSON.stringify(domain) }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply change' }));
    expect(await screen.findByText('Custom domain updated. Revision 4 is active.')).toBeVisible();
    expect(request).toHaveBeenCalledWith('/api/admin/configuration-runs', expect.objectContaining({ body: JSON.stringify(domain) }));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Still editing');
  });

  it('explains defaults and icon limits before selection and sends explicit clears', async () => {
    request.mockResolvedValueOnce(json(empty));
    mount();
    const title = await screen.findByDisplayValue(initial.title);
    const color = screen.getByRole('textbox', { name: 'Accent color' });
    expect(title).toHaveAccessibleDescription(/32 printable ASCII characters.*CODEFLARE/);
    expect(color).toHaveAccessibleDescription(/#RRGGBB.*#00BAFF.*tint/);
    expect(screen.getByLabelText('Icon')).toHaveAccessibleDescription(/static PNG, JPEG or WebP.*2 MiB.*2048 × 2048.*square.*transparent 96 × 96 PNG.*64 KiB/i);
    input('Title', '   ');
    input('Accent color', '');
    fireEvent.click(screen.getByRole('button', { name: 'Remove icon' }));
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ title: '', accentColor: '', icon: '' }) }));
    expect(title).toHaveValue('');
    expect(color).toHaveValue('');
    expect(screen.queryByRole('img', { name: 'Icon preview' })).toBeNull();
    expect(save()).toBeDisabled();
  });

  it('validates the trimmed printable title and six-digit background color before saving', async () => {
    const title = 'Ab'.repeat(16);
    request.mockResolvedValueOnce(json({ ...initial, title, accentColor: '#ABCDEF' }));
    mount();
    const field = await screen.findByDisplayValue(initial.title);
    for (const invalid of ['a'.repeat(33), 'café', 'a\tb']) {
      input('Title', invalid);
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(save()).toBeDisabled();
    }
    input('Title', `  ${title}  `);
    for (const invalid of ['#abc', '113355', '#12345Z']) {
      input('Accent color', invalid);
      expect(screen.getByRole('textbox', { name: 'Accent color' })).toHaveAttribute('aria-invalid', 'true');
      expect(save()).toBeDisabled();
    }
    input('Accent color', '#ABCDEF');
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ title, accentColor: '#ABCDEF' }) }));
  });

  it('keeps the previous preview on conversion failure and saves only the latest normalized icon', async () => {
    let finish!: (value: string) => void;
    brand.normalize.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(png).mockRejectedValueOnce(new Error('Choose a static image.'));
    const version = 'b'.repeat(64);
    request.mockResolvedValueOnce(json({ ...initial, iconVersion: version }));
    mount();
    await screen.findByDisplayValue(initial.title);
    input('Title', 'Draft');
    upload('slow.webp');
    expect(save()).toBeDisabled();
    upload('latest.webp');
    expect(await screen.findByText('Icon ready to save.')).toBeVisible();
    finish('data:image/png;base64,b2xk');
    upload('animated.webp');
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a static image.');
    expect(preview()).toHaveAttribute('src', png);
    input('Title', initial.title);
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ icon: png }) }));
    expect(preview()).toHaveAttribute('src', `/api/branding/icon/${version}`);
  });

  it('removing the icon supersedes in-flight conversion', async () => {
    let finish!: (value: string) => void;
    brand.normalize.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
    request.mockResolvedValueOnce(json({ ...initial, iconVersion: '' }));
    mount();
    await screen.findByDisplayValue(initial.title);
    upload('slow.webp');
    fireEvent.click(screen.getByRole('button', { name: 'Remove icon' }));
    finish(png);
    await Promise.resolve();
    expect(screen.queryByRole('img', { name: 'Icon preview' })).toBeNull();
    fireEvent.click(save());
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ icon: '' }) }));
  });

  it('rejects invalid icon versions and recovers load and save failures without losing edits', async () => {
    let finish!: (value: Response) => void;
    request.mockReset().mockResolvedValueOnce(json({ ...initial, iconVersion: '../other' })).mockResolvedValueOnce(json(empty))
      .mockResolvedValueOnce(json({ error: 'Could not save branding.' }, 503))
      .mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/i);
    expect(screen.getByRole('button', { name: 'Review changes' })).toBeEnabled();
    expect(screen.queryByRole('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const title = await screen.findByRole('textbox', { name: 'Title' });
    input('Title', 'Studio');
    fireEvent.click(save());
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save branding.');
    expect(title).toHaveValue('Studio');
    expect(branding().title).not.toBe('Studio');
    fireEvent.click(save());
    expect(title).toBeDisabled();
    expect(within(screen.getByRole('form', { name: 'Branding' })).getByRole('status')).toHaveTextContent(/Saving/);
    finish(json({ ...empty, title: 'Studio' }));
    expect(await screen.findByText('Branding saved.')).toBeVisible();
    expect(save()).toBeDisabled();
  });
});
