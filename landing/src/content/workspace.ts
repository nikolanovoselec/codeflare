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
      caption: 'Find the session switcher, choose a model and see where to open Tasks, Validator, Loop and Goal.',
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
      name: 'Vibe Mode',
      shots: [{
        image: vibe, blue: vibeBlue,
        alt: 'Vibe Mode: a beginner asks Codeflare to build and publish a landing page with a waitlist.',
        demo: {
          coral: { name: 'Beginner tour' },
          blue: { name: 'API discoverability' },
        },
      }],
      caption: 'Ask Codeflare to build a launch page with a waitlist or help search engines and AI agents find your API docs.',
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
      caption: 'Follow a failed CI check from review to repair, or compare HTTP and HTTPS responses in the terminal.',
    },
    {
      name: 'VS Code',
      shots: [{
        image: vscodeLight, blue: vscodeDark,
        opening: 'How would you roll out a patch to 30 servers safely?',
        alt: 'VS Code with the Codeflare repository open and a terminal outlining a safe patch rollout.',
      }],
      caption: 'Use the VS Code terminal to plan a patch for 30 servers or decide what customers see when a payment times out.',
    },
    {
      name: 'Tasks & Graph',
      shots: [{
        image: tasks, blue: tasksBlue,
        opening: 'Concurrency tests · Waiting for #2, #3',
        alt: 'Coral shows checkout concurrency tests. Blue shows a VMware migration to EC2.',
      }],
      caption: 'See which checkout tasks can run in parallel and what needs to happen before the first VM moves to EC2.',
    },
    {
      name: 'Mobile',
      shots: [
        {
          label: 'Chat', image: mobile, blue: mobileBlue,
          subtitle: 'Tap Inference Mesh to check commits and issues, or pick the first VM to move to EC2.',
          opening: 'Recent sessions · Inference Mesh',
          alt: 'Mobile Chat resumes an Inference Mesh investigation on coral or a VMware migration on blue, with Tasks & Graphs, Validator, Loop and Goal labeled.',
        },
        {
          label: 'Tasks', image: mobileTasks, blue: mobileTasksBlue,
          subtitle: 'Check why GPU-03 stopped serving requests or track the network setup for an EC2 pilot.',
          opening: 'Fleet Diagnostics · 3 open · 2 done',
          alt: 'Mobile Tasks checks WARP connectivity, network configuration and inference runtimes on coral or plans a landing zone on blue.',
        },
        {
          label: 'Storage Browser', image: mobileStorage, blue: mobileStorageBlue,
          subtitle: 'Browse project files, then switch to a running Code Mode session to follow a review or plan a rollback.',
          opening: 'Storage Browser · checkout.ts · retry.test.ts',
          alt: 'Mobile Storage Browser showing checkout tests or migration runbooks.',
        },
      ],
      caption: 'Resume an Inference Mesh investigation, check the fleet and switch to Code Mode to follow a review.',
    },
  ],
};
