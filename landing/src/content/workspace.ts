import tour from '../assets/workspace/vibe-frames.webp';
import bakery from '../assets/workspace/vibe-blue-frames.webp';
import review from '../assets/workspace/code-frames.webp';
import headers from '../assets/workspace/code-blue-frames.webp';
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
          coral: { name: 'Beginner tour', sheet: tour, seconds: [0, .5, 1, 1.6, 2.5, 4, 8, 9] },
          blue: { name: 'Bakery website', sheet: bakery, seconds: [0, .4, .9, 1.4, 2, 3, 5, 6, 7, 8, 13, 14] },
        },
      }],
      caption: 'Recorded demos: take the beginner tour or choose how a bakery accepts orders.',
    },
    {
      name: 'Code Mode',
      shots: [{
        image: code, blue: codeBlue,
        demo: {
          coral: { name: 'Parallel review', sheet: review, seconds: [0, 1.2, 2.5, 4, 7, 10, 11, 14] },
          blue: { name: 'HTTP vs HTTPS', sheet: headers, seconds: [0, .7, 1.6, 2.6, 4, 5, 6, 7, 8, 9, 10, 11] },
        },
        alt: 'Code Mode: four parallel agents check code, requirements, documentation and CI.',
      }],
      caption: 'Recorded demos: replay a parallel review or compare HTTP and HTTPS responses.',
    },
    {
      name: 'VS Code',
      shots: [{
        image: vscodeLight, blue: vscodeDark,
        alt: 'VS Code with the Codeflare repository open and a terminal outlining a safe patch rollout.',
      }],
      caption: 'Open VS Code in the same session.',
    },
    {
      name: 'Tasks & Graphs',
      shots: [{
        image: tasks, blue: tasksBlue,
        alt: 'Checkout task list showing the two prerequisites for concurrency tests.',
      }],
      caption: 'See which tasks can start and which are waiting on a dependency.',
    },
    {
      name: 'Dashboard',
      shots: [{
        image: dashboard, blue: dashboardBlue,
        alt: 'Payment Reliability running beside recent GitHub repositories and storage usage.',
      }],
      caption: 'Check active sessions and recent repositories at a glance. Demo repository activity.',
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
      caption: 'Continue the conversation, check dependencies and browse your files from your phone.',
    },
  ],
};
