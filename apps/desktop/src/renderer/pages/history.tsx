import { useRef, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { conversationEntries } from '../../../../../packages/shared/src/conversations.mjs';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';
import { ended, formatDate, sourceLabel, taskPhones, StatusBadge } from '../lib/helpers.js';
import { Select, SelectOption } from '../components/select.js';
import { Tooltip } from '../components/tooltip.js';
import { Icon } from '../components/icon.js';

export function HistoryPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const query = useUiStore((state) => state.historyQuery);
  const source = useUiStore((state) => state.historySource);
  const archived = useUiStore((state) => state.historyArchived);
  const page = useUiStore((state) => state.historyPage);
  const setUi = useUiStore((state) => state.setUi);
  const composing = useRef(false);
  const [compositionText, setCompositionText] = useState<string | null>(null);
  if (!snapshot) return null;

  const setFilter = (
    patch: Partial<{ historyQuery: string; historySource: string; historyArchived: boolean }>,
  ) => setUi({ ...patch, historyPage: 0 });
  const tasks = conversationEntries(snapshot.tasks).filter(
    (task: any) =>
      (archived || !task.archived) &&
      (!source || task.turns.some((turn: any) => turn.source === source)) &&
      (!query ||
        task.turns.some((turn: any) =>
          `${turn.title} ${turn.prompt} ${turn.result} ${(turn.updates || []).map((u: any) => u.text).join(' ')}`
            .toLowerCase()
            .includes(query.toLowerCase()),
        )),
  );
  const currentPage = Math.min(page, Math.max(0, Math.ceil(tasks.length / 20) - 1));
  const filters = [
    query.trim(),
    source ? sourceLabel(snapshot, { source }) : '',
    archived ? tr('desktop.includesArchivedConversations') : '',
  ].filter(Boolean);

  async function archive(task: any) {
    await host.invoke('task.archive', { id: task.id });
    await host.refresh();
  }

  return (
    <div className="page library-page history-page" data-scroll="history">
      <h1 className="visually-hidden">{tr('desktop.conversationHistory')}</h1>
      <div className="library-toolbar filters">
        <div className="searchbox">
          <Icon name="search" />
          <input
            id="history-search"
            value={compositionText ?? query}
            onCompositionStart={() => {
              composing.current = true;
              setCompositionText(query);
            }}
            onCompositionUpdate={(event) => setCompositionText(event.currentTarget.value)}
            onCompositionEnd={(event) => {
              composing.current = false;
              setCompositionText(null);
              setFilter({ historyQuery: event.currentTarget.value });
            }}
            onChange={(event) => {
              if (composing.current || (event.nativeEvent as InputEvent).isComposing) {
                setCompositionText(event.target.value);
                return;
              }
              setFilter({ historyQuery: event.target.value });
            }}
            placeholder={tr('desktop.searchConversationContent')}
            aria-label={tr('desktop.searchConversations')}
          />
        </div>
        <div className="history-filters">
          <Select
            id="history-source"
            label={tr('desktop.conversationSource')}
            value={source || 'all'}
            onValueChange={(value) => setFilter({ historySource: value === 'all' ? '' : value })}
          >
            <SelectOption value="all" label={tr('desktop.allSources')} />
            <SelectOption value="desktop" label={tr('desktop.desktop2')} />
            <SelectOption value="wechat" label={tr('common.wechat')} />
            {snapshot.channels
              .filter((item: any) => item.id !== 'wechat-clawbot')
              .map((item: any) => (
                <SelectOption key={item.id} value={item.id} label={item.name} />
              ))}
          </Select>
          <label className="check-line">
            <input
              id="history-archived"
              type="checkbox"
              checked={archived}
              onChange={(event) => setFilter({ historyArchived: event.target.checked })}
              aria-label={tr('desktop.showArchived')}
            />
            {tr('desktop.archived2', { p0: '' })}
          </label>
        </div>
      </div>
      <div className="library-summary">
        <span>{tr('desktop.conversations', { p0: tasks.length })}</span>
        {filters.length ? (
          <button
            type="button"
            className="quiet small"
            onClick={() =>
              setUi({ historyQuery: '', historySource: '', historyArchived: false, historyPage: 0 })
            }
          >
            <span>{tr('desktop.clearFilters')}</span>
          </button>
        ) : null}
      </div>
      {tasks.length ? (
        <>
          <div className="history-list library-list">
            {tasks.slice(currentPage * 20, currentPage * 20 + 20).map((task: any) => (
              <div className="history-row" key={task.id}>
                <button
                  className="history-main"
                  data-id={task.id}
                  onClick={() => void host.navigate('workbench', undefined, task.id)}
                >
                  <strong>{task.title}</strong>
                  <span className="history-preview">
                    {String(task.turns.at(-1)?.result || task.turns.at(-1)?.prompt || '')
                      .replace(/[#*`]/g, '')
                      .replace(/\s+/g, ' ')
                      .trim()}
                  </span>
                  <span className="history-meta">
                    {sourceLabel(snapshot, task)} · {formatDate(task.updatedAt || task.createdAt)}
                    {taskPhones(snapshot, task) ? ` · ${taskPhones(snapshot, task)}` : ''}
                    {task.archived ? tr('desktop.archived') : ''}
                  </span>
                </button>
                <div className="library-row-actions">
                  {task.status !== 'completed' ? <StatusBadge status={task.status} /> : null}
                  {ended(task) ? (
                    <Tooltip
                      label={task.archived ? tr('desktop.unarchiveTask') : tr('desktop.archiveConversation')}
                    >
                      <button
                        type="button"
                        className="icon-button ghost"
                        aria-label={
                          task.archived ? tr('desktop.unarchiveTask') : tr('desktop.archiveConversation')
                        }
                        onClick={() => void archive(task)}
                      >
                        <Icon name="archive" />
                      </button>
                    </Tooltip>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          {tasks.length > 20 ? (
            <div className="pagination">
              <span>
                {currentPage + 1} / {Math.ceil(tasks.length / 20)}
              </span>
              <div className="actions">
                <button
                  type="button"
                  className="small"
                  disabled={!currentPage}
                  onClick={() => setUi({ historyPage: currentPage - 1 })}
                >
                  <span>{tr('desktop.previous')}</span>
                </button>
                <button
                  type="button"
                  className="small"
                  disabled={(currentPage + 1) * 20 >= tasks.length}
                  onClick={() => setUi({ historyPage: currentPage + 1 })}
                >
                  <span>{tr('desktop.next')}</span>
                </button>
              </div>
            </div>
          ) : null}
        </>
      ) : (
        <div className="empty">
          <Icon name="history" className="button-icon" />
          <h2>{filters.length ? tr('desktop.matchingConversations') : tr('desktop.conversationsYet')}</h2>
          <p>{filters.length ? tr('desktop.trySearchClear') : tr('desktop.describeFirstTask')}</p>
          {filters.length ? null : (
            <button type="button" className="primary" onClick={() => void host.navigate('workbench')}>
              <Icon name="plus" />
              <span>{tr('common.newConversation')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
