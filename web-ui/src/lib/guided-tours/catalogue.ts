import type { tourIds } from '../../../../src/lib/guided-tours';
import { operatorTours } from './operators';

export type TourId = typeof tourIds[number];
export type Capabilities = {
  demo: boolean; pi: boolean; github: boolean; vscode: boolean;
  operators?: boolean; operatorManagement?: 'admin' | 'manager';
};
export type Step = {
  id: string;
  target: string;
  title: string;
  body: string | ((target: HTMLElement) => string);
  inset?: boolean;
  browser?: 'github' | 'storage';
  section?: 'appearance' | 'session' | 'deploy' | 'mcp' | 'tours' | 'admin';
  when?: (caps: Capabilities) => boolean;
};
export type Tour = { name: string; hint: string; steps: Step[]; when?: Step['when']; contextual?: boolean };
const pi = (caps: Capabilities) => caps.pi;
const github = (caps: Capabilities) => caps.github;
const files: Step = { id: 'files', target: 'storage', title: 'Browse your files',
  body: 'Open Storage Browser to upload files, check synced changes or download a copy when downloads are allowed.' };
const editor: Step = { id: 'editor', target: 'editor', title: 'Open VS Code',
  body: 'VS Code opens in your browser. You edit the same files, and terminal commands run in this Codeflare session, not on your device. There’s nothing to install.', when: caps => caps.vscode };
const login = (target: string): Step => ({
  id: 'provider', target, title: 'Connect your AI provider',
  body: 'Type /login in the prompt and send it. Choose a provider and follow its instructions to sign in with a subscription or enter an API key. Already connected? Select Next.',
  when: caps => caps.demo && caps.pi,
});
const sessions: Step = { id: 'sessions', target: 'switcher', title: 'Switch sessions',
  body: 'Open the session switcher to move between running workspaces without stopping the one you’re in.' };
const mode: Step = { id: 'mode', target: 'mode', title: 'Change how you work',
  body: 'Continue the same Pi conversation in chat or in the terminal. Your choice also sets the default for new Pi sessions.', when: pi };

const operators: Step = { id: 'operators', target: 'session-operators', title: 'Check Operator activity',
  body: 'Open Runs to check your work, Catalog to find releases or My Operators to configure a copy. Select Tour in any view for a walkthrough.' };
const sessionHeader: Step[] = [
  { id: 'dashboard', target: 'session-home', title: 'Return to Dashboard', body: 'Go back to your session cards without stopping this session.' },
  sessions,
  { id: 'timer', target: 'session-timer', title: 'Check the idle timer', body: 'See how long this session can stay idle before it stops. Open the timer for details.' },
  mode,
  { id: 'profile', target: 'session-profile', title: 'Your account', body: 'Open your profile for Usage and Guided Setup. On smaller screens, look here for workspace tools that don’t fit in the header.' },
  { id: 'vault', target: 'session-vault', title: 'Open your Vault', body: 'Access your notes here. If the Vault needs preparation, wait for the ready signal, then select it again.' },
  editor,
  operators,
  files,
  { id: 'settings', target: 'session-settings', title: 'Workspace settings', body: 'Adjust your display, set defaults for new sessions or replay a tour.' },
];

