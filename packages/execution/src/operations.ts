import { ManagerClient } from './http/manager.js';
import { validateBackend } from '@sacty/config/load';
import type { Secrets } from '@sacty/config/secrets';
import { parseJson } from '@sacty/contracts/json';
import { NotDispatched, type OperationLauncher, type ToolInput } from '@sacty/contracts/operations';
import { requireOutput, systemRunner, withDeadline, type Runner } from './cli.js';
import { inDocker } from './operations/docker.js';
import type { Visit } from './operations/environment.js';
import { limitOperations } from './operations/limit.js';
import { inPod } from './operations/pod.js';

export function launchOperation(secrets: Secrets): OperationLauncher {
  const local = localOperation(secrets);
  const remote = limitOperations((location, call, signal) =>
    new ManagerClient(location.backend).operate(call, signal),
  );
  return (location, call, signal) =>
    (location.backend.kind === 'manager' ? remote : local)(location, call, signal);
}

/** No checkout, agent session, credential mount, public port or configurable command. */
export function localOperation(
  secrets: Secrets,
  run: Runner = systemRunner,
  connected: () => boolean = () => true,
): OperationLauncher {
  return limitOperations(async (location, call, stop) => {
    // A client can disconnect while waiting for admission or while starting the container.
    if (!connected()) throw new NotDispatched();
    const { backend, registration, page } = location;
    const signal = withDeadline(stop, 125000);
    let started = false;
    let sidecar: Promise<unknown> | undefined;
    try {
      validateBackend(backend);
      const { secret, ...publicRegistration } = registration;
      const input: ToolInput = {
        registration: publicRegistration,
        call,
        ...(page && { target: { ...page, secret: page.mock_url ? '' : 'runtime' } }),
      };
      const visit: Visit = async (execute) => {
        if (registration.route === 'standard') {
          const token = page?.mock_url ? '' : await secrets(page?.secret ?? secret ?? '');
          await new Promise<void>((resolve, reject) => {
            let ready = '';
            sidecar = execute('proxy', {
              input: JSON.stringify({ input, token }),
              signal,
              onStdout(chunk) {
                ready += chunk.toString('ascii');
                if (ready === 'ready\n') resolve();
                else if (ready.length > 6) reject(new NotDispatched());
              },
            }).then(
              () => reject(new NotDispatched()),
              () => reject(new NotDispatched()),
            );
          });
        }
        signal.throwIfAborted();
        if (!connected() || (call.action === 'replace' && Date.now() >= call.until)) throw new NotDispatched();
        started = true;
        return parseJson(await requireOutput(execute('worker', { input: JSON.stringify({ input }), signal })));
      };
      if (backend.kind === 'docker') return await inDocker(location, visit, run, signal);
      if (backend.kind === 'kubernetes') return await inPod(location, visit, run, signal);
      throw new NotDispatched();
    } catch (error) {
      if (!started) throw new NotDispatched();
      throw error;
    } finally {
      await sidecar;
    }
  });
}
