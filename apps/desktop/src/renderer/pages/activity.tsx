import { useLayoutEffect, useRef } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { terminalStatuses } from '../../../../../packages/shared/src/task-status.mjs';
import { activitySummary, taskActivity } from '../../../../../packages/shared/src/task-activity.mjs';
import { ActivityRow, manualTaskIdFor } from '../components/task-activity.js';
import { useActivityStore } from '../state/activity.js';
import { useHostStore } from '../state/host.js';
import { statusLabels } from '../ui/labels.js';

export function ActivityPage() {
  const snapshot = useHostStore((state) => state.snapshot);
  const filter = useActivityStore((state) => state.filter);
  const limit = useActivityStore((state) => state.limit);
  const list = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nextRow = useRef<string>(null);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    element.scrollTop = useActivityStore.getState().readingTop;
    heading.current?.focus({ preventScroll: true });
    return () => useActivityStore.getState().setReadingTop(element.scrollTop);
  }, []);

  useLayoutEffect(() => {
    if (!nextRow.current) return;
    const target = list.current?.querySelector<HTMLElement>(
      `[data-activity-id="${CSS.escape(nextRow.current)}"] .activity-open`,
    );
    nextRow.current = null;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }, [limit]);

  const manualTaskId = manualTaskIdFor(snapshot);
  const labels = statusLabels();
  const all = taskActivity(snapshot.tasks, { manualTaskId });
  const counts = activitySummary(all, { manualTaskId });
  const filtered = all.filter(
    (task) => filter === 'all' || terminalStatuses.has(task.status) === (filter === 'ended'),
  );
  const summary =
    [
      counts.running ? tr('desktop.activity.runningCount', { p0: counts.running }) : '',
      counts.queued ? tr('desktop.activity.queuedCount', { p0: counts.queued }) : '',
      counts.attention ? tr('desktop.activity.attentionCount', { p0: counts.attention }) : '',
      counts.stopping ? tr('desktop.activity.stoppingCount', { p0: counts.stopping }) : '',
    ]
      .filter(Boolean)
      .join(' · ') || tr('desktop.activity.idle');
  const filters = {
    all: tr('desktop.activity.all'),
    active: tr('desktop.activity.active'),
    ended: tr('desktop.activity.ended'),
  };
  const filterCounts = { all: counts.total, active: counts.unfinished, ended: counts.ended };

  return (
    <section id="task-activity" className="page library-page activity-page" aria-labelledby="activity-title">
      <h1 className="visually-hidden" id="activity-title" ref={heading} tabIndex={-1}>
        {tr('desktop.activity.title')}
      </h1>
      <div className="activity-toolbar">
        <div className="activity-filters" role="group" aria-label={tr('desktop.activity.filter')}>
          {(['all', 'active', 'ended'] as const).map((key) => (
            <button
              key={key}
              type="button"
              className="quiet small"
              data-testid="activity:filter"
              data-filter={key}
              data-id={key}
              aria-pressed={filter === key}
              aria-label={`${filters[key]} ${filterCounts[key]}`}
              title={`${filters[key]} ${filterCounts[key]}`}
              onClick={() => {
                nextRow.current = null;
                if (list.current) list.current.scrollTop = 0;
                useActivityStore.getState().setFilter(key);
              }}
            >
              {filters[key]}
              {filterCounts[key] ? (
                <span className="activity-filter-count" aria-hidden="true">
                  {filterCounts[key]}
                </span>
              ) : null}
            </button>
          ))}
        </div>
        <p className="activity-summary muted" role="status">
          {summary}
        </p>
      </div>
      {snapshot.hostDisconnected ? (
        <p className="notice warning" role="status">
          {tr('desktop.activity.disconnected')}
        </p>
      ) : snapshot.queuePaused && counts.queued && filter !== 'ended' ? (
        <p className="notice" role="status">
          {tr('desktop.activity.queuePaused')}
        </p>
      ) : null}
      <div className="activity-items" data-scroll="task-activity" ref={list}>
        {filtered.length ? (
          <>
            <ul className="activity-list">
              {filtered.slice(0, limit).map((task) => (
                <ActivityRow
                  key={task.id}
                  task={task}
                  snapshot={snapshot}
                  manualTaskId={manualTaskId}
                  labels={labels}
                />
              ))}
            </ul>
            {filtered.length > limit ? (
              <button
                type="button"
                className="quiet activity-more"
                data-testid="activity:more"
                onClick={() => {
                  nextRow.current = filtered[limit].id;
                  useActivityStore.getState().showMore();
                }}
              >
                <span>{tr('desktop.activity.showMore')}</span>
              </button>
            ) : null}
          </>
        ) : (
          <p className="activity-empty">
            {tr(
              filter === 'ended'
                ? 'desktop.activity.noEnded'
                : filter === 'active'
                  ? 'desktop.activity.noActive'
                  : 'desktop.activity.noTasks',
            )}
          </p>
        )}
      </div>
    </section>
  );
}
