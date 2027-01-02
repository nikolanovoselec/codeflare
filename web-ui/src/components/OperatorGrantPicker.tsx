import { For, Show, createMemo, createSignal, createUniqueId, type Component } from 'solid-js';
import { mdiCheck, mdiClose, mdiMagnify } from '@mdi/js';
import type { ManagementChoices, ManagementGrant } from '../api/operator-management';
import Icon from './Icon';

type Identity = string | ManagementGrant['groups'][number];
const key = (item: Identity) => typeof item === 'string' ? item : JSON.stringify([item.issuer, item.id]);
const label = (item: Identity) => typeof item === 'string' ? item : `${item.id} (${item.issuer})`;

/** Only options from the current directory can be added. Saved selections may outlive that directory. */
const OperatorGrantPicker: Component<{
  value: ManagementGrant; choices?: ManagementChoices; onChange: (grant: ManagementGrant) => void;
}> = props => {
  const id = createUniqueId();
  const [query, setQuery] = createSignal('');
  const [open, setOpen] = createSignal(false);
  const [active, setActive] = createSignal(-1);
  let input!: HTMLInputElement;
  const groups = () => props.choices?.allowGroups !== false;
  const prompt = () => groups() ? 'Search users or groups' : 'Search users';
  const directory = createMemo(() => [...(props.choices?.users ?? []), ...(groups() ? props.choices?.groups ?? [] : [])]);
  const listed = createMemo(() => new Set(directory().map(key)));
  const selectionLabel = (item: Identity) => !props.choices || listed().has(key(item)) ? label(item)
    : `${label(item)} · not listed in this session, retained until removed`;
  const selected = createMemo(() => [...props.value.users, ...props.value.groups]);
  const selectedKeys = createMemo(() => new Set(selected().map(key)));
  const matches = createMemo(() => {
    const term = query().trim().toLowerCase();
    return term ? directory().filter(item => label(item).toLowerCase().includes(term)) : directory();
  });
  const close = () => { setOpen(false); setActive(-1); setQuery(''); };
  const optionId = (index: number) => `${id}-option-${index}`;
  function toggle(item: Identity) {
    if (input.matches(':disabled')) return;
    const remove = selectedKeys().has(key(item));
    if (!remove && !listed().has(key(item))) return;
    const { users, groups } = props.value;
    if (typeof item === 'string') {
      props.onChange({ users: remove ? users.filter(user => user !== item) : [...users, item], groups });
    } else {
      props.onChange({ users, groups: remove ? groups.filter(group => key(group) !== key(item)) : [...groups, item] });
    }
    input.focus();
    close();
  }
  function navigate(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault(); // Searching never submits the surrounding policy form.
      const item = matches()[active()];
      if (open() && item !== undefined) toggle(item);
    } else if (event.key === 'Escape' && open()) {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      const count = matches().length;
      if (!count) return;
      const next = event.key === 'ArrowDown' ? (active() + 1) % count : (active() <= 0 ? count : active()) - 1;
      setActive(next);
      queueMicrotask(() => document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' }));
    }
  }
  return <div class="operator-grant-picker">
    <span id={`${id}-count`} class="admin-help-text" aria-live="polite" aria-atomic="true">{selected().length} selected</span>
    <Show when={selected().length}><div class="operator-grant-chips"><For each={selected()}>{item =>
      <button type="button" disabled={!props.choices} aria-label={`Remove ${selectionLabel(item)}`} onClick={() => toggle(item)}>
        <span>{selectionLabel(item)}</span>
        <Icon path={mdiClose} size={18} aria-hidden="true" />
      </button>
    }</For></div></Show>
    <div class="admin-form-field operator-grant-search">
      <Icon path={mdiMagnify} size={18} aria-hidden="true" />
      <input ref={input} type="text" role="combobox" autocomplete="off" spellcheck={false} aria-label={prompt()} placeholder={prompt()}
        disabled={!props.choices} aria-describedby={`${id}-count`} aria-expanded={open() ? 'true' : 'false'} aria-controls={open() ? id : undefined} aria-autocomplete="list"
        aria-activedescendant={open() && matches()[active()] !== undefined ? optionId(active()) : undefined}
        value={query()} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={close} onKeyDown={navigate}
        onInput={event => { setQuery(event.currentTarget.value); setActive(-1); setOpen(true); }} />
    </div>
    <Show when={open()}>
      <ul role="listbox" aria-label={prompt()} aria-multiselectable="true" id={id}>
        <For each={matches()}>{(item, index) => {
          const checked = () => selectedKeys().has(key(item));
          return <li id={optionId(index())} role="option" aria-selected={checked() ? 'true' : 'false'} data-active={index() === active() ? 'true' : undefined}
            onMouseDown={event => event.preventDefault()} onClick={() => toggle(item)}>
            <span>{label(item)}</span><Show when={checked()}><Icon path={mdiCheck} size={18} aria-hidden="true" /></Show>
          </li>;
        }}</For>
      </ul>
      <Show when={!matches().length}><p role="status" class="admin-help-text">No matching {groups() ? 'users or groups' : 'users'}.</p></Show>
    </Show>
  </div>;
};

export default OperatorGrantPicker;