const workflow: Step[] = [
  { id: 'tasks', target: 'tasks', title: 'Tasks & Graphs', body: button =>
    button.ownerDocument.documentElement.dataset.codeflareTodoState === 'none'
      ? 'No tasks are open. Tap to draft a request to create tasks from unfinished work and delete eligible completed tasks. Review it, then select Send.'
      : 'Open the task list to see what’s in progress, what’s done and which tasks are waiting on others. Use + to draft another task.' },
  { id: 'validator', target: 'validator', title: 'Validator', body: button => {
    const check = 'Validator checks completed work against the task and can reopen it.';
    return button.ownerDocument.documentElement.dataset.codeflareValidatorState === 'paused'
      ? `${check} Tap to resume checks now.`
      : `${check} A short tap or click adds “Show execution graph.” to your draft. Send it to see dependencies and parallel work. Hold until prompted and release to pause checks instead.`;
  } },
  { id: 'loop', target: 'loop', title: 'Loop', body: button => {
    const action = button.ownerDocument.documentElement.dataset.codeflareLoopState === 'paused' ? 'resume' : 'pause';
    return `Loop works through ready tasks and waits when blocked. Tap to ${action} the loop now. You don’t need to send a message.`;
  } },
  { id: 'goal', target: 'goal', title: 'Goal', body: button => {
    const state = button.ownerDocument.documentElement.dataset.codeflareGoalState;
    if (state === 'active') return 'The agent is working toward your objective. Tap to pause the goal now without deleting it.';
    if (state === 'resumable') return 'Tap to resume work on the existing objective now. There’s no need to enter the goal again.';
    return 'Tap to focus your draft. If it’s empty, you’ll see a suggested /goal command. Describe your objective and how to verify success, then select Send to start.';
  } },
];

// Settings targets are selectors within one accordion body. Collapsed sections
// stay mounted, so the tour can plan both directions without changing a value.
const setting = (section: NonNullable<Step['section']>, id: string, target: string, title: string, body: Step['body']): Step =>
  ({ section, id, target, title, body });

