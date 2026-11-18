import { useEffect, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { Button } from '../components/button.js';
import { Icon } from '../components/icon.js';
import { useHost } from '../host/context.js';
import { errorDetail } from '../lib/feedback.js';
import { formatTime } from '../lib/helpers.js';
import { useHostStore } from '../state/host.js';

type SavedAppExperience = {
  id: string;
  title: string;
  packageName: string;
  actions: number;
  enabled: boolean;
  verifiedAt: string;
  scope: 'shared' | 'channel';
  sourceTaskId: string;
};

export function AppExperiencesPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const [rows, setRows] = useState<SavedAppExperience[] | null>(null);
  const [query, setQuery] = useState('');
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let current = true;
    host.invoke<SavedAppExperience[]>('appExperience.list').then(
      (result) => {
        if (current) {
          setRows(result);
          setFailure('');
        }
      },
      (error) => {
        if (current) setFailure(errorDetail(error) || tr('host.appExperienceUnavailable'));
      },
    );
    return () => {
      current = false;
    };
  }, [host, snapshot.appExperienceRevision, reload]);

  const needle = query.trim().toLowerCase();
  const filtered = rows?.filter((row) => `${row.title} ${row.packageName}`.toLowerCase().includes(needle));

  async function change(row: SavedAppExperience, action: 'enable' | 'disable' | 'forget') {
    setBusy(true);
    try {
      if (
        action === 'forget' &&
        !(await host.confirm(
          tr('desktop.experienceForget'),
          tr('desktop.experienceForgetDetail', { p0: row.title }),
          tr('common.delete'),
          true,
        ))
      )
        return;
      await host.invoke('appExperience.manage', { id: row.id, action });
      await host.refresh();
    } catch (error) {
      host.reportError(error);
    } finally {
      setBusy(false);
    }
  }

  async function correct(row: SavedAppExperience) {
    if (await host.navigate('workbench'))
      await host.useExample(
        tr('desktop.experienceCorrectDraft', { p0: row.packageName, p1: row.title, p2: row.id }),
      );
  }

  return (
    <div className="page library-page" data-scroll="app-experiences" data-testid="app-experience-library">
      <h1 className="visually-hidden">{tr('desktop.experienceLibrary')}</h1>
      <div className="library-toolbar">
        <div className="searchbox">
          <Icon name="search" />
          <input
            id="search-app-experiences"
            type="search"
            aria-label={tr('desktop.experienceSearch')}
            placeholder={tr('desktop.experienceSearch')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
      </div>
      {failure ? (
        <div className="empty" role="status">
          <p>{failure}</p>
          <Button
            label={tr('desktop.retry')}
            className="small"
            onClick={() => setReload((value) => value + 1)}
          />
        </div>
      ) : !rows ? (
        <p role="status" className="muted">
          {tr('desktop.experienceLoading')}
        </p>
      ) : filtered?.length ? (
        <div className="library-list">
          {filtered.map((row) => (
            <article className="app-experience-row" key={row.id} data-app-experience={row.id}>
              <div className="app-experience-details">
                <h2>{row.title}</h2>
                <p>
                  {[
                    row.packageName,
                    tr('desktop.experienceRouteLength', { p0: row.actions }),
                    tr(row.scope === 'shared' ? 'desktop.experienceShared' : 'desktop.experienceChannel'),
                    tr('desktop.experienceVerified', { p0: formatTime(row.verifiedAt) }),
                    ...(!row.enabled ? [tr('desktop.experienceDisabled')] : []),
                  ].join(' · ')}
                </p>
              </div>
              <div className="library-row-actions">
                {snapshot.tasks.some((task: { id: string }) => task.id === row.sourceTaskId) ? (
                  <Button
                    label={tr('desktop.experienceSource')}
                    className="small"
                    onClick={() =>
                      void host.openActivityTask(row.sourceTaskId).catch((error) => host.reportError(error))
                    }
                  />
                ) : null}
                {row.scope === 'shared' ? (
                  <Button
                    label={tr('desktop.experienceCorrect')}
                    className="small"
                    disabled={busy}
                    onClick={() => void correct(row).catch((error) => host.reportError(error))}
                  />
                ) : null}
                <Button
                  label={tr(row.enabled ? 'desktop.experienceDisable' : 'desktop.experienceEnable')}
                  className="small"
                  disabled={busy}
                  onClick={() => void change(row, row.enabled ? 'disable' : 'enable')}
                />
                <Button
                  label={tr('common.delete')}
                  variant="danger quiet small"
                  disabled={busy}
                  onClick={() => void change(row, 'forget')}
                />
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty" role="status">
          <h2>{tr(rows.length ? 'desktop.experienceNoMatches' : 'desktop.experienceEmpty')}</h2>
          {!rows.length ? <p>{tr('desktop.experienceEmptyDetail')}</p> : null}
        </div>
      )}
    </div>
  );
}
