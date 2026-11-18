export type OnboardingStep = 'welcome' | 'model' | 'phone' | 'done';
export type OnboardingCompletion = 'model' | 'phone';
export type ModelReadinessStatus = 'ready' | 'unverified' | 'missing';
export type PhoneReadinessStatus = 'ready' | 'excluded' | 'unauthorized' | 'offline' | 'missing';

export type OnboardingState = {
  version: number;
  step: OnboardingStep;
  completed: OnboardingCompletion[];
  skipped: boolean;
};

export const ONBOARDING_STEPS: OnboardingStep[];
export const ONBOARDING_COMPLETIONS: OnboardingCompletion[];

export function normalizeOnboarding(value: any): OnboardingState;
export function migrateOnboardingDone(saved: any): boolean;
export function modelReadiness(state: any): { status: ModelReadinessStatus; model: any };
export function phoneReadiness(state: any): { status: PhoneReadinessStatus; devices: any[] };
export function onboardingSummary(state: any): {
  model: { status: ModelReadinessStatus; model: any };
  phone: { status: PhoneReadinessStatus; devices: any[] };
};
export function nextOnboardingStep(step: string): OnboardingStep;
export function previousOnboardingStep(step: string): OnboardingStep;
