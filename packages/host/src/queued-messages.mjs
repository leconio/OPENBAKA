import { randomUUID } from 'node:crypto';
import { t as tr } from '../../i18n/src/index.mjs';
import { now, publicTask } from './storage.mjs';
import { taskReceipt } from './task-receipts.mjs';

export class QueuedMessages {
  constructor(host) {
    this.host = host;
    this.busy = 0;
    this.chain = Promise.resolve();
    this.stopped = new WeakSet();
  }
  stopConversation(task) {
    this.stopped.add(task);
  }
  restoreQueued(task, index, owner) {
    if (owner && (owner.sessionId || owner.id) === (task.sessionId || task.id) && this.stopped.has(owner)) {
      task.status = 'canceled';
      task.endedAt ||= now();
      task.question = null;
    }
    if (!this.host.state.tasks.includes(task))
      this.host.state.tasks.splice(Math.min(index, this.host.state.tasks.length), 0, task);
  }
  mutate(operation) {
    this.busy++;
    const work = this.chain.catch(() => {}).then(operation);
    this.chain = work;
    return work.finally(() => {
      this.busy--;
      this.host.changed();
      if (!this.busy && !this.host.closing) this.host.pump();
    });
  }
  get(id) {
    const task = this.host.state.tasks.find((entry) => entry.id === id);
    if (!task || task.status !== 'queued' || task === this.host.activeTask)
      throw Error(tr('common.messageHasStarted'));
    return task;
  }
  edit({ id, text }) {
    return this.mutate(async () => {
      const task = this.get(id),
        previous = task.prompt,
        editing = task.queueEditing;
      if (task.scheduled) throw Error(tr('host.editAutomatedTasks'));
      if (typeof text !== 'string' || !text.trim()) throw Error(tr('common.enterMessageBetween'));
      task.prompt = text.trim();
      task.queueEditing = false;
      this.host.dialogue.cancel(task);
      const coordinated = this.host.dialogue.prepare(task);
      try {
        await this.host.persist();
      } catch (error) {
        task.prompt = previous;
        task.queueEditing = editing;
        if (!editing && task.coordination) {
          this.host.dialogue.prepare(task);
          void this.host.dialogue.respond(task);
        }
        throw error;
      }
      if (coordinated) void this.host.dialogue.respond(task);
      return publicTask(task);
    });
  }
  editing({ id, editing }) {
    return this.mutate(async () => {
      const task = this.get(id),
        previous = task.queueEditing;
      if (editing && task.scheduled) throw Error(tr('host.editAutomatedTasks'));
      task.queueEditing = !!editing;
      if (editing) this.host.dialogue.cancel(task);
      const coordinated = !editing && task.coordination && this.host.dialogue.prepare(task);
      try {
        await this.host.persist();
      } catch (error) {
        task.queueEditing = previous;
        throw error;
      }
      if (coordinated) void this.host.dialogue.respond(task);
      return publicTask(task);
    });
  }
  remove({ id }) {
    return this.mutate(async () => {
      const host = this.host,
        task = this.get(id),
        owner = host.activeTask,
        index = host.state.tasks.indexOf(task);
      if (task.scheduled) {
        await host.stopTask(id);
        return true;
      }
      host.state.tasks.splice(index, 1);
      try {
        await host.persist();
      } catch (error) {
        this.restoreQueued(task, index, owner);
        throw error;
      }
      host.dialogue.cancel(task);
      return true;
    });
  }
  move({ id, direction }) {
    return this.mutate(async () => {
      if (!['up', 'down'].includes(direction)) throw Error(tr('common.invalidAction'));
      const host = this.host,
        task = this.get(id);
      const queue = [...host.state.tasks]
        .reverse()
        .filter((entry) => entry.sessionId === task.sessionId && entry.status === 'queued');
      const offset = queue.indexOf(task) + (direction === 'up' ? -1 : 1),
        neighbor = queue[offset];
      if (!neighbor) return false;
      const a = host.state.tasks.indexOf(task),
        b = host.state.tasks.indexOf(neighbor);
      [host.state.tasks[a], host.state.tasks[b]] = [host.state.tasks[b], host.state.tasks[a]];
      try {
        await host.persist();
      } catch (error) {
        const current = host.state.tasks.indexOf(task),
          currentNeighbor = host.state.tasks.indexOf(neighbor);
        if (current !== -1 && currentNeighbor !== -1)
          [host.state.tasks[current], host.state.tasks[currentNeighbor]] = [
            host.state.tasks[currentNeighbor],
            host.state.tasks[current],
          ];
        // Another admission may already have captured the tentative order.
        await host.checkpointQueue();
        throw error;
      }
      return true;
    });
  }
  steer({ id }) {
    return this.mutate(async () => {
      const host = this.host;
      // A lost RPC response or double click must not submit the same message twice.
      for (const task of host.state.tasks) {
        const existing = task.updates?.find((update) => update.requestId === id);
        if (existing) return { mode: 'steer', update: existing };
      }
      const queued = this.get(id),
        task = host.activeTask;
      if (queued.queueEditing) throw Error(tr('host.saveCancelMessage'));
      if (
        !task ||
        task.source !== queued.source ||
        task.channelId !== queued.channelId ||
        task.origin?.conversationId !== queued.origin?.conversationId ||
        task.sessionId !== queued.sessionId ||
        task.status !== 'running' ||
        task.acceptingUpdates !== true ||
        host.manual ||
        host.taskAbort?.signal.aborted
      )
        throw Error(tr('host.taskCannotReceive'));
      if (queued.scheduled) throw Error(tr('host.editAutomatedTasks'));
      if (task.source && task.source !== 'desktop') {
        host.channels.assertActive(task);
        host.channels.assertActive(queued);
      }
      if (queued.apk) throw Error(tr('host.messageIncludesInstaller'));
      const screen = queued.contextScreen;
      if (screen && (!task.model.vision || !task.devices?.deviceIds?.includes(screen.serial)))
        throw Error(tr('host.attachmentsNeedImage'));
      const index = host.state.tasks.indexOf(queued),
        previousRoute = task.route;
      const update = {
        id: randomUUID(),
        requestId: queued.id,
        text: queued.prompt,
        createdAt: now(),
        status: 'sending',
        contextScreen: screen || null,
        attachments: queued.attachments || [],
        receipt: taskReceipt('steer'),
      };
      const coordinated = host.dialogue.prepare(task, update, { force: 'steer' });
      const files = update.attachments.filter(
        (file) => !task.attachments?.some((entry) => entry.id === file.id),
      );
      task.updates ||= [];
      task.attachments ||= [];
      task.updates.push(update);
      task.attachments.push(...files);
      if (queued.route) task.route = queued.route;
      host.state.tasks.splice(index, 1);
      const restore = () => {
        task.updates = task.updates.filter((entry) => entry !== update);
        task.attachments = task.attachments.filter((file) => !files.includes(file));
        if (task.route === queued.route) task.route = previousRoute;
        this.restoreQueued(queued, index, task);
      };
      try {
        await host.persist();
      } catch (error) {
        restore();
        throw error;
      }
      try {
        host.changed();
        void host.dialogue.respond(task, update);
        if (coordinated) {
          host.dialogue.cancel(queued);
          return { mode: 'steer', update };
        }
        await host.dispatchTaskUpdate(task, update, { clearDraft: false });
        return { mode: 'steer', update };
      } catch (error) {
        if (
          ['TASK_FINISHING', 'UPDATE_NOT_SUBMITTED'].includes(error.code) &&
          !this.stopped.has(task) &&
          !host.taskAbort?.signal.aborted &&
          !['stopping', 'canceled'].includes(task.status)
        ) {
          // Definite non-submission: keep the original queued item and its identity.
          restore();
          await host.persist();
          return { mode: 'queued', task: publicTask(queued) };
        }
        if (['TASK_FINISHING', 'UPDATE_NOT_SUBMITTED'].includes(error.code)) {
          update.status = 'canceled';
          await host.persist();
        }
        // Unknown submissions remain on the running turn; replay could duplicate actions.
        throw error;
      }
    });
  }
}
