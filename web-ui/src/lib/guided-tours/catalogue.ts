import type { tourIds } from '../../../../src/lib/guided-tours';

export type TourId = typeof tourIds[number];
export type Capabilities = { demo: boolean; pi: boolean; github: boolean; vscode: boolean };
export type Step = {
  id: string;
  target: string;
  title: string;
  body: string;
  browser?: 'github' | 'storage';
  when?: (caps: Capabilities) => boolean;
};
type Tour = { name: string; hint: string; steps: Step[]; when?: Step['when'] };
const pi = (caps: Capabilities) => caps.pi;
const github = (caps: Capabilities) => caps.github;
const files: Step = { id: 'files', target: 'storage', title: 'Browse your files',
  body: 'Open Storage Browser to upload files, check synced changes or download a copy when downloads are allowed.' };
const editor: Step = { id: 'editor', target: 'editor', title: 'Open VS Code',
  body: 'Open the same workspace files in a full editor in a new browser tab. There’s nothing to install.', when: caps => caps.vscode };
const login = (target: string): Step => ({
  id: 'provider', target, title: 'Connect your AI provider',
  body: 'Type /login in the prompt and send it. Choose your provider, then sign in with your subscription or add an API key in the sign-in flow. Already connected? Select Next.',
  when: caps => caps.demo && caps.pi,
});
const sessions: Step = { id: 'sessions', target: 'switcher', title: 'Switch sessions',
  body: 'Open the session switcher to move between running workspaces without stopping the one you’re in.' };
const mode: Step = { id: 'mode', target: 'mode', title: 'Change how you work',
  body: 'Vibe Mode and Code Mode share your conversation, tools and safeguards. Switch between chat and the terminal as your work changes.', when: pi };

const githubActions: Step[] = [
  { id: 'connect', target: 'github-connect', title: 'Connect GitHub', body: 'Sign in to browse your repositories. Use the connection controls here in GitHub Browser to manage access.' },
  { id: 'search', target: 'repo-search', title: 'Find a repository', body: 'Search by name to narrow the repository list.' },
  { id: 'open', target: 'repo-link', title: 'View the source on GitHub', body: 'Select the repository name to open it in a new tab. This leaves your workspace unchanged.' },
  { id: 'clone', target: 'clone', title: 'Bring a project into a session', body: 'Select the visibility label or size to choose where to clone. Start a new session or pick a running one if available.' },
];
const sync: Step = { id: 'sync', target: 'storage-sync', title: 'Sync your work', body: 'Sync now asks all running sessions to sync with storage, then refreshes the listing.' };
const hidden: Step = { id: 'hidden', target: 'storage-hidden', title: 'Show hidden files', body: 'Include dotfiles when you need to inspect configuration that’s normally out of sight.' };
const storageSteps = (surface: 'dashboard' | 'standalone'): Step[] => [
  { id: 'path', target: 'storage-path', title: 'Find your files', body: 'Open a folder to see its contents. Use the path to return to a parent folder or the root.' },
  ...(surface === 'dashboard' ? [sync, hidden] : [hidden, sync]),
  { id: 'select', target: 'storage-select', title: 'Select several items', body: 'Turn on selection mode, then choose files and folders to manage together. Available actions depend on your permissions.' },
  { id: 'folder', target: 'storage-folder', title: 'Create a folder', body: 'Add a folder at the current path to organize files before uploading them.' },
  { id: 'upload', target: 'storage-upload', title: 'Upload from your device', body: 'Choose files from your device to add to the current folder. Check the path above before you upload.' },
  { id: 'refresh', target: 'storage-refresh', title: 'Refresh the listing', body: 'Reload this folder to see changes already in storage. Unlike Sync now, this doesn’t ask running sessions to sync.' },
];

// The same controls teach the same actions, but Dashboard progress belongs to
// its own tour. Prefix IDs so the browser clone step cannot collide with Latest.
const dashboardBrowser = (browser: 'github' | 'storage', steps: Step[]): Step[] =>
  steps.map(step => ({ ...step, browser, id: `${browser}-${step.id}` }));

