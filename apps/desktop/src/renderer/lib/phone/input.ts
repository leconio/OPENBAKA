export type TouchPoint = { x: number; y: number };
export type TouchAction = 'down' | 'move' | 'up' | 'cancel';

// Keep a single move in flight. Slow IPC must replace intermediate positions,
// never build a queue which makes the phone keep moving after the pointer stops.
export class PhonePointer {
  private send: (action: TouchAction, point: TouchPoint) => Promise<unknown>;
  private error: (error: unknown) => void;
  private clock: { request: (run: FrameRequestCallback) => number; cancel: (id: number) => void };
  private tail = Promise.resolve();
  private pending?: TouchPoint;
  private last?: TouchPoint;
  private frame?: number;
  private busy = false;
  private closed = false;
  private failed = false;

  constructor(
    send: (action: TouchAction, point: TouchPoint) => Promise<unknown>,
    error: (error: unknown) => void,
    clock = {
      request: (run: FrameRequestCallback) => requestAnimationFrame(run),
      cancel: (id: number) => cancelAnimationFrame(id),
    },
  ) {
    this.send = send;
    this.error = error;
    this.clock = clock;
  }

  down(point: TouchPoint) {
    this.write('down', point);
  }
  move(point: TouchPoint) {
    if (this.closed || this.failed) return;
    this.pending = point;
    this.schedule();
  }
  private schedule() {
    if (this.frame !== undefined || this.busy || this.closed || this.failed || !this.pending) return;
    this.frame = this.clock.request(() => {
      this.frame = undefined;
      const point = this.pending;
      this.pending = undefined;
      if (point && !this.closed && !this.failed) this.write('move', point);
    });
  }
  private report(error: unknown) {
    if (this.failed) return;
    this.failed = true;
    this.pending = undefined;
    if (this.frame !== undefined) this.clock.cancel(this.frame);
    this.frame = undefined;
    // Cancel is safe even when a failed RPC may already have injected the down.
    if (this.last) void this.send('cancel', this.last).catch(() => {});
    this.error(error);
  }
  private write(action: TouchAction, point: TouchPoint) {
    this.busy = true;
    this.last = point;
    this.tail = this.tail
      .then(() => this.send(action, point))
      .then(
        () => {},
        (error) => this.report(error),
      )
      .finally(() => {
        this.busy = false;
        this.schedule();
      });
  }
  up(point: TouchPoint) {
    return this.finish('up', point);
  }
  cancel() {
    return this.finish('cancel', this.last);
  }
  private finish(action: 'up' | 'cancel', point?: TouchPoint) {
    if (this.closed) return this.tail;
    this.closed = true;
    this.pending = undefined;
    if (this.frame !== undefined) this.clock.cancel(this.frame);
    this.frame = undefined;
    this.tail = this.tail
      .then(async () => {
        if (!point || this.failed) return;
        if (action === 'up' && (point.x !== this.last?.x || point.y !== this.last?.y))
          await this.send('move', point);
        await this.send(action, point);
      })
      .catch((error) => this.report(error));
    return this.tail;
  }
}
