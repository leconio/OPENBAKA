import { agentMethods } from './phone/agent.mjs';
import { actionMethods } from './phone/action.mjs';
import { sessionMethods } from './phone/session.mjs';
import { experienceMethods } from './phone/experience.mjs';

export const phoneMethods = {
  ...agentMethods,
  ...actionMethods,
  ...sessionMethods,
  ...experienceMethods,
};
