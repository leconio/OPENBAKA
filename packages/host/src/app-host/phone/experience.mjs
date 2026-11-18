import { randomUUID } from 'node:crypto';
import { t as tr } from '../../../../i18n/src/index.mjs';
import { appExperienceNext, appExperiencePage, appExperienceUpdatePending } from '../../app-experience.mjs';
import { formatObservation } from '../../android-observation.mjs';
import { androidPageState } from '../../android-page-state.mjs';
import {
  phoneObservationForPackage,
  readPhoneFocus,
  validObservationPackage,
} from '../../phone-observation.mjs';
import { ended } from '../context.mjs';

const READ = 'mobile_list_elements_on_screen';
const unavailable = (status) =>
  Object.assign(Error(tr('host.appExperienceUnavailable')), {
    code: 'PHONE_PAGE_CHANGED',
    appExperienceStatus: status,
  });
const respond = (receipt, observation) => ({
  content: [{ type: 'text', text: JSON.stringify(receipt) }, ...(observation?.content || [])],
  structuredContent: { ...observation?.structuredContent, appExperience: receipt },
});

export function appExperienceEvidence(host, task, device, result) {
  const ui = result.structuredContent?.uiSnapshot;
  if (!result.isError && ui?.backend === 'image') {
    const snapshot = host.imageReader?.observedSnapshot?.(task.id, device, ui.prefix);
    return { snapshot, state: snapshot && androidPageState(snapshot.elements) };
  }
  return {
    snapshot:
      !result.isError && ui?.backend === 'android-rpc'
        ? host.mobile.fastReader?.observedSnapshot?.(device, ui.prefix)
        : null,
    state: result.structuredContent?.pageState,
  };
}

