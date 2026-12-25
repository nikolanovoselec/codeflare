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
        alt: 'Collapsed Vibe Mode. Coral labels the session switcher, model, tasks, Validator, Loop and Goal. Blue labels Chat & History, File Browser, Events, VS Code and reasoning.',
      }],
      caption: 'Explore the controls in a Vibe Mode session.',
    },
    {
      name: 'Vibe Mode',
      shots: [{
        image: vibe, blue: vibeBlue,
        alt: 'Vibe Mode: a beginner asks what Codeflare can do and chooses the introductory tour.',
        demo: {
          coral: { name: 'Beginner tour' },
          blue: { name: 'Bakery website' },
        },
      }],
      caption: 'Session replays: take the beginner tour or decide how neighbors will order bread.',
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
      caption: 'Session replays: push to develop and watch four agents start, or check how a site responds over HTTP and HTTPS.',
    },
    {
      name: 'VS Code',
      shots: [{
        image: vscodeLight, blue: vscodeDark,
        alt: 'VS Code with the Codeflare repository open and a terminal outlining a safe patch rollout.',
      }],
      caption: 'Plan a rollout to 30 servers without leaving VS Code.',
    },
    {
      name: 'Tasks & Graphs',
      shots: [{
        image: tasks, blue: tasksBlue,
        alt: 'Checkout task list showing the two prerequisites for concurrency tests.',
      }],
      caption: 'Concurrency tests need both idempotency keys and customer status. Watch the task list link them.',
    },
    {
      name: 'Dashboard',
      shots: [{
        image: dashboard, blue: dashboardBlue,
        alt: 'Payment Reliability running beside recent GitHub repositories and storage usage.',
      }],
      caption: 'Reopen Payment Reliability from the dashboard and pick up the checkout investigation. Demo activity.',
    },
    {
      name: 'Mobile',
      shots: [
        {
          label: 'Chat', image: mobile, blue: mobileBlue,
          alt: 'Mobile chat with a payment question in blue and labels for Tasks & Graphs, Validator, Loop and Goal.',
        },
        {
          label: 'Tasks', image: mobileTasks, blue: mobileTasksBlue,
          alt: 'Mobile Tasks panel showing five checkout tasks and their dependencies.',
        },
        {
          label: 'Storage Browser', image: mobileStorage, blue: mobileStorageBlue,
          alt: 'Mobile Storage Browser showing project folders, checkout code and retry tests.',
        },
      ],
      caption: 'Follow a payment timeout from the customer response to the retry test on your phone.',
    },
  ],
};
