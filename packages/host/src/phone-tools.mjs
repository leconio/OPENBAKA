import { ACTION_TOOLS } from './mobile.mjs';
import { t as tr } from '../../i18n/src/index.mjs';
import {
  HOST_ACTION_TOOLS,
  HOST_READ_TOOLS,
  SETTINGS_PAGES,
  validateShortcut,
} from './android-shortcuts.mjs';
import { validateSelector } from './android-observation.mjs';
import { tapToolName } from './decision-model.mjs';

export const BATCH_TOOL = 'mobile_batch_commands';
export const PHONE_ACTION_TOOLS = new Set([...ACTION_TOOLS, ...HOST_ACTION_TOOLS]);
export const HOST_TOOLS = new Set([...HOST_ACTION_TOOLS, ...HOST_READ_TOOLS]);
export const selectorSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', minLength: 1 },
    identifier: { type: 'string', minLength: 1 },
    type: { type: 'string', minLength: 1 },
    exact: { type: 'boolean', default: true },
  },
  anyOf: [{ required: ['text'] }, { required: ['identifier'] }],
};
const textFieldSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    x: { type: 'integer', minimum: 0 },
    y: { type: 'integer', minimum: 0 },
    width: { type: 'integer', minimum: 1 },
    height: { type: 'integer', minimum: 1 },
  },
  required: ['x', 'y', 'width', 'height'],
};

export function validateTextReplacement(name, args) {
  if (name !== 'mobile_type_keys' || args.replace === undefined) return;
  const field = args.replace;
  if (
    !field ||
    Object.keys(field).length !== 4 ||
    textFieldSchema.required.some(
      (key) => !Number.isSafeInteger(field[key]) || field[key] < textFieldSchema.properties[key].minimum,
    ) ||
    typeof args.text !== 'string' ||
    !args.text.trim() ||
    args.text.length > 240 ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(args.text) ||
    (args.submit !== undefined && typeof args.submit !== 'boolean') ||
    Object.keys(args).some((key) => !['device', 'text', 'replace', 'submit', 'observe'].includes(key))
  )
    throw Error(tr('host.invalidPhoneTool'));
}
const hostTools = [
  {
    name: 'mobile_fill_saved_password',
    description:
      'Fill and submit the saved device PIN/password in a verified Android system credential prompt, including installation confirmation while the phone is already unlocked. Credentials stay in the native host; do not pass or ask for the password in chat. Returns whether input was submitted, not whether the app installed or the task succeeded. Reobserve the page and verify the result. For an app account login use its Android saved-password/autofill provider when available; the device lock password is not that account password. If no matching saved credential is available, explain the exact missing step and request_takeover for a usable user-operation link.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { device: { type: 'string' } },
      required: ['device'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'mobile_get_app_info',
    description:
      'Read one Android app name, installed status, versionName and versionCode from PackageManager for the current Android user, without opening any UI. Supply ONE precise packageName or exact app name. Names are matched locally; ambiguous names return only matching candidates. A missing name is not proof of absence: use the precise packageName to confirm installed=false. Prefer this to Settings search for factual version/installation queries; follow the user if they explicitly require a UI walkthrough. No app files, permissions, account data or full inventory are returned.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        device: { type: 'string' },
        packageName: { type: 'string', maxLength: 240 },
        name: { type: 'string', minLength: 1, maxLength: 160 },
      },
      required: ['device'],
      anyOf: [{ required: ['packageName'] }, { required: ['name'] }],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: tapToolName,
    description:
      'Tap one current visible target and return the fresh UI tree in the SAME call. For an explicit known label or identifier provide target: code resolves a unique exact match without a model. For semantic selection provide a goal; an optional configured decision model chooses among current controls. If uncertain, unavailable, or the page changed, the current tree is returned for your judgment. Follow the user task and check structuredContent.decision.acted before any further action.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        device: { type: 'string' },
        goal: { type: 'string', minLength: 1 },
        target: selectorSchema,
      },
      required: ['device'],
      anyOf: [{ required: ['target'] }, { required: ['goal'] }],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'mobile_get_device_info',
    description:
      'Read Android manufacturer, model, OS/API version, ABI and locale directly from system properties. Prefer this over navigating Settings for these facts. Cached for the current control connection; contains no hardware serial or account information.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { device: { type: 'string' } },
      required: ['device'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'mobile_open_settings',
    description:
      'Open a known Android Settings page directly, without navigating through menus or changing any setting. Uses a fixed navigation-only intent; returns a fresh UI tree by default.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        device: { type: 'string' },
        section: { type: 'string', enum: Object.keys(SETTINGS_PAGES) },
      },
      required: ['device', 'section'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'mobile_wait_for_element',
    description:
      'Wait locally until a visible enabled target appears with stable bounds, then return one fresh UI tree. Use instead of repeated model read/wait calls. Exact text/label or identifier, optionally narrowed by type; no regex or scripts. Timeout is a normal unmatched result, never a reason to replay an action.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        device: { type: 'string' },
        target: selectorSchema,
        timeoutMs: { type: 'integer', minimum: 1, default: 2000 },
      },
      required: ['device', 'target'],
    },
    annotations: { readOnlyHint: true },
  },
];
export const batchTool = {
  name: BATCH_TOOL,
  description:
    'Run known phone actions sequentially on one bound device in one call. For a tap on a following page, provide target (exact text/identifier, optionally type); the host waits for a unique stable visible target and locates it locally. Every step checks device, cancellation, input method and lock state. Stops on error, missing or ambiguous targets, returning completed steps and a fresh observation. Optional waitFor and timeoutMs wait for the final destination. Inspect partial results before continuing; completed actions are never retried.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      device: { type: 'string' },
      steps: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', enum: [...PHONE_ACTION_TOOLS] },
            arguments: {
              type: 'object',
              description:
                'The selected tool arguments. For a focused image-mode search field, mobile_type_keys accepts text, replace: {x,y,width,height} (the field bounds in device pixels), and submit: true. It replaces the field, verifies the full text in those bounds, and submits only if verified.',
            },
            target: selectorSchema,
            timeoutMs: { type: 'integer', minimum: 1 },
          },
          required: ['name', 'arguments'],
        },
      },
      listElementsAtEnd: { type: 'boolean', default: true },
      waitFor: selectorSchema,
      timeoutMs: { type: 'integer', minimum: 1 },
    },
    required: ['device', 'steps'],
  },
};

