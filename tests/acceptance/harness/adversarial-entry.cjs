const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cp = require('node:child_process');
const { randomUUID } = require('node:crypto');
if (process.env.KAKA_ADVERSARIAL_QA !== '1') throw Error('Explicit isolated QA opt-in required');
const project = path.resolve(__dirname, '../../..');
const target = path.join(project, 'dist/packages/host/src/child.mjs');
const fork = cp.fork;
cp.fork = function (file, args, options) {
  const selected = path.resolve(file) === target;
  if (selected)
    options = {
      ...options,
      env: { ...options.env, KAKA_ADVERSARIAL_QA: '1' },
      execArgv: ['--import', pathToFileURL(path.join(__dirname, 'adversarial-host-hook.mjs')).href],
    };
  const child = fork.call(this, file, args, options);
  if (selected)
    globalThis.__adversarialRpc = (method, args = {}) =>
      new Promise((resolve, reject) => {
        const id = 'qa-' + randomUUID();
        const timer = setTimeout(() => {
          child.off('message', listen);
          reject(Error('QA RPC timeout: ' + method));
        }, 25000);
        const listen = (m) => {
          if (m.type !== 'result' || m.id !== id) return;
          clearTimeout(timer);
          child.off('message', listen);
          m.error ? reject(Error(m.error)) : resolve(m.value);
        };
        child.on('message', listen);
        child.send({ type: 'command', id, method, args });
      });
  return child;
};
require(path.join(project, 'dist/apps/desktop/main/index.cjs'));
