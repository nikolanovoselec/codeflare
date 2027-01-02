import { Show, type Component } from 'solid-js';
import type { getInstallationActivityPreview } from '../api/operator-management';
import OperatorApplicationFields from './OperatorApplicationFields';

type Preview = Awaited<ReturnType<typeof getInstallationActivityPreview>>;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** A matching optional input duplicates the saved selector, not a second repository grant. */
export function invocationReview(preview?: Preview) {
  if (preview?.application?.controlVersion !== 1) return;
  const schema: Record<string, unknown> = preview.inputSchema ?? {};
  const pointer = preview.application.githubWriteRepositoriesPath;
  if (!pointer) return { schema };
  const repository = preview.configuredRepository;
  const key = pointer.slice(pointer.lastIndexOf('/') + 1).replace(/~1/g, '/').replace(/~0/g, '~');
  const fields = schema.properties;
  const field = record(fields) ? fields[key] : undefined;
  if (!record(fields) || !record(field) || field.type !== 'string'
    || Array.isArray(schema.required) && schema.required.includes(key)) return { schema, repository };
  if (!repository) return;
  const { [key]: _duplicate, ...properties } = fields;
  return { schema: { ...schema, properties }, repository };
}

const OperatorInvocationFields: Component<{
  review: NonNullable<ReturnType<typeof invocationReview>>;
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  disabled?: boolean;
}> = props => <>
  <Show when={props.review.repository}>{target => <p>Saved repository: <strong>{target()}</strong></p>}</Show>
  <OperatorApplicationFields schema={props.review.schema} value={props.value} onChange={props.onChange} disabled={props.disabled} />
</>;

export default OperatorInvocationFields;
