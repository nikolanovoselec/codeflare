import { onReport, setProvider } from '@flue/runtime';
import { safeBackgroundReport } from './operators/dispatcher-diagnosis';
import { dispatcherProvider } from './operators/dispatcher-provider';

// Register this stateless adapter once, not once per owner, request or wake.
setProvider(dispatcherProvider);
onReport(report => safeBackgroundReport(report, kind => console.warn('Dispatcher background failure', kind)));

// Only the generated Durable Object is new. Codeflare still owns fetch and scheduled.
export { default } from './index.ts';
export * from './index.ts';
export { FlueOperatorAgent } from 'virtual:flue/worker';
