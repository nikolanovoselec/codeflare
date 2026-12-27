import { mdiChevronDown, mdiFormatLetterCase, mdiFormatSize, mdiPaletteOutline } from '@mdi/js';
import { brandFonts, uiScales, type BrandFont, type UiScale } from '../../../src/lib/brand-fonts';
import { brandColorPattern } from '../api/branding';
import Icon from './Icon';
import './AppearanceFields.css';

interface AppearanceFieldsProps {
  id: 'branding' | 'settings';
  color: string;
  font: BrandFont;
  scale: UiScale;
  onColor: (value: string) => void;
  onFont: (value: BrandFont) => void;
  onScale: (value: UiScale) => void;
  onCommitColor?: (value: string) => void;
}

export default function AppearanceFields(props: AppearanceFieldsProps) {
  const invalid = () => !brandColorPattern.test(props.color) && (props.id === 'settings' || props.color !== '');
  return <div class="appearance-fields">
    <div class="appearance-field appearance-color">
      <label for={`${props.id}-color`}><Icon path={mdiPaletteOutline} size={18} aria-hidden="true" />Accent color</label>
      <div class="appearance-input">
        <input type="color" aria-label="Choose accent color" value={invalid() || !props.color ? '#00BAFF' : props.color}
          onInput={event => props.onColor(event.currentTarget.value.toUpperCase())} onChange={event => props.onCommitColor?.(event.currentTarget.value.toUpperCase())} />
        <input type="text" id={`${props.id}-color`} value={props.color} placeholder="#00BAFF" spellcheck="false"
          autocomplete="off" aria-invalid={invalid() ? 'true' : 'false'} aria-describedby={`${props.id}-color-help`}
          onInput={event => {
            const value = event.currentTarget.value;
            props.onColor(value);
            if (brandColorPattern.test(value)) props.onCommitColor?.(value);
          }} />
      </div>
      <span class="appearance-help" id={`${props.id}-color-help`}>Use #RRGGBB (default #00BAFF) for the accent and background tint.</span>
    </div>
    <div class="appearance-field">
      <label for={`${props.id}-font`}><Icon path={mdiFormatLetterCase} size={18} aria-hidden="true" />Font</label>
      <div class="appearance-input">
        <select id={`${props.id}-font`} value={props.font} aria-describedby={`${props.id}-font-help`}
          onChange={event => props.onFont(event.currentTarget.value as BrandFont)}>
          <optgroup label="Monospace">
            {brandFonts.monospace.map(([id, label]) => <option value={id}>{id ? label : 'JetBrains Mono'}</option>)}
          </optgroup>
          <optgroup label="Proportional">
            {brandFonts.proportional.map(([id, label]) => <option value={id}>{label}</option>)}
          </optgroup>
        </select>
        <Icon path={mdiChevronDown} size={18} aria-hidden="true" />
      </div>
      <span class="appearance-help" id={`${props.id}-font-help`}>Terminal uses the selected monospace font or JetBrains Mono for proportional fonts.</span>
    </div>
    <div class="appearance-field">
      <label for={`${props.id}-scale`}><Icon path={mdiFormatSize} size={18} aria-hidden="true" />UI scale</label>
      <div class="appearance-input">
        <select id={`${props.id}-scale`} value={String(props.scale)} onChange={event => {
          const scale = uiScales.find(value => String(value) === event.currentTarget.value);
          if (scale) props.onScale(scale);
        }}>
          {uiScales.map(value => <option value={String(value)}>{value}%</option>)}
        </select>
        <Icon path={mdiChevronDown} size={18} aria-hidden="true" />
      </div>
    </div>
  </div>;
}
