import { NotDispatched, type OperationLauncher } from '@sacty/contracts/operations';
import { outbound } from '@sacty/system/outbound';
import { withDeadline } from '../cli.js';

const maxQueueMs = 30_000;

// Each invocation starts a different worker. A process-local limiter in the
// worker alone would miss concurrent tasks. Reserve the worst case here:
// Confluence reads the page and draft, may PUT and run two conflict checks.
// A field needs one GET, or GET / PATCH / GET. No adapter retries a write.
const costs = {
  confluence: { inspect: 2, reconcile: 2, replace: 5 },
  'json-field': { inspect: 1, reconcile: 1, replace: 3 },
} as const;

export function limitOperations(launch: OperationLauncher): OperationLauncher {
  return async (location, call, signal) => {
    const { registration, page } = location;
    const { adapter, resource } = registration;
    const { action, until } = call;
    let started = false;
    try {
      const target = page ? page.mock_url || page.site : resource;
      const wait = action === 'replace' ? Math.max(0, Math.min(maxQueueMs, until - Date.now())) : maxQueueMs;
      const deadline = withDeadline(signal, wait);
      return await outbound(
        adapter,
        target,
        () => {
          if (action === 'replace' && Date.now() >= until) throw new NotDispatched();
          started = true;
          return launch(location, call, signal);
        },
        { signal: deadline, reserveUntilDone: costs[adapter][action] },
      );
    } catch (error) {
      if (!started) throw new NotDispatched();
      throw error;
    }
  };
}
