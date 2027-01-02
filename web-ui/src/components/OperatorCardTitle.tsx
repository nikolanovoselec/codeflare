import type { Component } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { mdiChartTimelineVariant, mdiFolderZipOutline, mdiSourceBranch, mdiSourcePull, mdiTagOutline } from '@mdi/js';
import Icon from './Icon';
import '../styles/operator-card.css';

// Use only verified metadata to distinguish roles. A run need not disclose its profile.
const marks = { dispatcher: mdiSourceBranch, conductor: mdiSourcePull, release: mdiTagOutline,
  local: mdiFolderZipOutline, run: mdiChartTimelineVariant };
export const OperatorMark: Component<{ kind: keyof typeof marks }> = props =>
  <span class="operator-card-mark" data-profile={props.kind} aria-hidden="true"><Icon path={marks[props.kind]} size={21} /></span>;

const OperatorCardTitle: Component<{ name: string; profile: 'dispatcher' | 'conductor'; children: JSX.Element }> = props =>
  <header class="operator-card-title">
    <OperatorMark kind={props.profile} />
    <div><h3><strong>{props.name}</strong></h3><small>{props.children}</small></div>
  </header>;

export default OperatorCardTitle;
