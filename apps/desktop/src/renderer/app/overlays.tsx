import { createRoot } from 'react-dom/client';
import { useHost, HostProvider, type HostApi } from '../host/context.js';
import { ScheduleEditor } from '../pages/schedules.js';
import { SkillPicker } from '../pages/skills.js';
import { ModelEditor } from '../components/model-editor.js';
import { DeviceDetails } from '../components/device-details.js';
import { ConnectionGuide } from '../components/connection-guide.js';
import { ConfirmDialog, PromptDialog } from '../components/dialogs.js';
import { DialogOverlays } from '../components/small-dialogs.js';
import { PrivacyDialogs } from '../components/privacy.js';
import { useHostStore } from '../state/host.js';
import { useUiStore } from '../state/ui.js';

export function Overlays() {
  const host = useHost();
  const snapshot = useHostStore((state) => state.snapshot);
  const scheduleDraft = useUiStore((state) => state.scheduleDraft);
  const skillPicker = useUiStore((state) => state.skillPicker);
  const setUi = useUiStore((state) => state.setUi);
  if (!snapshot) return null;
  return (
    <>
      <ScheduleEditor
        editor={scheduleDraft ? { draft: scheduleDraft.draft, original: scheduleDraft.original } : null}
        snapshot={snapshot}
        onClose={() => setUi({ scheduleDraft: null })}
        onSaved={async (runId) => {
          const original = scheduleDraft?.original;
          setUi({ scheduleDraft: null });
          if (original) host.consumeDraft(original);
          await host.refresh();
          if (runId) await host.navigate('workbench', undefined, runId);
        }}
      />
      <SkillPicker
        open={skillPicker}
        onClose={() => setUi({ skillPicker: false })}
        onChoose={(selection) => {
          setUi({ skillPicker: false });
          void host.selectSkill(selection, false);
        }}
      />
      <ModelEditor />
      <DeviceDetails />
      <ConnectionGuide />
      <DialogOverlays />
      <PrivacyDialogs />
      <ConfirmDialog />
      <PromptDialog />
    </>
  );
}

export function mountOverlays(host: HostApi) {
  const container = document.getElementById('react-overlays');
  if (!container) return;
  createRoot(container).render(
    <HostProvider host={host}>
      <Overlays />
    </HostProvider>,
  );
}
