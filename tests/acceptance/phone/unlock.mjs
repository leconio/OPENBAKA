import assert from 'node:assert/strict';

// One authorized attempt. The credential is read without terminal echo, passed
// to DeviceManager's private stdin channel, and never persisted or logged.
export async function prepareTestPhone(device, serial) {
  let status = await device.startControl(serial);
  if (status.locked === true && process.env.KAKA_TEST_UNLOCK_STDIN === '1') {
    assert.ok(process.stdin.isTTY, 'A private raw-mode terminal is required for unlock input');
    process.stdin.setRawMode(true);
    process.stdin.resume();
    console.log('UNLOCK_STDIN_READY');
    let password;
    try {
      password = await new Promise((resolve, reject) => {
        let value = '';
        const read = (chunk) => {
          for (const char of chunk.toString()) {
            if (char === '\r' || char === '\n') {
              process.stdin.off('data', read);
              resolve(value);
              return;
            }
            if (char === '\u0003') {
              process.stdin.off('data', read);
              reject(Error('Unlock entry canceled'));
              return;
            }
            if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
            else if (/\d/.test(char) && value.length < 16) value += char;
          }
        };
        process.stdin.on('data', read);
      });
    } finally {
      process.stdin.setRawMode(false);
      process.stdin.pause();
    }
    try {
      status = await device.unlock(serial, password, { identity: await device.identity(serial) });
    } finally {
      password = null;
    }
  }
  assert.equal(status.locked, false, 'The test phone is locked; no automatic retry was attempted');
  assert.equal(status.screenOff, true);
  return status;
}
