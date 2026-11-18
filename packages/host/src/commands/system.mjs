import { terminalStatuses } from '../../../shared/src/task-status.mjs';

export const methods = ['state', 'service.start', 'service.stop', 'service.restart'];

export async function handle(host, method, args = {}) {
  switch (method) {
    case 'state':
      return host.snapshot();
    case 'service.start':
      return host.startServices();
    case 'service.stop':
      return host.stopServices();
    case 'service.restart':
      if (
        args.confirmed !== true &&
        (host.manual ||
          host.takingOver ||
          host.state.tasks.some((task) => !terminalStatuses.has(task.status)))
      )
        return { confirmationRequired: true };
      await host.stopServices();
      return host.startServices();
  }
}
