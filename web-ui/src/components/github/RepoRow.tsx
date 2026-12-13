import { Component, Show, createSignal } from 'solid-js';
import { Portal } from 'solid-js/web';
import { mdiSourceBranch, mdiSourcePull } from '@mdi/js';
import Icon from '../Icon';
import type { GithubRepo } from '../../api/github';
import ClonePicker from './ClonePicker';
import { formatRepoAge, formatSize } from '../../lib/format';

interface RepoRowProps {
  repo: GithubRepo;
  dialogEpoch?: number;
}

const RepoRow: Component<RepoRowProps> = (props) => {
  const [openedAt, setOpenedAt] = createSignal<number>();
  const epoch = () => props.dialogEpoch ?? 0;
  const pickerOpen = () => openedAt() === epoch();
  let cloneButton: HTMLButtonElement | undefined;
  const visibility = () => props.repo.visibility || (props.repo.private ? 'private' : 'public');
  const size = () => props.repo.size === undefined ? undefined : formatSize(props.repo.size * 1024);

  return (
    <div
      class="github-repo-row"
      data-testid="github-repo-row"
      data-full-name={props.repo.full_name}
      data-private={props.repo.private ? 'true' : 'false'}
    >
      <Icon path={mdiSourceBranch} size={16} class="github-repo-icon" aria-hidden="true" />
      <div class="github-repo-main">
        <a
          class="github-repo-name"
          data-testid="github-repo-link"
          href={`https://github.com/${props.repo.full_name}`}
          target="_blank"
          rel="noopener noreferrer"
          title={props.repo.full_name}
          aria-label={props.repo.full_name}
        >{props.repo.name}</a>
        <span class="github-repo-updated">
          {visibility()} · <span title={props.repo.updated_at}>{formatRepoAge(props.repo.updated_at, 'browser')}</span>
        </span>
      </div>
      <div class="github-repo-actions">
        <Show when={size()}>{label => (
          <>
            <span title="Repository size reported by GitHub">{label()}</span>
            <span aria-hidden="true">|</span>
          </>
        )}</Show>
        <button
          type="button"
          ref={cloneButton}
          class="github-repo-clone-btn"
          data-testid="github-repo-clone-btn"
          data-repo={props.repo.full_name}
          data-branch={props.repo.default_branch}
          aria-label={`Clone ${props.repo.full_name}`}
          title="Clone into a session"
          aria-haspopup="dialog"
          aria-expanded={pickerOpen()}
          onClick={() => setOpenedAt(pickerOpen() ? undefined : epoch())}
        >
          <Icon path={mdiSourcePull} size={16} aria-hidden="true" />
        </button>
      </div>
      <Show when={pickerOpen()}>
        <Portal>
          <ClonePicker repo={props.repo} anchorRef={cloneButton} onClose={() => setOpenedAt(undefined)} />
        </Portal>
      </Show>
    </div>
  );
};

export default RepoRow;
