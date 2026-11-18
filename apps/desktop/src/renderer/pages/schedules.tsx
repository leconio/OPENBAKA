import { useEffect, useRef, useState } from 'react';
import { t as tr, getLocale } from '../../../../../packages/i18n/src/index.mjs';
import { deviceEvents, deviceEventGroups } from '../../../../../packages/shared/src/device-events.mjs';
import { errorDetail } from '../lib/feedback.js';
import { localDate } from '../lib/schedule-intent.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { Button } from '../components/button.js';
import { Dialog } from '../components/dialog.js';
import { Icon } from '../components/icon.js';

type Run = {
  id: string;
  taskId?: string;
  at: number;
  startedAt?: string;
  timeZone?: string;
  status: string;
  manual?: boolean;
  trigger?: any;
  deviceName: string;
  evidence?: string;
};
type Schedule = {
  id: string;
  title: string;
  prompt: string;
  app?: string;
  deviceId: string;
  deviceName: string;
  timeZone: string;
  until: string;
  enabled: boolean;
  kind?: 'task';
  target?: 'phone' | 'local';
  script?: { path: string };
  repeat: string;
  time: string;
  date?: string;
  weekdays: number[];
  at?: number;
  next: { at: number; end: number } | null;
  waiting?: string;
  event?: any;
  eventHealth?: string;
  runs: Run[];
};

const repeats = () => ({
  once: tr('desktop.schedules.once'),
  daily: tr('desktop.schedules.daily'),
  weekdays: tr('desktop.schedules.weekdays'),
  weekly: tr('desktop.schedules.selectedDays'),
});
const days = () => [
  tr('desktop.schedules.mon'),
  tr('desktop.schedules.tue'),
  tr('desktop.schedules.wed'),
  tr('desktop.schedules.thu'),
  tr('desktop.schedules.fri'),
  tr('desktop.schedules.sat'),
  tr('desktop.schedules.sun'),
];
const runLabels = () => ({
  running: tr('desktop.schedules.running'),
  completed: tr('common.completed'),
  checked_in: tr('desktop.schedules.checkedIn'),
  already_done: tr('desktop.schedules.alreadyChecked'),
  needs_attention: tr('common.inputNeeded'),
  unconfirmed: tr('desktop.schedules.resultUnconfirmed'),
  failed: tr('desktop.schedules.failed'),
  missed: tr('desktop.schedules.missed'),
  stopped: tr('common.stopped'),
});
const waitingLabels = () => ({
  paused: tr('desktop.schedules.waitingQueueResume'),
  busy: tr('desktop.schedules.waitingPhone'),
  offline: tr('desktop.schedules.waitingBoundPhone'),
  model: tr('desktop.schedules.waitingModelTool'),
  channel: tr('desktop.schedules.waitingChannelReconnect'),
});
const healthLabels = () => ({
  starting: tr('desktop.schedules.readingPhoneEvents'),
  listening: tr('desktop.schedules.listening'),
  offline: tr('desktop.schedules.waitingBoundPhone'),
  unavailable: tr('desktop.schedules.cannotReadEvent'),
});

function triggerLabel(trigger: any, target?: string) {
  const definition = deviceEvents[trigger.kind];
  if (!definition) return tr('desktop.schedules.phoneEvent');
  const label = tr(definition.label);
  if (definition.parameter === 'threshold') return label + ' ' + trigger.threshold + '%';
  if (definition.parameter === 'app') return [label, trigger.app || target].filter(Boolean).join(' · ');
  return label;
}

function stamp(value: number, zone: string, date = true) {
  return new Intl.DateTimeFormat(getLocale(), {
    timeZone: zone,
    ...(date ? { dateStyle: 'medium' } : {}),
    timeStyle: 'short',
  }).format(value);
}

function RunRow({ run, item, exists }: { run: Run; item: Schedule; exists: boolean }) {
  const host = useHost();
  const label =
    runLabels()[run.status as keyof ReturnType<typeof runLabels>] ||
    tr('desktop.schedules.resultUnconfirmed');
  const zone = run.timeZone || item.timeZone;
  const started = run.startedAt ? Date.parse(run.startedAt) : run.at;
  const planned =
    !run.manual && started - run.at >= 60_000
      ? tr('desktop.schedules.scheduledFor', { p0: stamp(run.at, zone) })
      : '';
  const origin = run.trigger
    ? triggerLabel(run.trigger)
    : run.manual
      ? tr('desktop.schedules.manualRun')
      : planned;
  return (
    <li className="schedule-run">
      <div>
        <strong>{label}</strong>
        <p className="muted">{[stamp(started, zone), run.deviceName, origin].filter(Boolean).join(' · ')}</p>
        {run.evidence ? <p className="schedule-evidence">{run.evidence}</p> : null}
      </div>
      {exists && run.taskId ? (
        <Button
          label={tr('common.viewConversation')}
          variant="quiet small"
          onClick={() => void host.navigate('workbench', undefined, run.taskId)}
        />
      ) : null}
    </li>
  );
}

