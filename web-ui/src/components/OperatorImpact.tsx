import { Show } from 'solid-js';
import type { OperatorActivitySummary } from '../api/operator-activities';

export default function OperatorImpact(props: { counts: OperatorActivitySummary['resultSummary'] }) {
  return <Show when={props.counts}>{counts => <div class="operator-run-outcomes">
    <span>{counts().merged} merged</span>
    <Show when={counts().notMerged}><span>{counts().notMerged} not merged</span></Show>
    <Show when={counts().deferred}><span>{counts().deferred} deferred</span></Show>
    <Show when={counts().unknown}><span>{counts().unknown} unconfirmed</span></Show>
  </div>}</Show>;
}
