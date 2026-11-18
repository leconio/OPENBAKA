import { normalizeOnboarding } from '../../../shared/src/onboarding.mjs';

export const methods = ['onboarding.progress', 'onboarding.done'];

export async function handle(host, method, args) {
  switch (method) {
    case 'onboarding.progress':
      host.state.onboarding = normalizeOnboarding({
        ...host.state.onboarding,
        step: typeof args.step === 'string' ? args.step : host.state.onboarding?.step,
        completed: Array.isArray(args.completed) ? args.completed : host.state.onboarding?.completed,
        skipped: typeof args.skipped === 'boolean' ? args.skipped : host.state.onboarding?.skipped,
      });
      await host.persist();
      host.changed();
      return host.snapshot();
    case 'onboarding.done':
      host.state.onboarding = {
        ...normalizeOnboarding({
          ...host.state.onboarding,
          completed: Array.isArray(args.completed) ? args.completed : host.state.onboarding?.completed,
        }),
        step: 'done',
        skipped: args.skipped === true,
      };
      host.state.onboardingDone = true;
      await host.persist();
      host.changed();
      return host.snapshot();
  }
}
