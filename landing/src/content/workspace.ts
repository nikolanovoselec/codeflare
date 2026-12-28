import vibe from '../assets/workspace/vibe.webp';
import vibeBlue from '../assets/workspace/vibe-blue.webp';
import code from '../assets/workspace/code.webp';
import codeBlue from '../assets/workspace/code-blue.webp';
import tasks from '../assets/workspace/tasks.webp';
import tasksBlue from '../assets/workspace/tasks-blue.webp';
import tours from '../assets/workspace/tours.webp';
import toursBlue from '../assets/workspace/tours-blue.webp';
import anatomy from '../assets/workspace/anatomy.webp';
import anatomyBlue from '../assets/workspace/anatomy-blue.webp';
import dashboard from '../assets/workspace/dashboard.webp';
import dashboardBlue from '../assets/workspace/dashboard-blue.webp';
import mobile from '../assets/workspace/mobile-chat.webp';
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
  lead: 'Describe what you need in plain language. Vibe Mode gives you the same tools and safeguards as Code Mode. One click opens the full VS Code editor in your browser. Nothing to install or configure.',
  views: [
    {
      name: 'Anatomy',
      shots: [{
        image: anatomy, blue: anatomyBlue,
        opening: 'Payment Reliability · Vibe Mode',
        alt: 'Collapsed Vibe Mode. Coral labels the session switcher, model, tasks, Validator, Loop and Goal. Blue labels Chat & History, File Browser, Events, VS Code and reasoning.',
      }],
      caption: 'Choose a model, open your files and find the controls for Tasks, Validator, Loop and Goal.',
    },
    {
      name: 'Dashboard',
      shots: [{
        image: dashboard, blue: dashboardBlue,
        opening: 'Recent sessions · Payment Reliability',
        alt: 'Payment Reliability running beside recent GitHub repositories and storage usage.',
      }],
      caption: 'Start, stop or resume sessions and check their resource usage. When you stop a session, Codeflare consolidates its memory.',
    },
    {
      name: 'Vibe Mode',
      shots: [{
        image: vibe, blue: vibeBlue,
        alt: 'Vibe Mode: a beginner asks Codeflare to build and publish a landing page with a waitlist.',
        demo: {
          coral: { name: 'Beginner tour' },
          blue: { name: 'API discoverability' },
        },
      }],
      caption: 'Ask Codeflare to edit files, run commands and publish your work directly from chat.',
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
      caption: 'Work in the terminal and follow parallel code reviews, CI results and fixes as they happen.',
    },
    {
      name: 'VS Code',
      shots: [{
        image: vscodeLight, blue: vscodeDark,
        opening: 'How would you roll out a patch to 30 servers safely?',
        alt: 'VS Code with the Codeflare repository open and a terminal outlining a safe patch rollout.',
      }],
      caption: 'Open VS Code in your browser with one click. Edit the same files as Codeflare and use the integrated terminal.',
    },
    {
      name: 'Tasks & Graph',
      shots: [{
        image: tasks, blue: tasksBlue,
        opening: 'Concurrency tests · Waiting for #2, #3',
        alt: 'Coral shows checkout concurrency tests. Blue shows a VMware migration to EC2.',
      }],
      caption: 'Track progress and follow task dependencies to see what can run in parallel and what’s blocking the next step.',
    },
    {
      name: 'Guided Tours',
      shots: [{
        image: tours, blue: toursBlue,
        opening: 'Manage a session · Sync your work',
        alt: 'Dashboard tour: Manage a session highlights the three-dot menu to rename or stop a session.',
        tour: {
          coral: 'Manage a session: Dashboard three-dot menu',
          blue: 'Sync your work: Code Mode with Pi terminal history and the Storage Browser open to Sync now',
        },
      }],
      caption: 'Guided tours show you where to rename or stop a session on the Dashboard and how to sync your work in the Storage Browser.',
    },
    {
      name: 'Mobile',
      shots: [
        {
          label: 'Chat', image: mobile, blue: mobileBlue,
          subtitle: 'The Codeflare dashboard lets you start and stop sessions, switch between running sessions and choose Vibe Mode or Code Mode.',
          opening: 'Recent sessions · Inference Mesh',
          alt: 'Mobile Chat resumes an Inference Mesh investigation on coral or a VMware migration on blue, with Tasks & Graphs, Validator, Loop and Goal labeled.',
        },
        {
          label: 'Tasks', image: mobileTasks, blue: mobileTasksBlue,
          subtitle: 'Open Tasks from chat to see what’s running, what’s blocked and which tasks are complete.',
          opening: 'Fleet Diagnostics · 3 open · 2 done',
          alt: 'Mobile Tasks checks WARP connectivity, network configuration and inference runtimes on coral or plans a landing zone on blue.',
        },
        {
          label: 'Storage Browser', image: mobileStorage, blue: mobileStorageBlue,
          subtitle: 'Browse files in storage, then switch from a Vibe Mode chat to a running Code Mode terminal.',
          opening: 'Storage Browser · checkout.ts · retry.test.ts',
          alt: 'Mobile Storage Browser showing checkout tests or migration runbooks.',
        },
      ],
      caption: 'Manage sessions, track tasks and browse files from your phone. Switch between chat and the terminal as you work.',
    },
  ],
};
