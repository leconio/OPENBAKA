import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useEffect, useRef, type ReactNode } from 'react';
import { IconButton } from './button.js';

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  wide,
  type,
  className,
  closeLabel = 'Close',
  initialFocus,
  error,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  type?: string;
  className?: string;
  closeLabel?: string;
  initialFocus?: string;
  error?: ReactNode;
}) {
  const previousFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    // Radix listens for Escape on a document capture phase listener. Keyboard
    // events from an IME are often not cancelable, so defaultPrevented alone
    // cannot keep the dialog open. Stop composing Escape keys at the window
    // capture phase, before Radix sees them.
    const guard = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (event.isComposing || event.keyCode === 229)) event.stopPropagation();
    };
    window.addEventListener('keydown', guard, true);
    return () => window.removeEventListener('keydown', guard, true);
  }, [open]);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="modal-backdrop" />
        <DialogPrimitive.Content
          className={['modal', type, wide ? 'wide' : '', className].filter(Boolean).join(' ')}
          {...(description ? {} : { 'aria-describedby': undefined })}
          onOpenAutoFocus={(event) => {
            const active = document.activeElement;
            previousFocus.current = active instanceof HTMLElement ? active : null;
            const content = event.currentTarget as HTMLElement;
            const target = initialFocus ? content.querySelector<HTMLElement>(initialFocus) : null;
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = previousFocus.current;
            previousFocus.current = null;
            // A closing action can move focus to another dialog or page before this runs.
            if (document.activeElement !== document.body) return;
            if (target?.isConnected && !target.matches(':disabled') && target.getClientRects().length)
              target.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            // An IME uses Escape to cancel composition. It must not dismiss the dialog.
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }}
        >
          <header className="modal-header">
            <DialogPrimitive.Title>
              <span id="modal-title">{title}</span>
            </DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <IconButton icon="close" label={closeLabel} data-testid="closeModal" />
            </DialogPrimitive.Close>
          </header>
          <div className="modal-body">
            {description ? (
              <DialogPrimitive.Description className="modal-description">
                {description}
              </DialogPrimitive.Description>
            ) : null}
            {children}
            <div className="modal-error" role="alert">
              {error}
            </div>
          </div>
          {footer ? <footer className="modal-footer">{footer}</footer> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