const githubActions: Step[] = [
  { id: 'connect', target: 'github-connect', title: 'Connect GitHub', body: 'Sign in to browse your repositories. Use the connection controls here in GitHub Browser to manage access.' },
  { id: 'search', target: 'repo-search', title: 'Find a repository', body: 'Search the loaded repositories by owner or name. Close search to clear the filter.' },
  { id: 'refresh', target: 'repo-refresh', title: 'Refresh repositories', body: 'Reload the list from GitHub without changing any files in your sessions.' },
  { id: 'manage', target: 'repo-manage', title: 'Manage GitHub access', body: 'Use the plug to open corporate sign-in or disconnect your GitHub account.' },
  { id: 'disconnect', target: 'repo-disconnect', title: 'Disconnect GitHub', body: 'This plug disconnects GitHub immediately. Keep it connected to continue browsing and cloning repositories.' },
  { id: 'retry', target: 'repo-retry', title: 'Retry loading', body: 'Ask GitHub for the repositories that failed to load. This does not start a clone.' },
  { id: 'open', target: 'repo-link', title: 'View the source on GitHub', body: 'Select the repository name to open it in a new tab. This leaves your workspace unchanged.' },
  { id: 'clone', target: 'clone', title: 'Bring a project into a session', body: 'Select the visibility label or the size, when shown, to choose where to clone. Start a new session or pick a running one if available.' },
];
const sync: Step = { id: 'sync', target: 'storage-sync', title: 'Sync your work', body: 'Sync now asks all running sessions to sync with storage, then refreshes the listing.' };
const hidden: Step = { id: 'hidden', target: 'storage-hidden', title: 'Show hidden files', body: 'Include dotfiles when you need to inspect configuration that’s normally out of sight.' };
const storageSteps: Step[] = [
  { id: 'up', target: 'storage-up', title: 'Go up one level', body: 'Return to the folder that contains the current one.' },
  { id: 'path', target: 'storage-path', title: 'Find your files', body: 'Open a folder to see its contents. Choose an earlier part of the path to go back. On the Dashboard, ~/ takes you to the root.' },
  sync, hidden,
  { id: 'select', target: 'storage-select', title: 'Select several items', body: 'In selection mode, taps select files and folders instead of opening them. Turn it off to clear your selection. Only files can be downloaded, when allowed.' },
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
  ...operatorTours,
  dashboard: {
    name: 'Dashboard', hint: 'Return to the dashboard.', steps: [
      { id: 'home', target: 'dashboard-home', title: 'Your dashboard', body: 'Start work here, check your storage and come back to the sessions you’ve already created.' },
      { ...mode, title: 'Choose how you work', body: 'Choose Vibe Mode to work in chat or Code Mode to use the terminal. Your choice applies to new sessions.' },
      { id: 'profile', target: 'dashboard-profile', title: 'Revisit Guided Setup', body: 'Open your account menu to check Usage or return to Guided Setup for idle timeout and connection settings.' },
      operators,
      { id: 'settings', target: 'dashboard-settings', title: 'Make it yours', body: 'Open Settings to manage your connections, change session defaults or replay a guided tour.' },
      { id: 'create', target: 'dashboard-create', title: 'Start a session', body: button => button.dataset.launch === 'limit'
        ? 'You’ve reached your session limit. Open the notice for details. Stop a running session to free a slot.'
        : button.dataset.launch === 'direct' ? 'Start a new Pi session in an isolated Linux workspace.'
        : 'Choose an available agent or shell to start an isolated Linux workspace.' },
      { id: 'multiview', target: 'dashboard-multiview', title: 'Return to MultiView', body: 'Open your existing MultiView to work across several sessions together.' },
      { id: 'recent', target: 'recent', title: 'Pick up where you left off', body: 'Select a card to open or resume its workspace. The dot shows session status. CPU, MEM and HDD show resource use. Repos counts repositories to restore on resume.' },
      { id: 'timer', target: 'card-timer', title: 'Time before auto-sleep', body: 'Check how much idle time remains before this session stops.' },
      { id: 'actions', target: 'dashboard-actions', title: 'Manage a session', body: 'Open the three-dot menu to rename a session or stop a running one. Switching sessions alone doesn’t stop them.' },
      { id: 'latest', target: 'dashboard-github', title: 'GitHub Latest', body: card => card.querySelector('[data-tour=github-connect]')
        ? 'Connect GitHub to see recent repositories here. This connection is separate from signing in to an AI provider.'
        : 'This card shows up to three recent repositories from your connected account, ordered by push time or last update.', when: github },
      { id: 'repository', target: 'latest-repo', title: 'View a repository', body: 'The name opens this repository in a new GitHub tab. Use it to check commits, issues or pull requests without starting a session.', when: github },
      { id: 'clone', target: 'latest-clone', title: 'Clone into a session', body: 'Select the last-changed time to clone this repository. Choose a new session or, if one is available, a running session.', when: github },
      { id: 'clone-new', target: 'latest-start', title: 'Start with this repository', body: 'Selecting the last-changed time starts a new Vibe Mode session and clones this repository into it. You don’t need to create a session first.', when: github },
      { id: 'usage', target: 'storage-usage', title: 'Check storage usage', body: 'See how many files and folders you’ve saved and how much space they use. Open Storage Browser to manage the files themselves.' },
      ...dashboardBrowser('github', [
        { id: 'repos', target: 'repos', title: 'GitHub Browser', body: 'Browse beyond GitHub Latest. With GitHub connected, find repositories, open them on GitHub or clone them into a session.' },
        ...githubActions,
      ]),
      ...dashboardBrowser('storage', [
        { id: 'browser', target: 'storage-browser', title: 'Storage Browser', body: 'Storage Usage shows how much space you use. Here you can browse saved files, organize folders and upload files from your device.' },
        ...storageSteps,
      ]),
    ],
  },
  vibe: {
    name: 'Vibe Mode', hint: 'Open a Vibe Mode session.', when: pi, steps: [
      ...sessionHeader,
      { id: 'workspace-files', target: 'workspace-files', title: 'Browse workspace files', body: 'Files shows the working files in this session. Choose Chat to return to the conversation.' },
      { id: 'events', target: 'events', title: 'Events', body: button => button.getAttribute('aria-pressed') === 'true'
        ? 'Events are visible. Hide them to read just the conversation without the tool details.'
        : 'Show Events to see tool activity alongside replies. Hide them again for a shorter conversation view.' },
      { id: 'history', target: 'visible-event', title: 'Inspect an event', body: 'Expand or collapse this group to review what the agent did. Live events update as tools run.' },
      login('prompt'),
      { id: 'prompt', target: 'prompt', title: 'Ask Codeflare', body: 'Describe the outcome you want, then select Send. On phones and tablets, Enter starts a new line by default. Change it in Settings → Session Defaults.' },
      { id: 'attach', target: 'attach', title: 'Add context', body: 'Attach a file or screenshot to your draft so the agent can inspect it with your message.' },
      { id: 'model', target: 'model', title: 'Choose your model', body: 'Open the model picker to see which models are available for this conversation.' },
      { id: 'thinking', target: 'thinking', title: 'Adjust reasoning effort', body: 'Choose how much reasoning to use for the next reply. Available levels depend on the model.' },
      ...workflow,
      { id: 'send', target: 'send', title: 'Send your message', body: 'Review your draft and attachments. Send submits them to the agent.' },
      { id: 'stop', target: 'stop', title: 'Interrupt a reply', body: 'Stop the current response without stopping the workspace session.' },
    ],
  },
  code: {
    name: 'Code Mode', hint: 'Open a terminal session.', steps: [
      ...sessionHeader,
      { id: 'tabs', target: 'terminal-tab', title: 'Switch terminals', body: 'Each tab runs a terminal in this workspace. The first tab stays in place. You can reorder or close additional tabs.' },
      { id: 'add', target: 'new-terminal', title: 'Work in parallel', body: 'Add a terminal in this session, up to six in total. Run tests in one while your agent works in another.' },
      { id: 'tiling', target: 'tiling', title: 'Arrange your terminals', body: 'Choose a layout to view several terminals from this session side by side or switch back to tabs.' },
      login('terminal'),
      { id: 'terminal', target: 'terminal', title: 'Your cloud terminal', body: 'Use an agent prompt to describe your request. At a shell prompt, enter Linux commands. Both run in your Codeflare session.' },
    ],
  },
  tasks: {
    name: 'Tasks & Graphs', hint: 'Open Tasks & Graphs in Vibe Mode.', when: pi, steps: [
      { id: 'summary', target: 'task-summary', title: 'Task counts', body: 'Compare open and finished tasks. Tasks still being checked or awaiting verification count as open.' },
      { id: 'update', target: 'task-update', inset: true, title: 'Update Tasks', body: button =>
        button.ownerDocument.documentElement.dataset.codeflareValidatorState === 'enabled'
          ? 'The circular arrow drafts a request to review open tasks and delete finished tasks that passed Validator or never needed validation. Nothing is deleted on tap. Review the draft, then select Send.'
          : 'The circular arrow drafts a request to update and consolidate tasks as needed and delete completed tasks. Nothing is deleted on tap. Review the draft, then select Send.' },
      { id: 'new', target: 'task-new', inset: true, title: 'New Task', body: 'The plus button closes this list and adds an editable request to your draft. Describe the new task, then select Send to request it.' },
      { id: 'status', target: 'task-status', title: 'Task status and dependencies', body: 'Read each task’s status on the right. “Waiting for” lists the task numbers that must finish first. If Validator reopens a task, check the reason below it.' },
    ],
  },
  storage: {
    name: 'Storage Browser', hint: 'Open Storage in a session or use the Code Mode dashboard.', steps: [
      ...storageSteps,
      { id: 'remove', target: 'storage-remove', title: 'Delete the selection', body: 'Delete removes the selected items from storage. Check the selection carefully before using it.' },
      { id: 'save', target: 'storage-save', title: 'Download selected files', body: 'Save a copy of the selected files to your device. Folders are not included.' },
      { id: 'folder-row', target: 'storage-directory', title: 'Browse a folder', body: 'Choose the folder path to see its contents. A special folder’s icon explains how it maps to your session.' },
      { id: 'file', target: 'storage-file', title: 'Open a file', body: 'Select the file name to open its view link in another browser tab.' },
      { id: 'download', target: 'storage-download', title: 'Download selected files', body: 'Save copies of the selected files to your device. Folders are not included.' },
      { id: 'delete', target: 'storage-delete', title: 'Delete the selection', body: 'Check the selection before confirming. Deleting a folder removes its contents too and cannot be undone.' },
    ],
  },
  github: {
    name: 'GitHub Browser', hint: 'Visit GitHub Browser on the Code Mode dashboard.', when: github, steps: [
      { id: 'repos', target: 'repos', title: 'Your repositories', body: 'Browse the repositories available to your connected GitHub account.' },
      ...githubActions,
    ],
  },
  switcher: {
    name: 'Session Switcher', hint: 'Open the session switcher in a session.', steps: [
      { id: 'list', target: 'switcher-title', title: 'Your sessions', body: 'Start a workspace or return to an existing one. Switching sessions doesn’t stop the others.' },
      { id: 'new', target: 'switcher-new', title: 'Start another session', body: button => button.hasAttribute('aria-expanded')
        ? 'Open the choices, then choose an agent or shell to start its session.' : 'This starts a new Vibe Mode session immediately, without an agent picker.' },
      { id: 'choices', target: 'switcher-choices', title: 'Choose how to start', body: 'Select an available option to start the new session. The last-used label marks your previous choice.' },
      { id: 'multiview', target: 'switcher-multiview', title: 'MultiView', body: row => {
        switch (row.dataset.mode) {
          case 'current': return 'Choose a session to view it alone. The layout stays available until you choose Remove layout in MultiView options.';
          case 'return': return 'Return to your saved layout here or use the MultiView shortcut beside the session name.';
          case 'selecting': return 'Select at least two sessions, then choose Open. Cancel keeps your current view.';
          default: return 'Start MultiView opens the two available sessions together. If more are available, choose which to show, then select Open.';
        }
      } },
      { id: 'card', target: 'switcher-card', title: 'Open a session', body: 'Choose a card to open a running workspace or resume a stopped one. The status dot helps distinguish them.' },
      { id: 'actions', target: 'session-actions', title: 'Manage this session', body: 'Open the three-dot menu to rename the session or review available stop and delete actions. Options depend on session status.' },
    ],
  },
  vscode: {
    name: 'VS Code', hint: 'Open VS Code, then return to Codeflare.', when: caps => caps.vscode, steps: [
      { id: 'workspace', target: 'editor-launch', title: 'Your VS Code workspace', body: 'VS Code runs in your browser. Explorer shows the same session files. Terminal → New Terminal runs commands inside Codeflare, not on your device. Launch again to return to the editor tab.' },
    ],
  },
  settings: {
    name: 'Settings', hint: 'Explore the Settings panel.', steps: [
      setting('appearance', 'personal', '.settings-appearance fieldset', 'Personal appearance',
        'Choose an accent color, font and interface size for your account. Reset to admin defaults removes your personal overrides.'),
      setting('appearance', 'appearance', '#settings-show-tips', 'Dashboard tips',
        'Show short tips on the Dashboard. This setting is separate from automatic guided tours.'),
      setting('appearance', 'pointer', '#settings-splash-cursor', 'Pointer animation',
        'Turn off the splash effect to keep the background still when you move or click the pointer.'),
      setting('appearance', 'labels', '#settings-button-labels', 'Button labels',
        'Briefly show what the icons do when you return to Vibe Mode or open the on-screen keyboard in Vibe or Terminal.'),
      setting('appearance', 'samsung', '#settings-samsung-bar-top', 'Alternative layout',
        'Try this layout if Samsung Internet places floating buttons in the wrong position.'),
      setting('session', 'session', '[aria-label="Session mode"]', 'Session mode',
        'Standard and Pro determine which skills and rules your agents receive. Switching modes updates the installed skills.'),
      setting('session', 'workspace', '[aria-label="Default workspace"]', 'Default workspace',
        'Start new sessions in Agent or VS Code. Existing sessions keep their workspace.'),
      setting('session', 'enter', '#settings-vibe-enter', 'Enter to send',
        'Turn this on to send with Enter in Vibe Mode. Shift+Enter still starts a new line.'),
      setting('session', 'herdr', '#settings-herdr', 'Herdr',
        'Herdr manages terminal panes, splits and agent status instead of Codeflare tabs. Enabling it disables Vibe Mode. The terminal choice applies to newly started sessions.'),
      setting('session', 'fast-start', '#settings-fast-start', 'Fast Start',
        'Use preinstalled command-line tools for a faster start. Turn this off to allow updates during launch.'),
      setting('session', 'strict-graph', '#settings-strict-graph', 'Strict Graph & Validation',
        'From the next session start, keep tasks and dependencies fixed while Pi’s Validator is active. Pause Validator to change the task list.'),
      setting('session', 'notify', '#settings-agent-notifications', 'Agent notifications',
        'Get alerts on this device when an agent needs your attention. Your browser may ask for permission.'),
      setting('session', 'sync', '#settings-workspace-sync', 'Sync workspace files',
        'Include the workspace folder in storage sync. This can slow startup. Restart the session for a change to take effect.'),
      setting('session', 'recreate', '.settings-admin-actions', 'Recreate starter files',
        'Restore the getting-started examples or rebuild agent skills and rules. Rebuilding can remove files from a previous mode.'),
      setting('session', 'sleep', '#settings-sleep-after', 'Auto-sleep',
        'Choose how long an idle session runs before it stops. Allow a few minutes for changes to reach new sessions.'),
      setting('session', 'managed-sleep', '.setting-row:has(#settings-sleep-after:disabled)', 'Auto-sleep',
        'Your administrator sets how long an idle session can run before it stops.'),
      setting('session', 'paste', '#settings-clipboard-access', 'Right-click paste',
        'Allow right-click paste from your clipboard. Your browser may ask for permission.'),
      setting('deploy', 'connections', '.settings-connection-card', 'Cloudflare',
        'Connect Cloudflare to manage resources and deploy from your sessions. Choose an account when prompted. Changes take effect on the next session start.'),
      setting('mcp', 'portals', '.mcp-portal-row', 'MCP portals',
        target => target.matches('.mcp-portal-row')
          ? 'Connect a portal to use its tools in your sessions. You can reauthorize or disconnect it here. Saved authorization doesn’t guarantee access to every tool.'
          : 'Configured portals appear here. If none are configured, ask your administrator to add one. If the list fails to load, reopen Settings to retry.'),
      setting('tours', 'setup', 'a[href="/app/onboarding"]', 'Guided Setup',
        'Revisit setup to review optional connections and your session timeout. This is separate from tour progress.'),
      setting('tours', 'automatic', '.settings-tours-switch', 'Automatic tours',
        'Start tours when you first use a feature. Turn this off to start them manually from the list below.'),
      setting('tours', 'tours', '.settings-tours-list .settings-tour-row', 'Replay a tour',
        'Start, resume or replay a tour from its row. Settings runs here. Other tours wait until you open their feature, and you can cancel the request.'),
      setting('tours', 'reset', '[data-tour="reset-tours"]', 'Reset tour progress',
        'Confirming a reset clears progress on all tours and turns automatic tours back on. Guided Setup and dashboard tips stay unchanged.'),
      setting('admin', 'admin', 'a[href="/admin"]', 'Administration',
        'Open Administration to manage the environment, review usage or revisit initialization.'),
      setting('admin', 'subscriptions', 'button.settings-admin-action', 'Subscription tiers',
        'Manage monthly hours, prices, trial periods and available session modes for each tier.'),
    ],
  },
};