export function phoneToolDefinitions(tools) {
  return [
    ...[...tools, ...hostTools].map((tool) =>
      PHONE_ACTION_TOOLS.has(tool.name)
        ? {
            ...tool,
            description:
              tool.description +
              (tool.name === 'mobile_type_keys'
                ? ' In image mode, after focusing a text field, supply replace with the bounds of only that field in current device pixels. This selects all, replaces the value and verifies the full text locally. Set submit=true to press Enter after verification.'
                : '') +
              ' The host also returns a fresh compact screen observation after this action by default. Reuse the latest accessibility or OCR references. Request a screenshot when the target is ambiguous or absent. Set observe=false when you do not need an observation.',
            inputSchema: {
              ...tool.inputSchema,
              properties: {
                ...tool.inputSchema.properties,
                ...(tool.name === 'mobile_type_keys' && {
                  replace: textFieldSchema,
                  submit: { type: 'boolean' },
                }),
                observe: { type: 'boolean', default: true },
              },
            },
          }
        : tool,
    ),
    batchTool,
  ];
}

const invalid = () => new Error(tr('host.invalidPhoneBatch'));
export function validateBatch(args, device) {
  if (
    !Array.isArray(args.steps) ||
    args.steps.length < 1 ||
    (args.listElementsAtEnd !== undefined && typeof args.listElementsAtEnd !== 'boolean') ||
    Object.keys(args).some(
      (key) => !['device', 'steps', 'listElementsAtEnd', 'waitFor', 'timeoutMs'].includes(key),
    )
  )
    throw invalid();
  if (args.waitFor) {
    if (args.listElementsAtEnd === false) throw invalid();
    validateWait({ target: args.waitFor, timeoutMs: args.timeoutMs });
  } else if (args.waitFor !== undefined || args.timeoutMs !== undefined) throw invalid();
  const steps = args.steps.map((step) => {
    if (
      !step ||
      !PHONE_ACTION_TOOLS.has(step.name) ||
      !step.arguments ||
      typeof step.arguments !== 'object' ||
      Array.isArray(step.arguments) ||
      Object.keys(step).some((key) => !['name', 'arguments', 'target', 'timeoutMs'].includes(key)) ||
      (step.arguments.device !== undefined && step.arguments.device !== device) ||
      Object.hasOwn(step.arguments, 'observe')
    )
      throw invalid();
    try {
      validateShortcut(step.name, step.arguments);
      validateTextReplacement(step.name, step.arguments);
      if (step.target !== undefined) {
        if (
          ![
            'mobile_click_on_screen_at_coordinates',
            'mobile_double_tap_on_screen',
            'mobile_long_press_on_screen_at_coordinates',
          ].includes(step.name) ||
          ['x', 'y', 'ref'].some((key) => Object.hasOwn(step.arguments, key))
        )
          throw invalid();
        validateWait({ target: step.target, timeoutMs: step.timeoutMs });
      } else if (step.timeoutMs !== undefined) throw invalid();
    } catch {
      throw invalid();
    }
    return {
      name: step.name,
      arguments: { ...step.arguments, device },
      ...(step.target ? { target: { ...step.target }, timeoutMs: step.timeoutMs || 2000 } : {}),
    };
  });
  return steps;
}

export function validateWait(args) {
  try {
    validateSelector(args.target);
    if (args.timeoutMs !== undefined && (!Number.isSafeInteger(args.timeoutMs) || args.timeoutMs < 1))
      throw invalid();
    if (Object.keys(args).some((key) => !['target', 'timeoutMs', 'device'].includes(key))) throw invalid();
  } catch {
    throw Error(tr('host.invalidPhoneTarget'));
  }
}