function ScheduleItem({
  item,
  tasks,
  onEdit,
}: {
  item: Schedule;
  tasks: { id: string }[];
  onEdit: (item: Schedule) => void;
}) {
  const host = useHost();
  const runs = item.runs || [];
  const running = runs.find((run) => run.status === 'running');
  const next = item.next;
  const health =
    healthLabels()[item.eventHealth as keyof ReturnType<typeof healthLabels>] ||
    tr('desktop.schedules.readingPhoneEvents');
  const state = running
    ? tr('desktop.schedules.running')
    : !item.enabled
      ? tr('desktop.schedules.paused')
      : item.event
        ? next
          ? tr('desktop.schedules.waitingRun')
          : health
        : next
          ? tr('common.enabled')
          : tr('desktop.schedules.ended');
  const cadence =
    item.repeat === 'weekly'
      ? item.weekdays.map((day) => days()[day - 1]).join('、')
      : repeats()[item.repeat as keyof ReturnType<typeof repeats>];
  const timing = item.event
    ? triggerLabel(item.event, item.app)
    : cadence + ' ' + item.time + ' · ' + item.timeZone;
  const waiting = item.waiting ? waitingLabels()[item.waiting as keyof ReturnType<typeof waitingLabels>] : '';
  const last = runs[0];
  const lastLabel = last && runLabels()[last.status as keyof ReturnType<typeof runLabels>];

  async function run() {
    const result = await host.invoke('schedule.run', { id: item.id });
    await host.refresh();
    if (result?.id) await host.navigate('workbench', undefined, result.id);
  }
  async function enable() {
    await host.invoke('schedule.enable', { id: item.id, enabled: !item.enabled });
    await host.refresh();
  }
  async function stop() {
    if (running?.taskId) await host.invoke('task.stop', { id: running.taskId });
    await host.refresh();
  }
  async function remove() {
    if (
      !(await host.confirm(
        tr('desktop.schedules.deleteAutomation'),
        tr('desktop.schedules.deleteScheduleRun', { p0: item.title }),
        tr('common.delete'),
        true,
      ))
    )
      return;
    await host.invoke('schedule.remove', { id: item.id });
    await host.refresh();
  }

  return (
    <article className="schedule-item" data-schedule-id={item.id}>
      <div className="schedule-item-main">
        <h2>{item.title}</h2>
        <p className="schedule-prompt">{item.prompt}</p>
        <p className="schedule-rule">{[item.app, item.deviceName, timing].filter(Boolean).join(' · ')}</p>
        {next ? (
          <p className="schedule-next">
            {waiting ? `${waiting} · ` : ''}
            {item.event
              ? tr('desktop.schedules.triggeredRun', { p0: stamp(next.end, item.timeZone, false) })
              : tr('desktop.schedules.nextRun', { p0: stamp(next.at, item.timeZone) }) +
                ' · ' +
                tr('desktop.schedules.catchUpBy', {
                  p0: stamp(next.end - 60_000, item.timeZone, false),
                })}
          </p>
        ) : null}
      </div>
      <div className="schedule-controls">
        <div className="schedule-item-heading">
          <span className="schedule-state">{state}</span>
          {item.event || next || !item.enabled ? (
            <button
              type="button"
              className="library-toggle"
              role="switch"
              aria-checked={item.enabled}
              aria-label={item.enabled ? tr('desktop.schedules.pause') : tr('desktop.schedules.enable')}
              title={item.enabled ? tr('desktop.schedules.pause') : tr('desktop.schedules.enable')}
              data-testid="schedule:enable"
              onClick={() => void enable()}
            />
          ) : null}
        </div>
        <div className="actions schedule-actions">
          {running ? (
            <Button
              label={tr('common.stop')}
              icon="stop"
              className="small"
              data-testid="schedule:stop"
              onClick={() => void stop()}
            />
          ) : (
            <Button
              label={tr('desktop.schedules.runNow')}
              icon="play"
              className="small"
              data-testid="schedule:run"
              onClick={() => void run()}
            />
          )}
          <details className="menu library-menu" data-detail={`schedule-menu-${item.id}`}>
            <summary aria-label={tr('desktop.schedules.taskActions')}>
              <Icon name="more" />
            </summary>
            <div className="menu-content">
              <Button
                label={tr('common.edit')}
                icon="edit"
                data-testid="schedule:edit"
                onClick={() => onEdit(item)}
              />
              <Button
                label={tr('common.delete')}
                icon="trash"
                variant="danger"
                data-testid="schedule:remove"
                onClick={() => void remove()}
              />
            </div>
          </details>
        </div>
      </div>
      <details className="schedule-runs" data-detail={`schedule-${item.id}`}>
        <summary>
          <Icon name="chevron" />
          <span>
            {tr('desktop.schedules.runHistory')}
            {lastLabel ? ` · ${lastLabel}` : ''}
          </span>
        </summary>
        {runs.length ? (
          <ol aria-label={tr('desktop.schedules.last30Runs')}>
            {runs.map((run) => (
              <RunRow
                key={run.id}
                run={run}
                item={item}
                exists={tasks.some((task) => task.id === run.taskId)}
              />
            ))}
          </ol>
        ) : (
          <p className="muted">{tr('desktop.schedules.runsYet')}</p>
        )}
      </details>
    </article>
  );
}

