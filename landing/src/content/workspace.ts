import vibe from '../assets/workspace/vibe.webp';
import code from '../assets/workspace/code.webp';
import tasks from '../assets/workspace/tasks.webp';
import validator from '../assets/workspace/validator.webp';
import dashboard from '../assets/workspace/dashboard.webp';
import mobile from '../assets/workspace/mobile.webp';

export const WORKSPACE = {
  kicker: 'Workspace',
  title: 'Inside Codeflare.',
  lead: 'Work in chat or in the terminal. Follow the same session from your desk or your phone.',
  views: [
    {
      name: 'Vibe Mode', image: vibe,
      alt: 'Vibe Mode chat with a payment retry requirement and three test cases.',
      caption: 'Turn a checkout question into acceptance criteria and test cases.',
    },
    {
      name: 'Code Mode', image: code,
      alt: 'Code Mode terminal comparing canary latency, errors and regional routing.',
      caption: 'Compare canary results with the control group before approving a rollout.',
    },
    {
      name: 'Tasks & Graphs', image: tasks,
      alt: 'Checkout task list showing the two prerequisites for concurrency tests.',
      caption: 'See which tasks can start and which are waiting on a dependency.',
    },
    {
      name: 'Validator', image: validator,
      alt: 'Validator enabled notification above the payment retry task graph in chat.',
      caption: 'Enable automatic checks for a session before the agent starts work.',
    },
    {
      name: 'Dashboard', image: dashboard,
      alt: 'Payment Reliability running beside recent GitHub repositories and storage usage.',
      caption: 'Check active sessions and recent repositories at a glance. Demo repository activity.',
    },
    {
      name: 'Mobile', image: mobile,
      alt: 'Mobile checkout conversation about pending, confirmed and declined payments.',
      caption: 'Continue the checkout conversation on your phone.',
    },
  ],
};
