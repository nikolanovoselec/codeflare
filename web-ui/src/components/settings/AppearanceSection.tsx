import { type Accessor, type Component, createSignal, Show } from 'solid-js';
import { mdiRestore } from '@mdi/js';
import type { Appearance } from '../../../../src/lib/brand-fonts';
import { branding, effectiveAppearance, personalAppearance } from '../../lib/brand';
import { brandColorPattern } from '../../api/branding';
import AppearanceFields from '../AppearanceFields';
import Button from '../ui/Button';
import type { Settings } from '../../lib/settings';
import { isSamsungBrowser } from '../../lib/mobile';

const DEFAULT_ACCENT_HEX = '#00BAFF';

export interface SplashCursorPreference {
  enabled: Accessor<boolean>;
  setEnabled: (enabled: boolean) => void;
}

interface AppearanceSectionProps {
  splashCursorPreference?: SplashCursorPreference;
  saveAppearance: (value: Appearance | null) => Promise<void>;
  showTips: Accessor<boolean>;
  toggleTips: () => void;
  tipsBusy: Accessor<boolean>;
  tipsError: Accessor<boolean>;
  fullScreenSessions: Accessor<boolean>;
  showButtonLabels: Accessor<boolean>;
  samsungAddressBarTop: Accessor<boolean>;
  updateSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

const PersonalAppearance: Component<Pick<AppearanceSectionProps, 'saveAppearance'>> = props => {
  const [colorDraft, setColorDraft] = createSignal<string>();
  const [pending, setPending] = createSignal<Appearance | null>();
  const [failed, setFailed] = createSignal(false);
  const customized = () => Object.keys(personalAppearance() ?? {}).length > 0;
  const invalid = () => colorDraft() !== undefined && !brandColorPattern.test(colorDraft()!);
  const save = async (choice: Appearance | null) => {
    if (pending() !== undefined) return;
    setFailed(false);
    setPending(choice);
    try { await props.saveAppearance(choice); }
    catch { setFailed(true); }
    finally {
      setColorDraft(undefined);
      setPending(undefined);
    }
  };
  return <section class="settings-section settings-appearance">
    <fieldset disabled={pending() !== undefined} aria-label="Personal appearance">
      <AppearanceFields id="settings" color={colorDraft() ?? (effectiveAppearance().accentColor || DEFAULT_ACCENT_HEX)}
        font={pending()?.fontFamily ?? effectiveAppearance().fontFamily}
        scale={pending()?.uiScale ?? effectiveAppearance().uiScale}
        onColor={value => { setColorDraft(value); setFailed(false); }}
        onCommitColor={value => void save({ accentColor: value })}
        onFont={value => void save({ fontFamily: value })} onScale={value => void save({ uiScale: value })} />
      <Button variant="ghost" size="sm" icon={mdiRestore} disabled={!customized() || pending() !== undefined}
        onClick={() => void save(null)}>Reset to admin defaults</Button>
    </fieldset>
    <Show when={!failed() && !invalid()} fallback={<span class="settings-error" role="alert">
      {invalid() ? 'Enter a six-digit hex color, e.g. #00BAFF.' : 'Could not save appearance. Try again.'}
    </span>}>
      <span class="type-hint" role="status">{pending() !== undefined ? 'Saving appearance…'
        : customized() ? 'Changes apply only to your account.' : 'Using admin defaults.'}</span>
    </Show>
  </section>;
};

const AppearanceSection: Component<AppearanceSectionProps> = (props) => {
  return (
    <>
      <Show when={branding().allowPersonalOverrides}>
        <PersonalAppearance saveAppearance={props.saveAppearance} />
      </Show>

      {/* Dashboard tips */}
      <section class="settings-section">
        <div class="setting-row setting-row--clickable" onClick={(e) => {
          if (!(e.target as HTMLElement).closest('.toggle, label')) props.toggleTips();
        }}>
          <label class="type-label" for="settings-show-tips">Show tips on dashboard</label>
          <button
            type="button"
            id="settings-show-tips"
            class={`toggle ${props.showTips() ? 'toggle-on' : ''}`}
            onClick={props.toggleTips}
            disabled={props.tipsBusy()}
            role="switch"
            aria-checked={props.showTips() ? 'true' : 'false'}
            aria-describedby="settings-show-tips-hint"
            data-testid="settings-show-tips-toggle"
          >
            <span class="toggle-thumb" />
          </button>
        </div>
        <div class="setting-row setting-row--column-gap">
          <span class="settings-hint type-hint" id="settings-show-tips-hint">
            Show the tip strip and guides on Dashboard cards and browsers.
          </span>
          <Show when={props.tipsError()}><span class="settings-error" role="alert">Could not save dashboard tips. Try again.</span></Show>
        </div>
      </section>

      <Show when={props.splashCursorPreference} keyed>{preference => (
        <section class="settings-section">
          <div class="setting-row setting-row--clickable" onClick={(e) => {
            if (!(e.target as HTMLElement).closest('.toggle, label')) preference.setEnabled(!preference.enabled());
          }}>
            <label class="type-label" for="settings-splash-cursor">Show pointer splash animation</label>
            <button
              type="button"
              id="settings-splash-cursor"
              class={`toggle ${preference.enabled() ? 'toggle-on' : ''}`}
              onClick={() => preference.setEnabled(!preference.enabled())}
              role="switch"
              aria-checked={preference.enabled() ? 'true' : 'false'}
              aria-describedby="settings-splash-cursor-hint"
            >
              <span class="toggle-thumb" />
            </button>
          </div>
          <div class="setting-row setting-row--column-gap">
            <span class="settings-hint type-hint" id="settings-splash-cursor-hint">
              Show the splash animation when you move or click the pointer. When disabled, the background stays still.
            </span>
          </div>
        </section>
      )}</Show>

      <section class="settings-section">
        <div class="setting-row setting-row--clickable" onClick={(e) => {
          if (!(e.target as HTMLElement).closest('.toggle, label')) props.updateSetting('fullScreenSessions', !props.fullScreenSessions());
        }}>
          <label class="type-label" for="settings-full-screen">Full-screen sessions</label>
          <button type="button" id="settings-full-screen" role="switch"
            class={`toggle ${props.fullScreenSessions() ? 'toggle-on' : ''}`}
            aria-checked={props.fullScreenSessions() ? 'true' : 'false'} aria-describedby="settings-full-screen-hint"
            onClick={() => props.updateSetting('fullScreenSessions', !props.fullScreenSessions())}>
            <span class="toggle-thumb" />
          </button>
        </div>
        <div class="setting-row setting-row--column-gap">
          <span class="settings-hint type-hint" id="settings-full-screen-hint">
            Use the full window for Vibe and Code on tablets and desktops.
          </span>
        </div>
      </section>

      <section class="settings-section">
        <div class="setting-row setting-row--clickable" onClick={(e) => {
          if (!(e.target as HTMLElement).closest('.toggle, label')) props.updateSetting('showButtonLabels', !props.showButtonLabels());
        }}>
          <label class="type-label" for="settings-button-labels">Show button labels</label>
          <button
            type="button"
            id="settings-button-labels"
            class={`toggle ${props.showButtonLabels() ? 'toggle-on' : ''}`}
            onClick={() => props.updateSetting('showButtonLabels', !props.showButtonLabels())}
            role="switch"
            aria-checked={props.showButtonLabels() ? 'true' : 'false'}
            aria-describedby="settings-button-labels-hint"
            data-testid="settings-button-labels-toggle"
          >
            <span class="toggle-thumb" />
          </button>
        </div>
        <div class="setting-row setting-row--column-gap">
          <span class="settings-hint type-hint" id="settings-button-labels-hint">
            Show labels briefly when you open or return to Vibe, or open the on-screen keyboard in Terminal or Vibe.
          </span>
        </div>
      </section>

      {/* Samsung -- Samsung only */}
      <Show when={isSamsungBrowser}>
        <section class="settings-section">
          <div class="setting-row setting-row--clickable" onClick={(e) => {
            if (!(e.target as HTMLElement).closest('.toggle, label')) props.updateSetting('samsungAddressBarTop', !props.samsungAddressBarTop());
          }}>
            <label class="type-label" for="settings-samsung-bar-top">Alternative layout</label>
            <button
              type="button"
              id="settings-samsung-bar-top"
              class={`toggle ${props.samsungAddressBarTop() ? 'toggle-on' : ''}`}
              onClick={() => props.updateSetting('samsungAddressBarTop', !props.samsungAddressBarTop())}
              role="switch"
              aria-checked={props.samsungAddressBarTop() ? 'true' : 'false'}
              data-testid="settings-samsung-bar-top-toggle"
            >
              <span class="toggle-thumb" />
            </button>
          </div>
          <div class="setting-row setting-row--column-gap">
            <span class="settings-hint type-hint">
              Enable if floating buttons appear in the wrong position. Adjusts layout for alternative browser configurations.
            </span>
          </div>
        </section>
      </Show>
    </>
  );
};

export default AppearanceSection;