// IDs, not array positions or translated strings, are saved on the account.
// Each target names a data-tour control or an embedded control in targets.ts.
export const catalogue: Record<TourId, Tour> = {
  dashboard: {
    name: 'Dashboard', hint: 'Return to the dashboard.', steps: [
      { id: 'home', target: 'dashboard-home', title: 'Your dashboard', body: 'Start work here, check your storage and come back to the sessions you’ve already created.' },
      { ...mode, title: 'Choose how you work', body: 'Choose Vibe Mode to work in chat or Code Mode to use the terminal. Your choice applies to new sessions.' },
      { id: 'profile', target: 'dashboard-profile', title: 'Revisit Guided Setup', body: 'Open your account menu to check Usage or return to Guided Setup for idle timeout and connection settings.' },
      { id: 'settings', target: 'dashboard-settings', title: 'Make it yours', body: 'Open Settings to manage your connections, change session defaults or replay a guided tour.' },
      { id: 'create', target: 'dashboard-create', title: 'Start a session', body: 'New Session gives you an isolated Linux workspace. You can run several sessions in parallel.' },
      { id: 'recent', target: 'recent', title: 'Pick up where you left off', body: 'Select a session to return to it. The status dot tells you whether it’s running. Stopped sessions can be resumed.' },
      { id: 'actions', target: 'dashboard-actions', title: 'Manage a session', body: 'Open the three-dot menu to rename a session or stop a running one. Switching sessions alone doesn’t stop them.' },
      { id: 'latest', target: 'dashboard-github', title: 'GitHub Latest', body: 'Connect GitHub once to see recent repositories here. Each name opens GitHub, and the time beside it is a shortcut to clone into a session.', when: github },
      { id: 'repository', target: 'latest-repo', title: 'View a repository', body: 'The name opens this repository in a new GitHub tab. Use it to check commits, issues or pull requests without starting a session.', when: github },
      { id: 'clone', target: 'latest-clone', title: 'Clone into a session', body: 'Select the last-changed time to clone this repository. Choose a new session or, if one is available, a running session.', when: github },
      { id: 'clone-new', target: 'latest-start', title: 'Start with this repository', body: 'Selecting the last-changed time starts a new Vibe Mode session and clones this repository into it. You don’t need to create a session first.', when: github },
      { id: 'usage', target: 'storage-usage', title: 'Check storage usage', body: 'See how many files and folders you’ve saved and how much space they use. Open Storage Browser to manage the files themselves.' },
      ...dashboardBrowser('github', [
        { id: 'repos', target: 'repos', title: 'GitHub Browser', body: 'GitHub Latest shows recent projects. Here you can find other repositories, open them on GitHub or clone them into a session.' },
        ...githubActions,
      ]),
      ...dashboardBrowser('storage', [
        { id: 'browser', target: 'storage-browser', title: 'Storage Browser', body: 'Storage Usage shows how much space you use. Here you can browse saved files, organize folders and upload files from your device.' },
        ...storageSteps('dashboard'),
      ]),
    ],
  },
  vibe: {
    name: 'Vibe Mode', hint: 'Open a Vibe Mode session.', when: pi, steps: [
      login('prompt'),
      { id: 'prompt', target: 'prompt', title: 'Ask Codeflare', body: 'Describe the outcome you want. For example, “Check the latest changes and tell me what still needs attention.”' },
      { id: 'model', target: 'model', title: 'Choose your model', body: 'Select an available model. For models that support it, you can also adjust reasoning effort.' },
      { id: 'thinking', target: 'thinking', title: 'Adjust reasoning effort', body: 'Choose how much reasoning to use for the next reply. Available levels depend on the model.' },
      { id: 'history', target: 'history', title: 'Follow the work', body: 'Review replies and tool activity here. You can ask a follow-up without repeating the context.' },
      { id: 'tasks', target: 'tasks', title: 'Track progress', body: 'Open Tasks & Graphs to see what’s underway, what’s finished and what’s waiting on other work.' },
      { id: 'validator', target: 'validator', title: 'Check work against the task', body: 'Validator can reopen completed work that drifts from the task. When active, tap to draft a graph request or hold to pause checks.' },
      { id: 'loop', target: 'loop', title: 'Keep working through the list', body: 'Loop continues through ready tasks until the list is done or the agent needs input. Pause it here to take over.' },
      { id: 'goal', target: 'goal', title: 'Define a goal', body: 'Describe an objective and how to verify it. Review the draft before sending. Use this control to pause or resume an active goal.' },
      sessions, files, editor, mode,
    ],
  },
  code: {
    name: 'Code Mode', hint: 'Open a terminal session.', steps: [
      login('terminal'),
      { id: 'terminal', target: 'terminal', title: 'Your cloud terminal', body: 'Work directly in your Linux session. Use the prompt to talk to your agent or run commands in a shell.' },
      { id: 'tabs', target: 'terminals', title: 'Switch terminals', body: 'Each tab has its own terminal in this workspace. Switch tabs to check another process without interrupting the current one.' },
      { id: 'add', target: 'new-terminal', title: 'Work in parallel', body: 'Use the plus button to add a terminal. Run tests in one tab while your agent works in another.' },
      sessions, files, editor, mode,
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
    name: 'Storage Browser', hint: 'Open Storage in a session or use the Code Mode dashboard.', steps: storageSteps('standalone'),
  },
  github: {
    name: 'GitHub Browser', hint: 'Visit GitHub Browser on the Code Mode dashboard.', when: github, steps: [
      { id: 'repos', target: 'repos', title: 'Your repositories', body: 'Browse the repositories available to your connected GitHub account.' },
      ...githubActions,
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
