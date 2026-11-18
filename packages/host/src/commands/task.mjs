import { t as tr } from '../../../i18n/src/index.mjs';
import { conversationTurns } from '../../../shared/src/conversations.mjs';
import { terminalStatuses as ended } from '../../../shared/src/task-status.mjs';
import { resumableIntervention } from '../task-intervention.mjs';

export const methods = [
  'task.helpLink',
  'task.submit',
  'draft.selectApk',
  'draft.removeApk',
  'task.attachment',
  'task.attachmentBytes',
  'task.steer',
  'task.queued.edit',
  'task.queued.editing',
  'task.queued.remove',
  'task.queued.move',
  'task.queued.steer',
  'task.stop',
  'task.answer',
  'task.confirm',
  'task.retry',
  'task.archive',
  'task.rename',
  'queue.pause',
  'queue.resume',
  'draft.save',
];

export async function handle(host, method, args) {
  switch (method) {
    case 'task.helpLink': {
      const task = host.activeTask;
      if (
        !task ||
        task.id !== args.id ||
        task.source === 'desktop' ||
        resumableIntervention(task, host) !== args.interventionId ||
        !task.intervention?.device
      )
        throw Error(tr('common.conversationHasMessage'));
      await host.sendInterventionLink(
        task,
        task.intervention,
        () => resumableIntervention(task, host) === args.interventionId,
        { replace: true },
      );
      return host.snapshot();
    }
    case 'task.submit':
      return host.enqueue({
        prompt: args.prompt,
        requestId: args.requestId,
        sessionId: args.sessionId,
        contextId: args.contextId,
        skillSelection: args.skillSelection,
        apkId: args.apkId,
        preserveDraft: !!args.preserveDraft,
        forceExecution: args.executionIntent === 'queued',
      });
    case 'draft.selectApk': {
      const selection = await host.appSetup.select(args.file, args.sessionId);
      host.changed();
      return selection;
    }
    case 'draft.removeApk':
      host.appSetup.removeSelection(args.id, args.sessionId);
      host.changed();
      return true;
    case 'task.attachment': {
      const task = host.state.tasks.find((item) => item.id === args.id);
      if (!task) throw new Error(tr('host.attachmentExistBelong'));
      const file = await host.attachments.materialize(task, args.attachmentId);
      return file.kind === 'image'
        ? { name: file.name, image: await host.attachments.image(task, file.id) }
        : { name: file.name, ...(await host.attachments.read(task, file.id)) };
    }
    case 'task.attachmentBytes': {
      const task = host.state.tasks.find((item) => item.id === args.id);
      if (!task) throw new Error(tr('host.attachmentExistBelong'));
      const file = await host.attachments.materialize(task, args.attachmentId);
      return { name: file.name, data: file.bytes.toString('base64') };
    }
    case 'task.steer':
      return host.steerTask(args);
    case 'task.queued.edit':
      return host.queuedMessages.edit(args);
    case 'task.queued.editing':
      return host.queuedMessages.editing(args);
    case 'task.queued.remove':
      return host.queuedMessages.remove(args);
    case 'task.queued.move':
      return host.queuedMessages.move(args);
    case 'task.queued.steer':
      return host.queuedMessages.steer(args);
    case 'task.stop':
      return host.stopTask(args.id);
    case 'task.answer':
      return host.replyToInput(args);
    case 'task.confirm':
      if (host.activeTask?.id !== args.id || host.activeTask.status !== 'waiting_confirmation')
        throw new Error(tr('host.actionAwaitingApproval'));
      if (host.pendingAnswer?.confirmationId || args.confirmationId) {
        const pending = host.pendingAnswer;
        if (
          !pending?.confirmationId ||
          pending.answered ||
          pending.taskId !== args.id ||
          pending.confirmationId !== args.confirmationId ||
          typeof args.allow !== 'boolean'
        )
          throw Error(tr('host.actionAwaitingApproval'));
        pending.answered = true;
        pending.resolve(args.allow);
        return true;
      }
      return host.answerTask(args.id, args.allow ? tr('host.localUserAllows') : tr('host.localUserDenied'));
    case 'task.retry': {
      const old = host.state.tasks.find((t) => t.id === args.id);
      if (!old) throw new Error(tr('host.taskFound'));
      host.state.draft = old.prompt;
      host.changed();
      return host.snapshot();
    }
    case 'task.archive': {
      const task = host.state.tasks.find((t) => t.id === args.id);
      const turns = conversationTurns(host.state.tasks, task);
      if (!task || turns.some((turn) => !ended.has(turn.status)))
        throw new Error(tr('host.archiveConversationCurrent'));
      const archived = !turns.every((turn) => turn.archived);
      for (const turn of turns) turn.archived = archived;
      await host.persist();
      host.changed();
      return host.snapshot();
    }
    case 'task.rename': {
      const task = host.state.tasks.find((t) => t.id === args.id);
      if (!task || !String(args.title).trim() || args.title.length > 60)
        throw new Error(tr('host.titlesContain1'));
      const title = args.title.trim();
      for (const turn of conversationTurns(host.state.tasks, task)) turn.title = title;
      const session = host.state.sessions.find((s) => s.id === task.sessionId);
      if (session) session.title = title;
      await host.persist();
      host.changed();
      return host.snapshot();
    }
    case 'queue.pause':
      host.queuePaused = true;
      host.changed();
      return host.snapshot();
    case 'queue.resume':
      if (host.queueNeedsReview && args.acknowledged !== true) throw new Error(tr('host.checkPhoneResuming'));
      if (host.queueNeedsReview) await host.persist();
      host.queueNeedsReview = false;
      host.queuePaused = false;
      host.changed();
      host.pump();
      return host.snapshot();
    case 'draft.save': {
      if (typeof args.sessionId === 'string') {
        const requested = args.skillSelection || { mode: 'auto' };
        host.skills.bind(requested);
        const skillSelection =
          requested.mode === 'selected' ? { mode: 'selected', id: requested.id } : { mode: requested.mode };
        const text = String(args.text || '');
        if (!host.state.conversationDrafts) {
          host.state.conversationDrafts = {};
          host.state.draft = '';
          host.state.draftSkill = { mode: 'auto' };
        }
        if (!text && skillSelection.mode === 'auto') delete host.state.conversationDrafts[args.sessionId];
        else
          host.state.conversationDrafts = {
            ...host.state.conversationDrafts,
            [args.sessionId]: { text, skillSelection },
          };
        await host.persist();
        return true;
      }
      if (args.skillSelection !== undefined) {
        host.skills.bind(args.skillSelection);
        host.state.draftSkill =
          args.skillSelection.mode === 'selected'
            ? { mode: 'selected', id: args.skillSelection.id }
            : { mode: args.skillSelection.mode };
        host.changed();
      }
      host.state.draft = String(args.text || '');
      await host.persist();
      return true;
    }
  }
}
