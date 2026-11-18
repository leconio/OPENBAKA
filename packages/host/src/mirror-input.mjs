// scrcpy v5 control messages. Positions use the encoded video dimensions;
// the server maps these to the device display, including rotation and scaling.
export function mirrorInputMessage(input, width, height) {
  if (input.type === 'key') {
    const key = { BACK: 4, HOME: 3, APP_SWITCH: 187 }[input.button];
    if (!Number.isInteger(key)) throw Error('Invalid mirror key');
    const down = Buffer.alloc(14);
    down.writeUInt32BE(key, 2);
    const up = Buffer.from(down);
    up[1] = 1;
    return Buffer.concat([down, up]);
  }
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 16384 ||
    height > 16384 ||
    !Number.isFinite(input.x) ||
    !Number.isFinite(input.y) ||
    input.x < 0 ||
    input.x > 1 ||
    input.y < 0 ||
    input.y > 1
  )
    throw Error('Invalid mirror position');
  const x = Math.min(width - 1, Math.round(input.x * width));
  const y = Math.min(height - 1, Math.round(input.y * height));
  if (input.type === 'touch') {
    const action = { down: 0, up: 1, move: 2, cancel: 3 }[input.action];
    if (!Number.isInteger(action)) throw Error('Invalid mirror touch');
    const packet = Buffer.alloc(32);
    packet[0] = 2;
    packet[1] = action;
    packet.writeBigUInt64BE(0xfffffffffffffffen, 2);
    packet.writeUInt32BE(x, 10);
    packet.writeUInt32BE(y, 14);
    packet.writeUInt16BE(width, 18);
    packet.writeUInt16BE(height, 20);
    packet.writeUInt16BE(action === 1 || action === 3 ? 0 : 65535, 22);
    return packet;
  }
  if (input.type === 'scroll' && Number.isFinite(input.dx) && Number.isFinite(input.dy)) {
    const packet = Buffer.alloc(21);
    packet[0] = 3;
    packet.writeUInt32BE(x, 1);
    packet.writeUInt32BE(y, 5);
    packet.writeUInt16BE(width, 9);
    packet.writeUInt16BE(height, 11);
    const fixed = (value) => Math.max(-32768, Math.min(32767, Math.round(value * 2048)));
    packet.writeInt16BE(fixed(input.dx), 13);
    packet.writeInt16BE(fixed(input.dy), 15);
    return packet;
  }
  throw Error('Invalid mirror input');
}

export function writeMirrorInput(session, packet) {
  if (!session.control?.writable || session.controller.signal.aborted)
    return Promise.reject(Error('Mirror control ended'));
  return new Promise((resolve, reject) => {
    session.control.write(packet, (error) => (error ? reject(error) : resolve()));
  });
}
