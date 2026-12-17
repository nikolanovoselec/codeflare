import { Component, Accessor, Show } from 'solid-js';
import { branding } from '../../lib/brand';
import { mdiPaletteOutline } from '@mdi/js';
import Icon from '../Icon';
import Button from '../ui/Button';
import { applyAccentColor, isValidHex } from '../../lib/settings';
import type { Settings } from '../../lib/settings';
import { isTouchDevice, isSamsungBrowser } from '../../lib/mobile';

const DEFAULT_ACCENT_HEX = '#00BAFF';

export interface SplashCursorPreference {
  enabled: Accessor<boolean>;
  setEnabled: (enabled: boolean) => void;
}

interface AppearanceSectionProps {
  splashCursorPreference?: SplashCursorPreference;
  accentHexInput: Accessor<string>;
  setAccentHexInput: (value: string) => void;
  showTips: Accessor<boolean>;
  toggleTips: () => void;
  tipsBusy: Accessor<boolean>;
  tipsError: Accessor<boolean>;
  showButtonLabels: Accessor<boolean>;
  samsungAddressBarTop: Accessor<boolean>;
  updateSetting: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

const AppearanceSection: Component<AppearanceSectionProps> = (props) => {
  return (
    <>
      <Show when={!branding().accentColor}>
        <section class="settings-section">
          <div class="settings-section-header">
            <Icon path={mdiPaletteOutline} size={16} />
            <h3 class="settings-section-title type-section-header"><label for="settings-accent">Accent color</label></h3>
          </div>
          <div class="accent-color-row">
            <span
              class="accent-color-swatch"
              style={{
                background: props.accentHexInput() && isValidHex(props.accentHexInput())
                  ? (props.accentHexInput().startsWith('#') ? props.accentHexInput() : `#${props.accentHexInput()}`)
                  : DEFAULT_ACCENT_HEX,
              }}
              data-testid="accent-color-swatch"
            />
            <input
              type="text"
              class="accent-color-input"
              id="settings-accent"
              value={props.accentHexInput()}
              placeholder={DEFAULT_ACCENT_HEX}
              maxLength={7}
              autocomplete="off"
              autocorrect="off"
              autocapitalize="off"
              spellcheck={false}
              onInput={(e) => {
                const val = e.currentTarget.value;
                props.setAccentHexInput(val);
                if (isValidHex(val)) {
                  const normalized = val.startsWith('#') ? val : `#${val}`;
                  applyAccentColor(normalized);
                  props.updateSetting('accentColor', normalized);
                }
              }}
              data-testid="accent-color-input"
            />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                props.setAccentHexInput('');
                applyAccentColor('');
                // Empty string is an explicit reset value: applyAccentColor treats
                // it as invalid-hex and clears the CSS vars, and unlike `undefined`
                // it survives JSON.stringify so the reset persists to localStorage.
                props.updateSetting('accentColor', '');
              }}
              data-testid="accent-color-reset"
            >
              Reset
            </Button>
          </div>
          <a
            class="accent-color-link"
            href="https://htmlcolorcodes.com/color-picker/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Find colors at htmlcolorcodes.com
          </a>
        </section>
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
            aria-checked={props.showTips()}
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
              aria-checked={preference.enabled()}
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

      {/* Button Labels -- mobile only */}
      <Show when={isTouchDevice()}>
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
              aria-checked={props.showButtonLabels()}
              data-testid="settings-button-labels-toggle"
            >
              <span class="toggle-thumb" />
            </button>
          </div>
          <div class="setting-row setting-row--column-gap">
            <span class="settings-hint type-hint">
              Briefly show text labels next to floating terminal buttons when the keyboard opens.
            </span>
          </div>
        </section>
      </Show>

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
              aria-checked={props.samsungAddressBarTop()}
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