type EditorState = {
  item?: Schedule;
  draft?: any;
  original?: string;
};

export function SchedulesPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const [query, setQuery] = useState('');
  const [visibility, setVisibility] = useState('');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const focusRun = useUiStore((state) => state.scheduleRunFocus);
  const setUi = useUiStore((state) => state.setUi);
  useEffect(() => {
    if (!focusRun) return;
    const row = document.querySelector<HTMLElement>(`[data-schedule-id="${CSS.escape(focusRun)}"]`);
    const runs = row?.querySelector<HTMLDetailsElement>('details.schedule-runs');
    if (runs && row) {
      runs.open = true;
      runs.querySelector('summary')?.focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest' });
    }
    setUi({ scheduleRunFocus: null });
  }, [focusRun, snapshot?.schedules, setUi]);
  if (!snapshot) return null;
  const all: Schedule[] = snapshot.schedules || [];
  const needle = query.trim().toLowerCase();
  const schedules = all.filter(
    (item) =>
      (!visibility || (visibility === 'enabled' ? item.enabled : !item.enabled)) &&
      `${item.title} ${item.prompt} ${item.app || ''} ${item.deviceName} ${
        item.event ? triggerLabel(item.event, item.app) : item.time
      }`
        .toLowerCase()
        .includes(needle),
  );
  return (
    <div className="page library-page schedule-page" data-scroll="schedules">
      <h1 className="visually-hidden">{tr('common.scheduledTasks')}</h1>
      <div className="library-toolbar">
        <div className="searchbox">
          <Icon name="search" />
          <input
            id="schedule-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={tr('desktop.schedules.searchTasks')}
            placeholder={tr('desktop.schedules.searchTasks')}
          />
        </div>
        <select
          id="schedule-filter"
          aria-label={tr('common.taskStatus')}
          value={visibility}
          onChange={(event) => setVisibility(event.target.value)}
        >
          <option value="">{tr('desktop.schedules.allTasks')}</option>
          <option value="enabled">{tr('common.enabled')}</option>
          <option value="paused">{tr('desktop.schedules.paused')}</option>
        </select>
      </div>
      {schedules.length ? (
        <div className="schedule-list library-list">
          {schedules.map((item) => (
            <ScheduleItem
              key={item.id}
              item={item}
              tasks={snapshot.tasks || []}
              onEdit={(next) => setEditor({ item: next })}
            />
          ))}
        </div>
      ) : (
        <div className="empty">
          <Icon name="calendar" />
          <h2>
            {all.length ? tr('desktop.schedules.matchingTasks') : tr('desktop.schedules.automationsYet')}
          </h2>
          <p>{all.length ? tr('common.tryKeyword') : tr('desktop.schedules.conversationTryDaily')}</p>
        </div>
      )}
      {all.length ? (
        <p className="schedule-create-hint">{tr('desktop.schedules.createAutomatedTasks')}</p>
      ) : null}
      <ScheduleEditor
        editor={editor}
        snapshot={snapshot}
        onClose={() => setEditor(null)}
        onSaved={async (runId) => {
          setEditor(null);
          await host.refresh();
          if (runId) await host.navigate('workbench', undefined, runId);
        }}
      />
    </div>
  );
}

