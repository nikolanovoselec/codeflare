import { Component, Show, createSignal, createUniqueId } from 'solid-js';
import { Portal } from '@solidjs/web';
import { mdiSourceBranch } from '@mdi/js';
import Icon from '../Icon';
import type { GithubRepo } from '../../api/github';
import ClonePicker from './ClonePicker';
import { formatSize } from '../../lib/format';

interface RepoRowProps {
  repo: GithubRepo;
  dialogEpoch?: number;
}

const RepoRow: Component<RepoRowProps> = (props) => {
  const [openedAt, setOpenedAt] = createSignal<number>();
  const epoch = () => props.dialogEpoch ?? 0;
  const pickerOpen = () => openedAt() === epoch();
  let cloneButton: HTMLButtonElement | undefined;
  const visibilityId = createUniqueId();
  const sizeId = createUniqueId();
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
      <a
        class="github-repo-name"
        data-tour="repo-link" data-testid="github-repo-link"
        href={`https://github.com/${props.repo.full_name}`}
        target="_blank"
        rel="noopener noreferrer"
        title={props.repo.full_name}
        aria-label={props.repo.full_name}
      ><bdi dir="ltr">{props.repo.name}</bdi></a>
      <button
        type="button"
        ref={cloneButton}
        class="github-repo-clone-btn"
        data-tour="clone" data-testid="github-repo-clone-btn"
        data-repo={props.repo.full_name}
        data-branch={props.repo.default_branch}
        aria-label={`Clone ${props.repo.full_name}`}
        aria-describedby={size() ? `${visibilityId} ${sizeId}` : visibilityId}
        title="Clone into a session"
        aria-haspopup="dialog"
        aria-expanded={pickerOpen() ? 'true' : 'false'}
        onClick={() => setOpenedAt(pickerOpen() ? undefined : epoch())}
      >
        <span id={visibilityId} data-visibility={visibility()}>{visibility()}</span>
        <Show when={size()}>{label => (
          <>
            <span aria-hidden="true">|</span>
            <span id={sizeId} class="github-repo-size" title="Repository size reported by GitHub">{label()}</span>
          </>
        )}</Show>
      </button>
      <Show when={pickerOpen()}>
        <Portal>
          <ClonePicker repo={props.repo} anchorRef={cloneButton} onClose={() => setOpenedAt(undefined)} />
        </Portal>
      </Show>
    </div>
  );
};

export default RepoRow;
