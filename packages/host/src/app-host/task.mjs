import { queueMethods } from './task/queue.mjs';
import { dialogueMethods } from './task/dialogue.mjs';
import { lifecycleMethods } from './task/lifecycle.mjs';
import { contextMethods } from './task/context.mjs';

export const taskMethodBindings = {
  ...queueMethods,
  ...dialogueMethods,
  ...lifecycleMethods,
  ...contextMethods,
};
