import type { Component } from 'solid-js';

const messages = {
  sessions: 'Open or resume a session. Use its menu for more actions.',
  latest: 'Select a name for GitHub or the timestamp to clone.',
  usage: 'Check file and folder counts and how much space they use.',
  github: 'Select visibility or size to clone into a new or running session.',
  connect: 'Connect GitHub to browse and clone repositories.',
  storage: 'Open a folder. See file counts and sizes on the right.',
};

const DashboardGuide: Component<{ topic: keyof typeof messages }> = props => (
  <div class="dashboard-guide">{messages[props.topic]}</div>
);

export default DashboardGuide;
