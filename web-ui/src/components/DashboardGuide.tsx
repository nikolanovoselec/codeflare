import type { Component } from 'solid-js';

// Explicit breaks keep short guides on two lines even on wide cards.
const messages = {
  sessions: 'Open or resume a session.\nUse its menu for options.',
  latest: 'Open a repo by name.\nUse its timestamp to clone.',
  usage: 'Check file and folder counts\nand how much space they use.',
  github: 'Select visibility or size\nto clone into a session.',
  connect: 'Connect GitHub to browse\nand clone repositories.',
  storage: 'Open a folder to see\nfile counts and sizes.',
};

const DashboardGuide: Component<{ topic: keyof typeof messages }> = props => (
  <div class="dashboard-guide">{messages[props.topic]}</div>
);

export default DashboardGuide;
