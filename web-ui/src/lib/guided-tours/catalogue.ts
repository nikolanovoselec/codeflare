import type { tourIds } from '../../../../src/lib/guided-tours';

export type TourId = typeof tourIds[number];
export type Capabilities = { demo: boolean; pi: boolean; github: boolean; vscode: boolean };
export type Step = {
  id: string;
  target: string;
  title: string;
  body: string;
  when?: (caps: Capabilities) => boolean;
};
type Tour = { name: string; hint: string; steps: Step[]; when?: Step['when'] };
const pi = (caps: Capabilities) => caps.pi;
const login = (target: string): Step => ({
  id: 'provider', target, title: 'Connect your AI provider',
  body: 'Type /login in the prompt and send it. Choose your provider, then sign in with your subscription or add an API key in the sign-in flow. Already connected? Select Next.',
  when: caps => caps.demo && caps.pi,
});
const sessions: Step = { id: 'sessions', target: 'switcher', title: 'Switch sessions',
  body: 'Open the session switcher to move between running workspaces without stopping the one you’re in.' };
const mode: Step = { id: 'mode', target: 'mode', title: 'Change how you work',
  body: 'Vibe Mode and Code Mode share your conversation, tools and safeguards. Switch between chat and the terminal as your work changes.', when: pi };

