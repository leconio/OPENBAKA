import { createHmac, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const derive = promisify(pbkdf2);
export const random = (length) => randomBytes(length).toString('base64url');
export const roomKey = /^[A-Za-z0-9_-]{24}$/;

export function equal(a, b) {
  const first = Buffer.from(a);
  const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

export const signing = (key) => {
  const signature = (input) => createHmac('sha256', key).update(input).digest('base64url');
  return {
    viewer: (room, address) => signature('viewer:' + room + ':' + address).slice(0, 24),
    issue(value) {
      const payload = Buffer.from(JSON.stringify(value)).toString('base64url');
      return payload + '.' + signature(payload);
    },
    read(value) {
      const [payload, mac, extra] = value.split('.');
      if (!payload || !mac || extra || !equal(signature(payload), mac)) return null;
      const ticket = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return ['host', 'guest'].includes(ticket.role) &&
        roomKey.test(ticket.room) &&
        roomKey.test(ticket.nonce) &&
        ticket.exp > Date.now()
        ? ticket
        : null;
    },
  };
};

export async function verifier(value, salt) {
  return (await derive(value, Buffer.from(salt, 'base64url'), 100000, 32, 'sha256')).toString('base64url');
}

export function openRooms(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      device TEXT NOT NULL,
      salt TEXT NOT NULL,
      verifier TEXT NOT NULL,
      expires INTEGER NOT NULL,
      control INTEGER NOT NULL,
      failures INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      guest TEXT,
      offers TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS room_expiry ON rooms(expires);
  `);
  const insert = db.prepare('INSERT INTO rooms(id,device,salt,verifier,expires,control) VALUES(?,?,?,?,?,?)');
  const find = db.prepare('SELECT * FROM rooms WHERE id=? AND expires>?');
  const addFailure = db.prepare(`
    UPDATE rooms SET failures=failures+1,
      locked_until=CASE WHEN failures>=4 THEN ? ELSE locked_until END
    WHERE id=? AND guest IS NULL
  `);
  const resetFailures = db.prepare('UPDATE rooms SET failures=0, locked_until=0 WHERE id=?');
  const addOffer = db.prepare('UPDATE rooms SET offers=? WHERE id=?');
  const bind = db.prepare("UPDATE rooms SET guest=?, offers='[]' WHERE id=?");
  const remove = db.prepare('DELETE FROM rooms WHERE id=?');
  const expire = db.prepare('DELETE FROM rooms WHERE expires<=?');
  const active = (id) => find.get(id, Date.now());
  return {
    active,
    create: (id, device, salt, password, expires, control) =>
      insert.run(id, device, salt, password, expires, Number(control)),
    fail: (id) => addFailure.run(Date.now() + 60000, id),
    reset: (id) => resetFailures.run(id),
    offer(id, nonce) {
      const row = active(id);
      if (!row) return false;
      if (row.guest) return row.guest === nonce;
      const offers = JSON.parse(row.offers);
      if (!offers.includes(nonce)) addOffer.run(JSON.stringify([...offers.slice(-31), nonce]), id);
      return true;
    },
    consume(id, nonce) {
      const row = active(id);
      if (!row) return 'ended';
      if (row.guest) return row.guest === nonce ? 'bound' : 'wrong';
      if (!JSON.parse(row.offers).includes(nonce)) return 'wrong';
      bind.run(nonce, id);
      return 'bound';
    },
    remove: (id) => remove.run(id),
    expire: () => expire.run(Date.now()),
    checkpoint: () => db.exec('PRAGMA wal_checkpoint(TRUNCATE)'),
    close: () => db.close(),
  };
}