export const experienceMethods = {
  async appExperienceCall(task, name, args, ownership) {
    const experience = this.appExperience;
    const signal = this.taskAbort.signal;
    const binding = experience.binding(task, this.state);
    const check = () => {
      signal.throwIfAborted();
      if (
        this.activeTask !== task ||
        ended.has(task.status) ||
        this.closing ||
        this.manual ||
        this.takingOver ||
        (this.ownershipRevision || 0) !== ownership
      )
        throw unavailable('control_changed');
      if (!experience.sameBinding(binding, experience.binding(task, this.state)))
        throw unavailable('scope_changed');
      if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
    };
    check();
    const { device } = this.phoneArguments(task, READ, args);
    const focus = async (packageName) => {
      check();
      const mode = phoneObservationForPackage(this.state.settings || {}, packageName);
      if (mode === 'accessibility' && !this.mobile.fastReader?.enabled?.())
        throw unavailable('observation_unavailable');
      const found = await readPhoneFocus(this.device, device, signal).catch(() => null);
      check();
      if (found?.locked || found?.packageName !== packageName) throw unavailable('different_app');
      return { ...found, mode };
    };
    const read = async (packageName, guard = check) => {
      const initial = await focus(packageName);
      let page;
      const verifyObservation = async (result, route) => {
        const current = await focus(packageName);
        if (route?.mode !== initial.mode || current.mode !== initial.mode || current.key !== initial.key)
          throw unavailable('page_changed');
        guard();
        if (!result) return;
        const { snapshot, state } = appExperienceEvidence(this, task, device, result);
        const candidate = appExperiencePage(snapshot, state);
        if (
          candidate?.packageName !== packageName ||
          candidate.mode !== initial.mode ||
          !candidate.settled ||
          !candidate.fingerprint ||
          (candidate.frame && (candidate.frame.focus !== initial.key || candidate.frame.backend !== 'adb')) ||
          result.isError
        ) {
          // A cold MCP read can start the Android reader, but its unverified
          // contents must stay out of the tool reply and the task's history.
          return { content: [], isError: result.isError === true };
        }
        page = candidate;
        return {
          content: [
            {
              type: 'text',
              text: formatObservation(snapshot, 'text', (element) => element.package === packageName),
            },
          ],
          structuredContent: {
            uiSnapshot: {
              backend: result.structuredContent.uiSnapshot.backend,
              prefix: snapshot.prefix,
              settled: true,
            },
            pageState: { kind: 'ready' },
          },
        };
      };
      const options = { automatic: true, skipPassword: true, guard, verifyObservation };
      let observation = await this.phoneCall(task, READ, { device }, options);
      if (
        !observation.isError &&
        (!page || (page.mode === 'image' && experience.trace(task, device, ownership, binding)?.pending))
      ) {
        page = null;
        observation = await this.phoneCall(task, READ, { device }, options);
      }
      guard();
      if (!page) throw unavailable('observation_unavailable');
      return { page, observation, focus: initial };
    };

    if (name === 'mobile_report_app_experience') {
      if (!validObservationPackage(args.packageName) || appExperienceUpdatePending(task))
        return respond({ eligible: false, reason: 'task_ineligible' });
      try {
        await read(args.packageName);
        const app = await this.device.getAppInfo(device, args.packageName, signal).catch(() => null);
        check();
        return respond(experience.report(task, device, ownership, args, app?.versionCode ?? null, binding));
      } catch (error) {
        signal.throwIfAborted();
        if (!error.appExperienceStatus) throw error;
        return respond({ eligible: false, reason: error.appExperienceStatus });
      }
    }

    await experience.initialize();
    await experience.chain;
    check();
    const row = experience.find(binding.scope, args.id);
    const trace = row?.enabled && experience.trace(task, device, ownership, binding);
    if (!trace) return respond({ status: 'unavailable', completed: 0 });
    const previous = args.step === undefined ? null : trace.guide;
    if (
      args.step !== undefined &&
      (!previous ||
        previous.id !== row.id ||
        previous.token !== args.step ||
        previous.revision !== row.revision)
    )
      return respond({ status: 'step_expired', completed: 0 });
    // Consume before waiting on the phone or on any validation.
    trace.guide = null;
    const updates = previous?.updates ?? (task.updates?.length || 0);
    const checkCurrent = () => {
      check();
      if (this.runtime?.activeRuns?.get(task.id)?.open !== true) throw unavailable('task_changed');
      if (!experience.isCurrent(binding.scope, row.id, row.revision)) throw unavailable('experience_changed');
      if (appExperienceUpdatePending(task) || updates !== (task.updates?.length || 0))
        throw unavailable('task_changed');
    };
    const beforeDispatch = async () => {
      checkCurrent();
      const currentFocus = await focus(row.packageName);
      if (currentFocus.key !== previous.focusKey || currentFocus.mode !== previous.mode)
        throw unavailable('page_changed');
      if (previous.frame) {
        const current = await this.imageReader.frame(device, signal, 'adb', previous.focusKey);
        if (!this.imageReader.samePage(previous.frame, current)) {
          if (!previous.targetRect) throw unavailable('page_changed');
          await this.imageReader.validateTarget(
            previous.frame,
            device,
            previous.targetRect,
            signal,
            previous.focusKey,
          );
        }
      } else {
        const current = await this.mobile.fastReader.preflight(device, { signal });
        if (current?.health !== 'ready' || current.digest !== previous.fingerprint)
          throw unavailable('page_changed');
      }
      const checked = await focus(row.packageName);
      if (checked.key !== previous.focusKey || checked.mode !== previous.mode)
        throw unavailable('page_changed');
      checkCurrent();
    };
    const receipt = (status, completed) => {
      task.appExperience = {
        id: row.id,
        title: row.title,
        packageName: row.packageName,
        sourceTaskId: row.sourceTaskId,
        status: status === 'reached' || status === 'step_ready' ? 'reused' : 'fallback',
        completed,
        verifiedAt: row.verifiedAt,
      };
      this.changed();
    };
    let outcome = previous ? 'not_sent' : undefined;
    try {
      checkCurrent();
      if (previous) {
        // The worker explicitly chose the single step offered on the last live page.
        const reply = await this.phoneCall(
          task,
          previous.action.name,
          { device, ...previous.action.args },
          {
            observe: false,
            guard: checkCurrent,
            beforeDispatch,
          },
        );
        outcome =
          !reply.isError && reply.structuredContent?.action?.outcome === 'confirmed'
            ? 'confirmed'
            : 'unknown';
      }
      let current = await read(row.packageName, checkCurrent);
      checkCurrent();
      if (outcome === 'unknown') {
        receipt('action_unverified', previous.completed);
        return respond(
          { status: 'action_unverified', completed: previous.completed, outcome },
          current.observation,
        );
      }
      let nextStep = appExperienceNext(row, current.page, previous);
      if (nextStep.status === 'page_changed' && current.page.mode === 'image') {
        current = await read(row.packageName, checkCurrent);
        nextStep = appExperienceNext(row, current.page, previous);
      }
      const { status, completed, plan } = nextStep;
      if (status === 'reached') trace.guideReached = true;
      if (completed || status !== 'step_ready') receipt(status, completed);
      let next;
      if (plan) {
        const token = randomUUID();
        trace.guide = {
          ...plan,
          token,
          id: row.id,
          revision: row.revision,
          focusKey: current.focus.key,
          mode: current.page.mode,
          frame: current.page.frame,
          targetRect:
            current.page.frame && current.page.elements.find((el) => el.ref === plan.action.args.ref)?.rect,
          fingerprint: current.page.fingerprint,
          updates,
        };
        next = { step: token, action: plan.action.name, ...plan.action.args, label: plan.action.label };
      }
      return respond({ status, completed, outcome, next }, current.observation);
    } catch (error) {
      signal.throwIfAborted();
      const completed = (previous?.completed || 0) + Number(outcome === 'confirmed');
      const status =
        error.appExperienceStatus ||
        (error.code === 'PHONE_PAGE_CHANGED' ? 'page_changed' : 'action_unverified');
      if (
        !error.appExperienceStatus &&
        error.code !== 'PHONE_PAGE_CHANGED' &&
        previous &&
        outcome === 'not_sent'
      )
        outcome = 'unknown';
      if (
        previous &&
        this.activeTask === task &&
        experience.sameBinding(binding, experience.binding(task, this.state))
      )
        receipt(status, completed);
      return respond({ status, completed, outcome });
    }
  },

  async finishAppExperience(task) {
    const binding = this.appExperience.binding(task, this.state);
    const signal = this.taskAbort.signal;
    const revision = this.ownershipRevision || 0;
    const updates = task.updates?.length || 0;
    try {
      const row = await this.appExperience.finish(task, binding, revision, () => {
        signal.throwIfAborted();
        if (
          this.activeTask !== task ||
          ended.has(task.status) ||
          task.status === 'stopping' ||
          this.closing ||
          task.executionFailure ||
          this.manual ||
          this.takingOver ||
          (this.ownershipRevision || 0) !== revision ||
          updates !== (task.updates?.length || 0) ||
          appExperienceUpdatePending(task) ||
          !this.appExperience.sameBinding(binding, this.appExperience.binding(task, this.state))
        )
          throw Error(tr('host.taskStopped'));
        if (task.source && task.source !== 'desktop') this.channels.assertActive(task);
      });
      if (row) {
        task.appExperience = {
          id: row.id,
          title: row.title,
          packageName: row.packageName,
          sourceTaskId: row.sourceTaskId,
          status: 'learned',
          completed: row.actions,
          verifiedAt: row.verifiedAt,
        };
        this.changed();
      }
    } catch (error) {
      this.log('experience', error);
    }
  },
};
