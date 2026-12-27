import { Component, For, Show, createEffect } from 'solid-js';
import { storageStore } from '../../stores/storage';
import { getSpecialFolder } from '../../lib/special-folders';
import Icon from '../Icon';
import { mdiChevronRight, mdiArrowUp } from '@mdi/js';

const getBreadcrumbName = (path: string): string => {
  const parts = path.split('/').filter(Boolean);
  const name = parts[parts.length - 1] || 'root';
  return getSpecialFolder(path)?.label ?? name;
};

interface StorageBreadcrumbsProps {
  currentPrefix: string;
  standalone?: boolean;
}

const StorageBreadcrumbs: Component<StorageBreadcrumbsProps> = (props) => {
  let rail!: HTMLElement;
  createEffect(() => props.currentPrefix, prefix => {
    if (!prefix) return;
    const frame = requestAnimationFrame(() => {
      const end = rail.scrollWidth - rail.clientWidth;
      if (end > 0) rail.scrollTo({ left: end, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  });
  return (
    <>
      <Show when={props.currentPrefix !== ''}>
        <button
          type="button"
          class="storage-icon-btn"
          data-tour="storage-up" data-testid="storage-up-btn"
          title="Go up"
          onClick={() => storageStore.navigateUp()}
        >
          <Icon path={mdiArrowUp} size={16} />
        </button>
      </Show>
      <nav ref={rail} class="storage-breadcrumbs" aria-label="Storage path" data-tour={!props.standalone || props.currentPrefix ? 'storage-path' : undefined} data-testid="storage-breadcrumbs">
        <Show when={!props.standalone}>
          <button type="button" class="breadcrumb-item breadcrumb-home" title="Storage home"
            aria-current={props.currentPrefix === '' ? 'location' : undefined}
            onClick={() => storageStore.navigateTo('')}>~/</button>
        </Show>
        <For each={storageStore.breadcrumbs}>
          {(crumb, index) => (
            <>
              <Show when={index() > 0}>
                <Icon path={mdiChevronRight} size={14} class="breadcrumb-separator" />
              </Show>
              <button
                type="button"
                class="breadcrumb-item"
                data-testid={`breadcrumb-${index()}`}
                aria-current={crumb === props.currentPrefix ? 'location' : undefined}
                title={crumb === props.currentPrefix ? props.currentPrefix : undefined}
                onClick={() => storageStore.navigateTo(crumb)}
              >
                {getBreadcrumbName(crumb)}
              </button>
            </>
          )}
        </For>
      </nav>
    </>
  );
};

export default StorageBreadcrumbs;
