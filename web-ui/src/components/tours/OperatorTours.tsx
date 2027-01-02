import { createContext, onSettled, Show, untrack, useContext, type ParentComponent } from 'solid-js';
import { mdiCompassOutline } from '@mdi/js';
import { createGuidedTours } from '../../lib/guided-tours/controller';
import { operatorView } from '../../lib/guided-tours/targets';
import Icon from '../Icon';
import GuidedTourHost from './GuidedTourHost';

export const OperatorTourContext = createContext<ReturnType<typeof createGuidedTours> | null>(null);

// /operators lives outside Layout. Mount only inside its authenticated route,
// using the same account preferences, typed progress and spotlight as /app.
export const OperatorManagementTours: ParentComponent<{ owner: string; isAdmin: boolean; canUse?: boolean }> = props => {
  const tours = createGuidedTours(() => props.owner, () => ({
    demo: false, pi: false, github: false, vscode: false, operators: props.canUse === true,
    operatorManagement: props.isAdmin ? 'admin' : 'manager',
  }));
  return <OperatorTourContext value={tours}>
    <GuidedTourHost tours={tours} surface="operator-management" />
    {props.children}
  </OperatorTourContext>;
};

export function OperatorTourButton(props: { dropdown?: boolean; disabled?: boolean }) {
  const tours = useContext(OperatorTourContext);
  if (!tours) return null;
  onSettled(() => {
    if (!untrack(() => props.dropdown)) return;
    tours.setOperatorOpen(true);
    return () => { tours.setOperatorOpen(false); };
  });
  const restart = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    if (tours.error()) { tours.retry(); return; }
    const view = operatorView();
    // A queued Settings request resumes. A local replay starts at the first
    // available control, without changing progress until the host enters it.
    if (!view) return;
    // Touch browsers need not focus a tapped button. Give the nonmodal
    // spotlight a stable return target without scrolling or opening a field.
    event.currentTarget.focus({ preventScroll: true });
    tours.restart(view.id);
  };
  return <button type="button" class="operator-tour-button admin-secondary-button" disabled={props.disabled || (!tours.ready() && !tours.error())}
    aria-label={tours.error() ? 'Retry tour' : 'Tour this view'} title={tours.error() ?? 'Start this view’s guided tour from the beginning'} onClick={restart}>
    <Icon path={mdiCompassOutline} size={18} aria-hidden="true" />
    <Show when={tours.error()} fallback="Tour">Retry tour</Show>
  </button>;
}
