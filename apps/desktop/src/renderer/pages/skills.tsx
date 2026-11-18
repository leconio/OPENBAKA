import { useEffect, useState } from 'react';
import { t as tr, has as trHas } from '../../../../../packages/i18n/src/index.mjs';
import { errorDetail } from '../lib/feedback.js';
import { formatAnswer } from '../lib/format.js';
import { useHost } from '../host/context.js';
import { useHostStore } from '../state/host.js';
import { Button, IconButton } from '../components/button.js';
import { Dialog } from '../components/dialog.js';
import { Icon } from '../components/icon.js';

type Skill = {
  id: string;
  title: string;
  description: string;
  body: string;
  enabled: boolean;
  builtin?: boolean;
  revision?: number;
  files?: string[];
};

const display = (item: Skill): Skill => {
  if (!item.builtin) return item;
  const base =
    'shared.skills.' + item.id.replace(/-([a-z])/g, (_: string, letter: string) => letter.toUpperCase());
  return trHas(base + '.title')
    ? { ...item, title: tr(base + '.title'), description: tr(base + '.description') }
    : item;
};

const emptySkill = { title: '', description: '', body: '', enabled: true };

function SkillToggle({ skill }: { skill: Skill }) {
  const host = useHost();
  const [enabled, setEnabled] = useState(!!skill.enabled);
  useEffect(() => setEnabled(!!skill.enabled), [skill.enabled]);
  return (
    <input
      type="checkbox"
      data-skill-toggle={skill.id}
      aria-label={tr('desktop.skills.useWorkflow3', { p0: skill.title })}
      title={enabled ? tr('common.enabled') : tr('desktop.skills.disabled')}
      checked={enabled}
      onChange={(event) => {
        const next = event.target.checked;
        setEnabled(next);
        void host
          .invoke('skills.enabled', { id: skill.id, enabled: next })
          .then(() => host.refresh())
          .catch(() => setEnabled(!next));
      }}
    />
  );
}

