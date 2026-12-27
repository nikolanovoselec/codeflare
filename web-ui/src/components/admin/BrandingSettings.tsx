import { type Component, Show, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import { brandColorPattern, brandTitlePattern, getBranding, resetDashboardTips, saveBranding, type Branding, type BrandingPatch } from '../../api/branding';
import { apiErrorMessage } from '../../api/fetch-helper';
import { mdiAccountCogOutline, mdiImageOutline } from '@mdi/js';
import AppearanceFields from '../AppearanceFields';
import Icon from '../Icon';
import { defaultUiScale } from '../../../../src/lib/brand-fonts';
import { applyBranding, effectiveAppearance, terminalFontFamily } from '../../lib/brand';
import { normalizeBrandIcon } from '../../lib/brand-icon';
import './BrandingSettings.css';

const BrandingSettings: Component = () => {
  const [current, setCurrent] = createSignal<Branding>();
  const [title, setTitle] = createSignal('');
  const [font, setFont] = createSignal<Branding['fontFamily']>('');
  const [scale, setScale] = createSignal<Branding['uiScale']>(defaultUiScale);
  const [color, setColor] = createSignal('');
  const [allowOverrides, setAllowOverrides] = createSignal(false);
  const [tipsDefault, setTipsDefault] = createSignal(false);
  const [resettingTips, setResettingTips] = createSignal(false);
  // Undefined keeps the stored icon, an empty string explicitly removes it.
  const [icon, setIcon] = createSignal<string>();
  const [processing, setProcessing] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal('');
  const [status, setStatus] = createSignal('');
  let selection = 0;
  onCleanup(() => { selection++; });

  const invalidTitle = () => !brandTitlePattern.test(title().trim());
  const invalidColor = () => color() !== '' && !brandColorPattern.test(color());
  const preview = () => {
    const version = current()?.iconVersion;
    return icon() ?? (version ? `/api/branding/icon/${version}` : '');
  };
  const patch = createMemo(() => {
    const saved = current();
    const changes: BrandingPatch = {};
    if (!saved) return changes;
    if (title().trim() !== saved.title) changes.title = title().trim();
    if (color().toUpperCase() !== saved.accentColor.toUpperCase()) changes.accentColor = color();
    if (scale() !== saved.uiScale) changes.uiScale = scale();
    if (font() !== saved.fontFamily) changes.fontFamily = font();
    if (allowOverrides() !== saved.allowPersonalOverrides) changes.allowPersonalOverrides = allowOverrides();
    if (tipsDefault() !== saved.tipsDefault) changes.tipsDefault = tipsDefault();
    const upload = icon();
    if (upload !== undefined && (upload || saved.iconVersion)) changes.icon = upload;
    return changes;
  });
  const canSave = () => !saving() && !resettingTips() && !processing() && !invalidTitle() && !invalidColor() && Object.keys(patch()).length > 0;
  const feedback = () => {
    if (resettingTips()) return 'Resetting dashboard tips…';
    if (saving()) return 'Saving branding…';
    if (processing()) return 'Converting icon…';
    if (status()) return status();
    if (invalidTitle()) return 'Use at most 32 printable ASCII characters for the title.';
    if (invalidColor()) return 'Enter a six-digit hex color starting with # or leave it blank.';
    return '';
  };
  const edited = () => { setError(''); setStatus(''); };
  const reset = (settings: Branding) => {
    setTitle(settings.title);
    setColor(settings.accentColor);
    setFont(settings.fontFamily);
    setScale(settings.uiScale);
    setAllowOverrides(settings.allowPersonalOverrides);
    setTipsDefault(settings.tipsDefault);
    setIcon(undefined);
    setCurrent(settings);
  };
  const load = async () => {
    setError('');
    try { reset(await getBranding()); }
    catch { setError('Branding could not be loaded.'); }
  };
  onSettled(() => void load());

  const chooseIcon = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    const id = ++selection;
    edited();
    setProcessing(true);
    try {
      const normalized = await normalizeBrandIcon(file);
      if (id !== selection) return;
      setIcon(normalized);
      setStatus('Icon ready to save.');
    } catch (reason) {
      if (id === selection) setError(reason instanceof Error ? reason.message : 'Icon could not be converted.');
    } finally {
      if (id === selection) setProcessing(false);
    }
  };
  const removeIcon = () => {
    selection++;
    setProcessing(false);
    setIcon('');
    setError('');
    setStatus(current()?.iconVersion ? 'Save to remove the icon.' : '');
  };
  const resetTips = async () => {
    if (!confirm('Reset dashboard tips for all users? Everyone will use the saved default until they choose again. Unsaved changes won’t be applied.')) return;
    edited();
    setResettingTips(true);
    try {
      const result = await resetDashboardTips();
      applyBranding(result);
      setStatus('Dashboard tips reset for all users.');
    } catch (reason) {
      setError(apiErrorMessage(reason, 'Could not reset dashboard tips. Try again.'));
    } finally { setResettingTips(false); }
  };
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!canSave()) return;
    edited();
    setSaving(true);
    try {
      const result = await saveBranding(patch());
      reset(result);
      applyBranding(result);
      setStatus('Branding saved.');
    } catch (reason) {
      setError(apiErrorMessage(reason, 'Branding could not be saved. Try again.'));
    } finally { setSaving(false); }
  };

  return <form class="admin-panel admin-branding" aria-labelledby="branding-heading" onSubmit={event => void save(event)}>
    <div class="admin-panel-heading"><div>
      <h2 id="branding-heading">Branding</h2>
      <p>Set the defaults for everyone in this workspace.</p>
    </div></div>
    <Show when={error()}><div role="alert" class="admin-inline-error">{error()}</div></Show>
    <Show when={current()} fallback={<div class="admin-branding-fields">
      <Show when={error()} fallback={<span role="status">Loading branding…</span>}>
        <button type="button" class="admin-secondary-button" onClick={() => void load()}>Retry</button>
      </Show>
    </div>}>
      <fieldset class="admin-branding-fields" disabled={saving() || resettingTips()}>
        <div class="admin-form-field">
          <label for="branding-title">Title</label>
          <input id="branding-title" placeholder="CODEFLARE" value={title()} aria-describedby="branding-title-help"
            aria-invalid={invalidTitle() ? 'true' : 'false'} onInput={event => { edited(); setTitle(event.currentTarget.value); }} />
          <span id="branding-title-help" class="admin-visually-hidden">Up to 32 printable ASCII characters. Leave blank for CODEFLARE.</span>
        </div>
        <div class="admin-branding-policy">
          <label class="admin-branding-switch">
            <Icon path={mdiAccountCogOutline} size={18} aria-hidden="true" />Allow personal overrides
            <input type="checkbox" role="switch" checked={allowOverrides()} aria-describedby="branding-policy-help"
              onChange={event => { edited(); setAllowOverrides(event.currentTarget.checked); }} />
          </label>
          <span id="branding-policy-help" class="admin-help-text">{allowOverrides()
            ? 'Users can change color, font and UI scale in Settings → Appearance.'
            : 'Everyone uses these defaults. Personal appearance controls are hidden.'}</span>
        </div>
        <AppearanceFields id="branding" color={color()} font={font()} scale={scale()}
          onColor={value => { edited(); setColor(value); }} onFont={value => { edited(); setFont(value); }}
          onScale={value => { edited(); setScale(value); }} />
        <div class="admin-branding-sample" role="group" aria-label="Font preview" data-brand-font={font()}
          style={{ 'font-size': `${0.875 * scale() / effectiveAppearance().uiScale}rem`, '--sample-accent': invalidColor() || !color() ? '#00BAFF' : color() }}>
          <strong>{title().trim() || 'CODEFLARE'}</strong>
          <span>Aa Bb Cc · 0123456789</span>
          <span class="admin-branding-terminal" role="group" aria-label="Terminal preview"
            style={{ 'font-family': terminalFontFamily(font()) }}><b>$</b> git status</span>
        </div>
        <div class="admin-form-field">
          <label for="branding-icon">Icon</label>
          <span id="branding-icon-help" class="admin-help-text">Static PNG, JPEG or WebP up to 2 MiB and 2048 × 2048 pixels. A square image works best. Converted to a transparent 96 × 96 PNG up to 64 KiB.</span>
          <div class="admin-branding-row">
            <Show when={preview()} keyed>{src => <img src={src} width="48" height="48" alt="Icon preview" />}</Show>
            <span class="admin-secondary-button admin-branding-upload"><Icon path={mdiImageOutline} size={18} aria-hidden="true" />Choose icon
              <input id="branding-icon" type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="branding-icon-help"
                onChange={event => void chooseIcon(event.currentTarget)} />
            </span>
            <Show when={preview() || processing()}>
              <button type="button" class="admin-secondary-button" onClick={removeIcon}>{preview() ? 'Remove icon' : 'Cancel upload'}</button>
            </Show>
          </div>
        </div>
        <div class="admin-form-field">
          <label class="admin-branding-switch">
            <span>Show dashboard tips by default</span>
            <input type="checkbox" role="switch" checked={tipsDefault()} aria-describedby="branding-tips-help"
              onChange={event => { edited(); setTipsDefault(event.currentTarget.checked); }} />
          </label>
          <span id="branding-tips-help" class="admin-help-text">Saving keeps personal choices. Resetting replaces them with the saved default.</span>
          <div class="admin-branding-row">
            <button type="button" class="admin-secondary-button" disabled={processing()} onClick={() => void resetTips()}>Reset dashboard tips for all users</button>
          </div>
        </div>
      </fieldset>
      <div class="admin-form-actions">
        <span role="status">{feedback()}</span>
        <button type="submit" class="admin-primary-button" disabled={!canSave()}>Save</button>
      </div>
    </Show>
  </form>;
};

export default BrandingSettings;