export function ScheduleEditor({
  editor,
  snapshot,
  onClose,
  onSaved,
}: {
  editor: EditorState | null;
  snapshot: any;
  onClose: () => void;
  onSaved: (runId?: string) => Promise<void>;
}) {
  const host = useHost();
  const item = editor?.item;
  const [title, setTitle] = useState('');
  const [phone, setPhone] = useState('');
  const [app, setApp] = useState('');
  const [prompt, setPrompt] = useState('');
  const [trigger, setTrigger] = useState<'time' | 'event'>('time');
  const [repeat, setRepeat] = useState('daily');
  const [time, setTime] = useState('08:00');
  const [date, setDate] = useState(localDate());
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [zone, setZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [until, setUntil] = useState('23:59');
  const [eventKind, setEventKind] = useState('');
  const [eventWait, setEventWait] = useState(15);
  const [eventThreshold, setEventThreshold] = useState(20);
  const [eventApp, setEventApp] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const saveErrorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!error) return;
    saveErrorRef.current?.focus({ preventScroll: true });
    saveErrorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  useEffect(() => {
    if (!editor) return;
    const source = editor.item || editor.draft;
    const existing = source?.event;
    setTitle(
      editor.item?.title ||
        (editor.draft?.app ? tr('desktop.schedules.checkIn', { p0: editor.draft.app }).slice(0, 60) : ''),
    );
    setPhone(source?.target === 'local' ? 'local' : source?.deviceId || '');
    setApp(source?.app || '');
    setPrompt(source?.prompt || '');
    setTrigger(existing ? 'event' : 'time');
    setRepeat(source?.repeat || 'daily');
    setTime(source?.time ?? '08:00');
    setDate(source?.date || localDate());
    setWeekdays(source?.weekdays || []);
    setZone(source?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    setUntil(source?.until || '23:59');
    setEventKind(existing?.kind || '');
    setEventWait(existing?.waitMinutes || 15);
    setEventThreshold(existing?.threshold || 20);
    setEventApp(existing?.app || '');
    setError('');
  }, [editor]);

  if (!editor) return null;
  const local = item?.target === 'local';
  const general = item?.kind === 'task';
  const phones = (snapshot.devices || []).filter(
    (device: any) => device.state === 'device' && !snapshot.settings.excludedDevices?.includes(device.serial),
  );
  const phoneOptions = [
    { value: '', label: phones.length ? tr('common.choosePhone') : tr('common.connectPhoneFirst') },
    ...(item && !phones.some((device: any) => device.serial === item.deviceId)
      ? [{ value: item.deviceId, label: `${item.deviceName} · ${tr('desktop.schedules.offline')}` }]
      : []),
    ...phones.map((device: any) => ({ value: device.serial, label: deviceName(snapshot, device.serial) })),
  ];
  const zones = [
    ...new Set([
      'UTC',
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...Intl.supportedValuesOf('timeZone'),
    ]),
  ];
  const eventOptions = Object.entries(deviceEventGroups).map(([group, label]) => (
    <optgroup label={tr(label)} key={group}>
      {Object.entries(deviceEvents)
        .filter(([, definition]) => definition.group === group)
        .map(([id, definition]) => (
          <option value={id} key={id}>
            {tr(definition.label)}
          </option>
        ))}
    </optgroup>
  ));

  async function save(mode: 'edit' | 'enable' | 'trial') {
    if (saving) return;
    if (!local && !phone) return;
    setSaving(true);
    setError('');
    try {
      const id = await host.invoke('schedule.save', {
        title,
        deviceId: phone,
        app: local ? undefined : app,
        prompt,
        trigger,
        repeat,
        time,
        date,
        timeZone:
          trigger === 'event' ? item?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone : zone,
        until,
        event:
          trigger === 'event'
            ? {
                kind: eventKind,
                app: eventApp,
                threshold: eventThreshold,
                waitMinutes: eventWait,
              }
            : null,
        id: item?.id,
        kind: item?.kind,
        at:
          item?.at &&
          repeat === 'once' &&
          trigger !== 'event' &&
          date === item.date &&
          time === item.time &&
          zone === item.timeZone
            ? item.at
            : undefined,
        weekdays,
        enabled: mode === 'edit' ? item?.enabled === true : mode === 'enable',
      });
      if (mode === 'trial') {
        const run = await host.invoke('schedule.run', { id });
        await onSaved(run.id);
      } else {
        await onSaved();
      }
    } catch (cause: any) {
      setError(errorDetail(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={!!editor}
      onOpenChange={(open) => (!open ? onClose() : undefined)}
      title={item ? tr('desktop.schedules.editAutomation') : tr('desktop.schedules.reviewAutomation')}
      wide
      type="schedule-editor"
      closeLabel={tr('desktop.closeDialog')}
      initialFocus="#schedule-prompt"
      footer={
        <>
          <div className="schedule-save-error" role="alert" tabIndex={-1} ref={saveErrorRef}>
            {error}
          </div>
          <Button label={tr('common.cancel')} variant="quiet" onClick={onClose} />
          {item ? (
            <Button
              label={tr('common.save')}
              variant="primary"
              type="submit"
              form="schedule-form"
              data-mode="edit"
              disabled={saving}
            />
          ) : (
            <>
              <Button
                label={tr('desktop.schedules.saveTryNow')}
                data-testid="schedule:trial"
                disabled={saving || (!local && !phone)}
                onClick={() => void save('trial')}
              />
              <Button
                label={tr('desktop.schedules.enableAutomation')}
                variant="primary"
                type="submit"
                form="schedule-form"
                data-mode="enable"
                disabled={saving || (!local && !phone)}
              />
            </>
          )}
        </>
      }
    >
      <form
        id="schedule-form"
        className="form-grid schedule-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!event.currentTarget.reportValidity()) return;
          void save(item ? 'edit' : 'enable');
        }}
      >
        <div className="field full">
          <label htmlFor="schedule-title">{tr('desktop.schedules.taskName')}</label>
          <input
            id="schedule-title"
            name="title"
            required
            maxLength={60}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="schedule-phone">
            {item?.target === 'local' ? tr('desktop.schedules.runOn') : tr('desktop.schedules.phone')}
          </label>
          <select
            id="schedule-phone"
            name="deviceId"
            aria-describedby="schedule-phone-hint"
            required
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          >
            {phoneOptions.map((option) => (
              <option value={option.value} key={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p
            id="schedule-phone-hint"
            className="schedule-phone-hint muted"
            hidden={!!item || phones.length > 0}
          >
            {tr('desktop.schedules.connectUsbAllow')}
          </p>
        </div>
        {local ? (
          <div className="field">
            <label htmlFor="schedule-script">{tr('desktop.schedules.nodeScript')}</label>
            <input id="schedule-script" readOnly value={item?.script?.path || ''} />
          </div>
        ) : (
          <div className="field">
            <label htmlFor="schedule-app">
              {general ? tr('desktop.schedules.targetAppOptional') : tr('desktop.schedules.targetApp')}
            </label>
            <input
              id="schedule-app"
              name="app"
              required={!general}
              maxLength={160}
              placeholder={tr('desktop.schedules.appNamePackage')}
              value={app}
              onChange={(event) => setApp(event.target.value)}
            />
          </div>
        )}
        <div className="field full">
          <label htmlFor="schedule-prompt">
            {general ? tr('desktop.schedules.instructions') : tr('desktop.schedules.checkInstructions')}
          </label>
          <textarea
            id="schedule-prompt"
            name="prompt"
            rows={3}
            required
            placeholder={general ? '' : tr('desktop.schedules.openCheckPage')}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </div>
        <div className="field full">
          <label htmlFor="schedule-trigger">{tr('desktop.schedules.triggerType')}</label>
          <select
            id="schedule-trigger"
            name="trigger"
            value={trigger}
            onChange={(event) => setTrigger(event.target.value as 'time' | 'event')}
          >
            <option value="time">{tr('desktop.schedules.onASchedule')}</option>
            {local ? null : <option value="event">{tr('desktop.schedules.phoneEvent')}</option>}
          </select>
        </div>
        {trigger === 'time' ? (
          <div className="form-grid full">
            <div className="field">
              <label htmlFor="schedule-repeat">{tr('desktop.schedules.repeat')}</label>
              <select
                id="schedule-repeat"
                name="repeat"
                value={repeat}
                onChange={(event) => setRepeat(event.target.value)}
              >
                {Object.entries(repeats()).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="schedule-time">{tr('desktop.schedules.runTime')}</label>
              <input
                id="schedule-time"
                name="time"
                type="time"
                required
                value={time}
                onChange={(event) => setTime(event.target.value)}
              />
            </div>
            {repeat === 'once' ? (
              <div className="field full">
                <label htmlFor="schedule-date">{tr('desktop.schedules.runDate')}</label>
                <input
                  id="schedule-date"
                  name="date"
                  type="date"
                  required
                  value={date}
                  onChange={(event) => setDate(event.target.value)}
                />
              </div>
            ) : null}
            {repeat === 'weekly' ? (
              <fieldset className="schedule-weekdays full" id="schedule-weekdays">
                <legend>{tr('desktop.schedules.runOn2')}</legend>
                <div className="actions wrap">
                  {days().map((label, index) => (
                    <label className="check-line" key={label}>
                      <input
                        type="checkbox"
                        name="weekdays"
                        value={index + 1}
                        checked={weekdays.includes(index + 1)}
                        onChange={(event) =>
                          setWeekdays(
                            event.target.checked
                              ? [...weekdays, index + 1]
                              : weekdays.filter((day) => day !== index + 1),
                          )
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            <div className="field">
              <label htmlFor="schedule-zone">{tr('desktop.schedules.timeZone')}</label>
              <input
                id="schedule-zone"
                name="timeZone"
                list="schedule-zones"
                required
                maxLength={80}
                value={zone}
                onChange={(event) => setZone(event.target.value)}
              />
              <datalist id="schedule-zones">
                {zones.map((value) => (
                  <option value={value} key={value} />
                ))}
              </datalist>
            </div>
            <div className="field">
              <label htmlFor="schedule-until">{tr('desktop.schedules.catchDeadline')}</label>
              <input
                id="schedule-until"
                name="until"
                type="time"
                required
                value={until}
                onChange={(event) => setUntil(event.target.value)}
              />
            </div>
          </div>
        ) : (
          <div className="form-grid full" id="schedule-event-fields">
            <div className="field">
              <label htmlFor="schedule-event-kind">{tr('desktop.schedules.triggerEvent')}</label>
              <select
                id="schedule-event-kind"
                name="eventKind"
                required
                value={eventKind}
                onChange={(event) => setEventKind(event.target.value)}
              >
                <option value="">{tr('desktop.schedules.chooseEvent')}</option>
                {eventOptions}
              </select>
            </div>
            <div className="field">
              <label htmlFor="schedule-event-wait">{tr('desktop.schedules.waitRunMinutes')}</label>
              <input
                id="schedule-event-wait"
                name="eventWait"
                type="number"
                min={1}
                step={1}
                required
                value={eventWait}
                onChange={(event) => setEventWait(Number(event.target.value))}
              />
            </div>
            {deviceEvents[eventKind]?.parameter === 'threshold' ? (
              <div className="field">
                <label htmlFor="schedule-event-threshold">{tr('desktop.schedules.batteryThreshold')}</label>
                <input
                  id="schedule-event-threshold"
                  name="eventThreshold"
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  required
                  value={eventThreshold}
                  onChange={(event) => setEventThreshold(Number(event.target.value))}
                />
              </div>
            ) : null}
            {deviceEvents[eventKind]?.parameter === 'app' ? (
              <div className="field full">
                <label htmlFor="schedule-event-app">{tr('desktop.schedules.appWatch')}</label>
                <input
                  id="schedule-event-app"
                  name="eventApp"
                  maxLength={160}
                  value={eventApp}
                  placeholder={tr('desktop.schedules.usesTargetApp')}
                  onChange={(event) => setEventApp(event.target.value)}
                />
              </div>
            ) : null}
            <p className="full muted schedule-phone-hint">{tr('desktop.schedules.runsPhoneFree')}</p>
          </div>
        )}
      </form>
    </Dialog>
  );
}

function deviceName(snapshot: any, serial: string) {
  const aliases = snapshot.settings?.aliases || {};
  if (aliases[serial]) return aliases[serial];
  const devices = snapshot.devices || [];
  const index = devices.findIndex((device: any) => device.serial === serial);
  const phone = devices[index];
  if (
    phone?.model &&
    phone.model !== serial &&
    devices.filter((device: any) => device.model === phone.model).length === 1
  )
    return phone.model;
  return index >= 0 ? tr('common.phone', { p0: index + 1 }) : tr('common.phones');
}