export function SkillsPage() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<{ skill?: Skill } | null>(null);
  const [detail, setDetail] = useState<{ skill?: Skill; file: string; content?: string } | null>(null);
  if (!snapshot) return null;

  const all = (snapshot.skills?.items || []).map(display);
  const needle = query.trim().toLowerCase();
  const list = all.filter((item: Skill) =>
    `${item.title} ${item.description}`.toLowerCase().includes(needle),
  );
  const issues = snapshot.skills?.issues || [];

  async function openDetail(skill: Skill, file = 'SKILL.md') {
    const full = await host.invoke('skills.get', { id: skill.id });
    const content = file !== 'SKILL.md' ? await host.invoke('skills.file', { id: skill.id, file }) : null;
    setDetail({ skill: full, file, content: content?.text });
  }

  async function openEditor(skill?: Skill) {
    setEditor({ skill: skill ? await host.invoke('skills.get', { id: skill.id }) : undefined });
  }

  async function remove(skill: Skill) {
    if (
      !(await host.confirm(
        tr('desktop.skills.deleteWorkflow'),
        tr('desktop.skills.deletesFilesResources'),
        tr('common.delete'),
        true,
      ))
    )
      return;
    await host.invoke('skills.remove', { id: skill.id });
    await host.refresh();
  }

  async function importSkill() {
    const result = await host.invoke('app.skillImport');
    if (result.canceled) return;
    await host.refresh();
    const full = await host.invoke('skills.get', { id: result.id });
    setDetail({ skill: full, file: 'SKILL.md' });
    host.toast(tr('desktop.skills.routineImported'));
  }

  async function exportSkill(skill: Skill) {
    const result = await host.invoke('app.skillExport', { id: skill.id });
    if (!result.canceled) host.toast(tr('desktop.skills.routineExported'));
  }

  async function refresh() {
    await host.invoke('skills.refresh');
    await host.refresh();
  }

  return (
    <div className="page library-page skill-page" data-scroll="skills">
      <h1 className="visually-hidden">{tr('common.skill')}</h1>
      <div className="library-toolbar">
        <div className="searchbox">
          <Icon name="search" />
          <input
            id="skill-search"
            aria-label={tr('desktop.skills.searchWorkflows')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tr('desktop.skills.searchNamePurpose')}
          />
        </div>
        <div className="actions">
          <Button
            label={tr('desktop.skills.newWorkflow')}
            icon="plus"
            variant="primary"
            data-testid="skill:new"
            onClick={() => void openEditor()}
          />
          <details className="menu library-menu" data-detail="skills-advanced">
            <summary aria-label={tr('desktop.skills.skillActions')}>
              <Icon name="more" />
            </summary>
            <div className="menu-content">
              <Button
                label={tr('desktop.skills.importWorkflow')}
                icon="download"
                data-testid="skill:import"
                onClick={() => void importSkill()}
              />
              <Button
                label={tr('desktop.skills.refresh')}
                icon="refresh"
                data-testid="skill:refresh"
                onClick={() => void refresh()}
              />
              <Button
                label={tr('desktop.skills.openWorkflowsFolder')}
                icon="folder"
                data-testid="skill:folder"
                onClick={() => void host.invoke('app.skillFolder', {})}
              />
            </div>
          </details>
        </div>
      </div>
      {issues.length ? (
        <details className="notice warning">
          <summary>{tr('desktop.skills.couldntOpenWorkflows', { p0: issues.length })}</summary>
          {issues.map((issue: any) => (
            <p key={issue.id}>
              {issue.id} · {issue.error}
            </p>
          ))}
        </details>
      ) : null}
      {list.length ? (
        <div className="skill-list library-list">
          {list.map((skill: Skill) => (
            <div className="skill-row" key={skill.id} data-skill={skill.id}>
              <button className="skill-main" data-skill={skill.id} onClick={() => void openDetail(skill)}>
                <span className="skill-symbol">
                  <Icon name="book" />
                </span>
                <span className="skill-copy">
                  <strong>
                    {skill.title}
                    {skill.builtin ? <small>{tr('desktop.skills.builtIn')}</small> : null}
                  </strong>
                  <span className="skill-description">{skill.description}</span>
                </span>
              </button>
              <div className="skill-actions">
                <label className="library-switch">
                  <SkillToggle skill={skill} />
                </label>
                {skill.builtin ? null : (
                  <Button
                    label={tr('desktop.skills.use')}
                    icon="play"
                    className="small"
                    data-testid="skill:use"
                    data-skill={skill.id}
                    disabled={!skill.enabled}
                    onClick={() => void host.selectSkill({ mode: 'selected', id: skill.id }, true)}
                  />
                )}
                <details className="menu library-menu" data-detail={`skill-menu-${skill.id}`}>
                  <summary aria-label={tr('desktop.skills.moreActions')}>
                    <Icon name="more" />
                  </summary>
                  <div className="menu-content">
                    {skill.builtin ? null : (
                      <Button
                        label={tr('common.edit')}
                        icon="edit"
                        data-testid="skill:edit"
                        onClick={() => void openEditor(skill)}
                      />
                    )}
                    <Button
                      label={tr('desktop.skills.exportWorkflow')}
                      icon="download"
                      data-testid="skill:export"
                      onClick={() => void exportSkill(skill)}
                    />
                    {skill.builtin ? null : (
                      <>
                        <Button
                          label={tr('common.openFolder')}
                          icon="folder"
                          onClick={() => void host.invoke('app.skillFolder', { id: skill.id })}
                        />
                        <Button
                          label={tr('desktop.skills.deleteWorkflow')}
                          icon="trash"
                          variant="danger"
                          data-testid="skill:delete"
                          onClick={() => void remove(skill)}
                        />
                      </>
                    )}
                  </div>
                </details>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="empty">
          <Icon name="book" />
          <h2>
            {all.length ? tr('desktop.skills.matchingWorkflows') : tr('desktop.skills.addFirstWorkflow')}
          </h2>
          <p>{all.length ? tr('common.tryKeyword') : tr('desktop.skills.exampleComparingPrices')}</p>
        </div>
      )}
      <SkillEditor
        editor={editor}
        onClose={() => setEditor(null)}
        onSaved={async () => {
          setEditor(null);
          await host.refresh();
        }}
      />
      <SkillDetail
        detail={detail}
        onClose={() => setDetail(null)}
        onFile={(file) => {
          if (detail?.skill) void openDetail(detail.skill, file);
        }}
        onEdit={(skill) => {
          setDetail(null);
          void openEditor(skill);
        }}
        onUse={(skill) => void host.selectSkill({ mode: 'selected', id: skill.id }, true)}
        onExport={(skill) => void exportSkill(skill)}
      />
    </div>
  );
}

function SkillEditor({
  editor,
  onClose,
  onSaved,
}: {
  editor: { skill?: Skill } | null;
  onClose: () => void;
  onSaved: (skill?: Skill) => Promise<void>;
}) {
  const host = useHost();
  const initial = editor?.skill || emptySkill;
  const [form, setForm] = useState(initial);
  const [warning, setWarning] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  useEffect(() => {
    if (!editor) return;
    setForm(editor.skill || emptySkill);
    setWarning(false);
    setConflict(false);
    setError('');
  }, [editor]);
  if (!editor) return null;
  const skill = editor.skill;
  const close = (open: boolean) => {
    if (open) return;
    if (dirty) setWarning(true);
    else onClose();
  };
  async function save() {
    setSaving(true);
    setError('');
    try {
      const saved = await host.invoke('skills.save', {
        ...form,
        id: skill?.id,
        revision: skill?.revision,
      });
      await onSaved(saved);
    } catch (cause: any) {
      if (errorDetail(cause).includes(tr('common.skillChangedRefresh'))) setConflict(true);
      else setError(errorDetail(cause));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open={!!editor}
      onOpenChange={close}
      title={editor.skill ? tr('desktop.skills.editWorkflow') : tr('desktop.skills.newWorkflow')}
      wide
      type="skillEditor"
      closeLabel={tr('desktop.closeDialog')}
      error={error}
      footer={
        <>
          <Button label={tr('common.cancel')} variant="quiet" onClick={() => close(false)} />
          <Button
            label={tr('desktop.skills.saveWorkflow')}
            icon="check"
            variant="primary"
            data-testid="skill:save"
            disabled={saving}
            onClick={() => void save()}
          />
        </>
      }
    >
      <div className="skill-editor">
        <div className="field">
          <label htmlFor="skill-title">{tr('desktop.skills.workflowName')}</label>
          <input
            id="skill-title"
            value={form.title}
            placeholder={tr('desktop.skills.exampleComparePrices')}
            onChange={(event) => setForm({ ...form, title: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="skill-description">{tr('desktop.skills.whenToUse')}</label>
          <textarea
            id="skill-description"
            rows={2}
            value={form.description}
            placeholder={tr('desktop.skills.describeUseWorkflow')}
            onChange={(event) => setForm({ ...form, description: event.target.value })}
          />
        </div>
        <div className="field">
          <label htmlFor="skill-body">{tr('desktop.skills.instructions')}</label>
          <textarea
            id="skill-body"
            className="skill-source"
            value={form.body}
            placeholder={tr('desktop.skills.writeStepsResult')}
            onChange={(event) => setForm({ ...form, body: event.target.value })}
          />
        </div>
        <label className="check-line">
          <input
            id="skill-enabled"
            type="checkbox"
            checked={form.enabled}
            onChange={(event) => setForm({ ...form, enabled: event.target.checked })}
          />
          {tr('desktop.skills.useWorkflow')}
        </label>
        {warning ? (
          <section className="notice warning" id="skill-discard">
            <p>{tr('desktop.skills.discardUnsavedWorkflow')}</p>
            <div className="actions wrap">
              <Button
                label={tr('common.keepEditing')}
                data-testid="skill:keepEditing"
                onClick={() => setWarning(false)}
              />
              <Button label={tr('desktop.skills.discardChanges')} variant="danger" onClick={onClose} />
            </div>
          </section>
        ) : null}
        {conflict ? (
          <section>
            <p role="status">{tr('desktop.skills.routineHasNewer')}</p>
            <Button
              label={tr('desktop.skills.copyChanges')}
              icon="copy"
              variant="quiet small"
              onClick={() =>
                void host.invoke('app.copy', {
                  text: [form.title, form.description, form.body].join('\n\n'),
                })
              }
            />
          </section>
        ) : null}
        {error ? <p className="notice error">{error}</p> : null}
      </div>
    </Dialog>
  );
}

function SkillDetail({
  detail,
  onClose,
  onFile,
  onEdit,
  onUse,
  onExport,
}: {
  detail: { skill?: Skill; file: string; content?: string } | null;
  onClose: () => void;
  onFile: (file: string) => void;
  onEdit: (skill: Skill) => void;
  onUse: (skill: Skill) => void;
  onExport: (skill: Skill) => void;
}) {
  const skill = detail?.skill;
  if (!detail || !skill) return null;
  return (
    <Dialog
      open={!!detail}
      onOpenChange={(open) => (!open ? onClose() : undefined)}
      title={skill.title}
      wide
      type="skillDetail"
      closeLabel={tr('desktop.closeDialog')}
      footer={
        <>
          {skill.builtin ? null : (
            <Button
              label={tr('common.edit')}
              icon="edit"
              data-testid="skill:edit"
              onClick={() => onEdit(skill)}
            />
          )}
          <Button
            label={tr('desktop.skills.exportWorkflow')}
            icon="download"
            data-testid="skill:export"
            onClick={() => onExport(skill)}
          />
          {skill.builtin ? null : (
            <Button
              label={tr('desktop.skills.useWorkflow2')}
              icon="play"
              variant="primary"
              data-testid="skill:use"
              data-skill={skill.id}
              disabled={!skill.enabled}
              onClick={() => onUse(skill)}
            />
          )}
        </>
      }
    >
      <p className="muted">{skill.description}</p>
      <div className="skill-detail-tools">
        <label htmlFor="skill-resource">{tr('desktop.skills.attachedFiles')}</label>
        <select id="skill-resource" value={detail.file} onChange={(event) => onFile(event.target.value)}>
          {(skill.files || []).map((name) => (
            <option value={name} key={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="skill-document">
        {detail.content ? (
          <pre>{detail.content}</pre>
        ) : (
          <div dangerouslySetInnerHTML={{ __html: formatAnswer(skill.body) }} />
        )}
      </div>
    </Dialog>
  );
}

export function SkillPicker({
  open,
  onClose,
  onChoose,
}: {
  open: boolean;
  onClose: () => void;
  onChoose: (selection: any) => void;
}) {
  const snapshot = useHostStore((state) => state.snapshot);
  const current = snapshot?.draftSkill || { mode: 'auto' };
  if (!snapshot) return null;
  const skills = (snapshot.skills?.items || []).map(display);
  const choices = [
    { mode: 'auto', title: tr('desktop.skills.chooseAutomatically'), description: '' },
    { mode: 'none', title: tr('desktop.skills.skipWorkflowsTime'), description: '' },
    ...skills
      .filter((skill: Skill) => skill.enabled)
      .map((skill: Skill) => ({
        mode: 'selected',
        id: skill.id,
        title: skill.title,
        description: skill.description,
      })),
  ];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (!next ? onClose() : undefined)}
      title={tr('common.chooseWorkflow')}
      type="skillPicker"
      closeLabel={tr('desktop.closeDialog')}
      footer={
        <>
          <Button label={tr('desktop.skills.manageWorkflows')} onClick={onClose} />
          <Button label={tr('common.close')} onClick={onClose} />
        </>
      }
    >
      <div className="skill-choices">
        {choices.map((choice) => {
          const selected =
            current.mode === choice.mode && (choice.mode !== 'selected' || current.id === (choice as any).id);
          return (
            <button
              type="button"
              className={`skill-choice${selected ? ' selected' : ''}`}
              key={choice.mode + (choice as any).id}
              data-testid="skill:choose"
              data-mode={choice.mode}
              onClick={() => onChoose(choice)}
            >
              <span>
                <strong>{choice.title}</strong>
                {choice.description ? <small>{choice.description}</small> : null}
              </span>
              <Icon name={selected ? 'check' : 'chevron'} />
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}
