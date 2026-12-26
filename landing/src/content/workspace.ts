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
  lead: 'Describe what you need in plain language. From your first website to a fleet migration, Vibe Mode gives you the same agent, tools and safeguards as Code Mode.',
  handoff: 'In Enterprise sessions using Pi and Classic Terminal, switch from Vibe Mode to the Code Mode terminal without repeating the conversation. Open the full VS Code IDE in your browser to edit the same files, with nothing to install or configure locally.',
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
        alt: 'Vibe Mode: a beginner asks Codeflare to build and publish a landing page with a waitlist.',
        demo: {
          coral: { name: 'Beginner tour' },
          blue: { name: 'API discoverability' },
        },
      }],
      caption: 'Session replays: build and publish a launch page or make public API docs discoverable to search engines and AI agents.',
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
      caption: 'Ready to put the pedal to the metal? From your running session, one click on the VS Code icon opens Visual Studio Code in your browser, on the same files Codeflare is editing.',
    },
    {
      name: 'Tasks & Graphs',
      shots: [{
        image: tasks, blue: tasksBlue,
        opening: 'Concurrency tests · Waiting for #2, #3',
        alt: 'Coral shows checkout concurrency tests. Blue shows a VMware migration to EC2.',
      }],
      caption: 'Compare parallel checkout work with a staged VMware P-31 migration to Amazon EC2.',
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
          alt: 'Mobile chat with a checkout question or a VMware migration plan and labels for Tasks & Graphs, Validator, Loop and Goal.',
        },
        {
          label: 'Tasks', image: mobileTasks, blue: mobileTasksBlue,
          opening: 'Tasks · 5 open · 0 done',
          alt: 'Mobile Tasks shows the retry contract in progress on coral or landing zone planning in progress on blue.',
        },
        {
          label: 'Storage Browser', image: mobileStorage, blue: mobileStorageBlue,
          opening: 'Storage Browser · checkout.ts · retry.test.ts',
          alt: 'Mobile Storage Browser showing checkout tests or migration runbooks.',
        },
      ],
      caption: 'Follow a payment timeout on coral or plan a VMware to EC2 pilot on blue. Both continue in Code Mode.',
    },
  ],
};
