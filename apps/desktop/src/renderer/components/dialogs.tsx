import { useEffect, useRef, useState } from 'react';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { useUiStore } from '../state/ui.js';
import { Button } from './button.js';
import { Dialog } from './dialog.js';

function resolveConfirm(value: boolean) {
  const request = useUiStore.getState().confirm;
  useUiStore.getState().setUi({ confirm: null });
  request?.resolve(value);
}
export function ConfirmDialog() {
  const request = useUiStore((state) => state.confirm);
  return (
    <Dialog
      open={!!request}
      onOpenChange={(next) => {
        if (!next) resolveConfirm(false);
      }}
      title={request?.title || ''}
      description={request?.message}
      type="confirm"
      closeLabel={tr('desktop.closeDialog')}
      initialFocus=".modal-footer [data-testid='closeModal']"
      footer={
        <>
          <Button
            label={tr('common.cancel')}
            variant="quiet"
            data-testid="closeModal"
            onClick={() => resolveConfirm(false)}
          />
          <Button
            label={request?.label || tr('desktop.confirm')}
            variant={request?.danger ? 'danger' : 'primary'}
            data-testid="modalYes"
            onClick={() => resolveConfirm(true)}
          />
        </>
      }
    />
  );
}

export function PromptDialog() {
  const request = useUiStore((state) => state.prompt);
  const [value, setValue] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!request) return;
    setValue(request.value);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  }, [request]);
  const resolve = (next: string | null) => {
    const current = useUiStore.getState().prompt;
    useUiStore.getState().setUi({ prompt: null });
    current?.resolve(next);
  };
  return (
    <Dialog
      open={!!request}
      onOpenChange={(next) => {
        if (!next) resolve(null);
      }}
      title={request?.title || ''}
      type="edit"
      closeLabel={tr('desktop.closeDialog')}
      footer={
        <>
          <Button
            label={tr('common.cancel')}
            variant="quiet"
            data-testid="closeModal"
            onClick={() => resolve(null)}
          />
          <Button
            label={tr('common.save')}
            variant="primary"
            data-testid="saveRename"
            disabled={!value.trim()}
            onClick={() => resolve(value.trim())}
          />
        </>
      }
    >
      <div className="field">
        <label htmlFor="edit-value">{request?.label || ''}</label>
        <input
          ref={input}
          id="edit-value"
          value={value}
          maxLength={request?.max || 60}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
            const title = value.trim();
            if (title) resolve(title);
          }}
        />
      </div>
    </Dialog>
  );
}
