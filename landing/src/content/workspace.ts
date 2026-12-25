import vibe from '../assets/workspace/vibe.webp';
import vibeBlue from '../assets/workspace/vibe-blue.webp';
import code from '../assets/workspace/code.webp';
import codeBlue from '../assets/workspace/code-blue.webp';
import tasks from '../assets/workspace/tasks.webp';
import tasksBlue from '../assets/workspace/tasks-blue.webp';
import anatomy from '../assets/workspace/anatomy.webp';
import anatomyBlue from '../assets/workspace/anatomy-blue.webp';
import dashboard from '../assets/workspace/dashboard.webp';
import dashboardBlue from '../assets/workspace/dashboard-blue.webp';
import mobile from '../assets/workspace/mobile.webp';
import mobileBlue from '../assets/workspace/mobile-blue.webp';
import mobileTasks from '../assets/workspace/mobile-tasks.webp';
import mobileTasksBlue from '../assets/workspace/mobile-tasks-blue.webp';
import mobileStorage from '../assets/workspace/mobile-storage.webp';
import mobileStorageBlue from '../assets/workspace/mobile-storage-blue.webp';
import vscodeLight from '../assets/workspace/vscode-light.webp';
import vscodeDark from '../assets/workspace/vscode-dark.webp';

export const WORKSPACE = {
  kicker: 'Workspace',
  title: 'Inside Codeflare.',
  lead: 'Follow the agent in chat or the terminal. Edit its files in the browser.',
  views: [
    {
      name: 'Anatomy',
      shots: [{
        image: anatomy, blue: anatomyBlue,
        opening: 'Payment Reliability · Vibe Mode',
        alt: 'Collapsed Vibe Mode. Coral labels the session switcher, model, tasks, Validator, Loop and Goal. Blue labels Chat & History, File Browser, Events, VS Code and reasoning.',
      }],
      caption: 'Explore the controls in a Vibe Mode session. Drag the divider to follow each label.',
    },
    {
      name: 'Vibe Mode',
      shots: [{
        image: vibe, blue: vibeBlue,
        alt: 'Vibe Mode: a beginner asks what Codeflare can do and chooses the introductory tour.',
        demo: {
          coral: { name: 'Beginner tour' },
          blue: { name: 'API discoverability' },
        },
      }],
      caption: 'Session replays: plan an internal service directory or make public API docs discoverable to search engines and AI agents.',
    },
    {
      name: 'Code Mode',
      shots: [{
        image: code, blue: codeBlue,
        demo: {
          coral: { name: 'Parallel review' },
          blue: { name: 'HTTP vs HTTPS' },
        },
        alt: 'Code Mode: a push to develop starts code, spec, documentation and CI checks above the prompt.',
      }],
      caption: 'Session replays: a push starts four checks. See why CI failed and how the fix begins, or compare HTTP and HTTPS.',
    },
    {
      name: 'VS Code',
      shots: [{
        image: vscodeLight, blue: vscodeDark,
        opening: 'How would you roll out a patch to 30 servers safely?',
        alt: 'VS Code with the Codeflare repository open and a terminal outlining a safe patch rollout.',
      }],
      caption: 'Compare a staged rollout to 30 servers with recovery from a payment timeout in the VS Code terminal.',
    },
    {
      name: 'Tasks & Graphs',
      shots: [{
        image: tasks, blue: tasksBlue,
        opening: 'Concurrency tests · Waiting for #2, #3',
        alt: 'Checkout task list showing the two prerequisites for concurrency tests.',
      }],
      caption: 'Follow the checkout dependencies. Blue previews which tasks can start once the retry contract is complete.',
    },
    {
      name: 'Dashboard',
      shots: [{
        image: dashboard, blue: dashboardBlue,
        opening: 'Recent sessions · Payment Reliability',
        alt: 'Payment Reliability running beside recent GitHub repositories and storage usage.',
      }],
      caption: 'Stop a session to see memory consolidation, or switch modes, check Settings and reopen Payment Reliability.',
    },
    {
      name: 'Mobile',
      shots: [
        {
          label: 'Chat', image: mobile, blue: mobileBlue,
          opening: 'A payment request timed out. What should the customer see if the charge may have gone through?',
          alt: 'Mobile chat with a payment question in blue and labels for Tasks & Graphs, Validator, Loop and Goal.',
        },
        {
          label: 'Tasks', image: mobileTasks, blue: mobileTasksBlue,
          opening: 'Tasks · 5 open · 0 done',
          alt: 'Mobile Tasks panel showing five checkout tasks and their dependencies.',
        },
        {
          label: 'Storage Browser', image: mobileStorage, blue: mobileStorageBlue,
          opening: 'Storage Browser · checkout.ts · retry.test.ts',
          alt: 'Mobile Storage Browser showing project folders, checkout code and retry tests.',
        },
      ],
      caption: 'Follow a payment timeout from chat to checkout tests, then compare a parallel review with the payment recovery advice in Code Mode.',
    },
  ],
};