// IDs, not array positions or translated strings, are saved on the account.
// Each target names a data-tour control or an embedded control in targets.ts.
export const catalogue: Record<TourId, Tour> = {
  dashboard: {
    name: 'Dashboard', hint: 'Return to the dashboard.', steps: [
      { id: 'home', target: 'dashboard-home', title: 'Your dashboard', body: 'Start work here, check your storage and come back to the sessions you’ve already created.' },
      { ...mode, title: 'Choose how you work', body: 'Choose Vibe Mode to work in chat or Code Mode to use the terminal. Your choice applies to new sessions.' },
      { id: 'create', target: 'dashboard-create', title: 'Start a session', body: 'New Session gives you an isolated Linux workspace. You can run several sessions in parallel.' },
      { id: 'recent', target: 'recent', title: 'Pick up where you left off', body: 'Select a session to open or resume it. Use its menu to rename or stop it.' },
      { id: 'settings', target: 'dashboard-settings', title: 'Make it yours', body: 'Open Settings to manage your connections, change session defaults or replay a guided tour.' },
    ],
  },
  vibe: {
    name: 'Vibe Mode', hint: 'Open a Vibe Mode session.', when: pi, steps: [
      login('prompt'),
      { id: 'prompt', target: 'prompt', title: 'Ask Codeflare', body: 'Describe the outcome you want. For example, “Check the latest changes and tell me what still needs attention.”' },
      { id: 'model', target: 'model', title: 'Choose your model', body: 'Select an available model. For models that support it, you can also adjust reasoning effort.' },
      { id: 'history', target: 'history', title: 'Follow the work', body: 'Review replies and tool activity here. You can ask a follow-up without repeating the context.' },
      { id: 'tasks', target: 'tasks', title: 'Track progress', body: 'Open Tasks & Graphs to see what’s underway, what’s finished and what’s waiting on other work.' },
      sessions, mode,
    ],
  },
  code: {
    name: 'Code Mode', hint: 'Open a terminal session.', steps: [
      login('terminal'),
      { id: 'terminal', target: 'terminal', title: 'Your cloud terminal', body: 'Work directly in your Linux session. Use the prompt to talk to your agent or run commands in a shell.' },
      { id: 'tabs', target: 'terminals', title: 'Work in parallel', body: 'Switch between terminals here. Add a terminal to run a command alongside your agent.' },
      { id: 'files', target: 'storage', title: 'Browse your files', body: 'Open Storage Browser to find and manage files without leaving your session.' },
      { id: 'editor', target: 'editor', title: 'Open VS Code', body: 'Open the full editor in a browser tab. Your workspace files are already there.', when: caps => caps.vscode },
      mode,
    ],
  },
  tasks: {
    name: 'Tasks & Graphs', hint: 'Open Tasks & Graphs in Vibe Mode.', when: pi, steps: [
      { id: 'summary', target: 'task-summary', title: 'Follow your tasks', body: 'Check how many tasks are open and how many are done. Ask Codeflare to break a request into tasks to get started.' },
      { id: 'status', target: 'task-list', title: 'See what’s blocked', body: 'Each task shows its status. “Waiting for” points to the tasks that need to finish first.' },
      { id: 'graph', target: 'task-summary', title: 'See the bigger picture', body: 'Ask Codeflare to “Show the execution graph” to see dependencies and which tasks can run together.' },
      { id: 'new', target: 'task-new', title: 'Add work', body: 'New Task starts a draft. Describe what you want, review it and send when you’re ready.' },
    ],
  },
  storage: {
    name: 'Storage Browser', hint: 'Open Storage in a session or use the Code Mode dashboard.', steps: [
      { id: 'path', target: 'storage-path', title: 'Find your files', body: 'Open a folder to see its contents. Use the path to return to a parent folder or the root.' },
      { id: 'hidden', target: 'storage-hidden', title: 'Show hidden files', body: 'Include dotfiles when you need to inspect configuration that’s normally out of sight.' },
      { id: 'sync', target: 'storage-sync', title: 'Sync your work', body: 'Use Sync now to bring changes from running sessions into storage before browsing them.' },
    ],
  },
  github: {
    name: 'GitHub Browser', hint: 'Visit GitHub Browser on the Code Mode dashboard.', when: caps => caps.github, steps: [
      { id: 'repos', target: 'repos', title: 'Your repositories', body: 'Browse the repositories available to your connected GitHub account.' },
      { id: 'connect', target: 'github-connect', title: 'Connect GitHub', body: 'Sign in to browse your repositories. Use the connection controls here in GitHub Browser to manage access.' },
      { id: 'search', target: 'repo-search', title: 'Find a repository', body: 'Search by name to narrow the repository list.' },
      { id: 'clone', target: 'clone', title: 'Bring a project into a session', body: 'Select the size or visibility label to choose where to clone. Select the repository name to open it on GitHub.' },
    ],
  },
  switcher: {
    name: 'Session Switcher', hint: 'Open the session switcher in a session.', steps: [
      { id: 'list', target: 'switcher-title', title: 'Your sessions', body: 'Choose another session to switch workspaces. Your running sessions keep working in the background.' },
      { id: 'actions', target: 'session-actions', title: 'Manage a session', body: 'Open the session menu to see the actions available for its current state.' },
      { id: 'new', target: 'switcher-new', title: 'Start another session', body: 'Create a new workspace here without going back to the dashboard.' },
    ],
  },
  vscode: {
    name: 'VS Code', hint: 'Open VS Code, then return to Codeflare.', when: caps => caps.vscode, steps: [
      { id: 'workspace', target: 'editor-launch', title: 'Your editor opens in a new tab', body: 'Edit the same files in VS Code. Use the Explorer to browse your project and Terminal → New Terminal to run commands.' },
      { id: 'return', target: 'editor-launch', title: 'Return to your workspace', body: 'Switch back to Codeflare to manage the session. You can reopen the editor from here without starting another session.' },
    ],
  },
  settings: {
    name: 'Settings', hint: 'Explore the Settings panel.', steps: [
      { id: 'appearance', target: 'settings-appearance', title: 'Adjust your display', body: 'Personalize the interface and decide whether to show tips on the dashboard.' },
      { id: 'session', target: 'settings-session', title: 'Session defaults', body: 'Choose how new sessions start and when idle sessions pause.' },
      { id: 'connections', target: 'settings-deploy', title: 'Manage connections', body: 'Check which accounts are connected and manage the access you’ve granted.' },
      { id: 'tours', target: 'settings-tours', title: 'Replay a tour', body: 'Start any available tour, revisit Guided Setup or turn automatic tours off.' },
    ],
  },
};
