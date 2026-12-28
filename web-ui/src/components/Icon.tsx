import { Component, omit } from 'solid-js';
import type { JSX } from '@solidjs/web';

interface IconProps extends JSX.SvgSVGAttributes<SVGSVGElement> {
  path: string;
  size?: number;
  class?: string;
  style?: JSX.CSSProperties;
}

// Icon component for MDI icons
// Usage: <Icon path={mdiPlay} size={20} />
const Icon: Component<IconProps> = (props) => {
  const others = omit(props, 'path', 'size', 'class', 'style');
  const size = () => props.size || 24;

  return (
    <svg
      viewBox="0 0 24 24"
      width={size()}
      height={size()}
      class={props.class}
      style={{
        fill: 'currentColor',
        display: 'block',
        ...props.style,
      }}
      {...others}
    >
      <path d={props.path} />
    </svg>
  );
};

export default Icon;
