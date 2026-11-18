import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { t as tr } from '../../../../../packages/i18n/src/index.mjs';
import { useHost } from '../host/context.js';
import { useUiStore } from '../state/ui.js';
import { Icon } from './icon.js';

export function WindowChrome({ title, actions }: { title: ReactNode; actions: ReactNode }) {
  const host = useHost();
  const enabled = host.platform === 'win32';
  const page = useUiStore((state) => state.page);
  const sidebar = useUiStore((state) => state.sidebarOpen);
  const canBack = useUiStore((state) => state.viewBack);
  const canForward = useUiStore((state) => state.viewForward);
  const [expanded, setExpanded] = useState(false);
  const bar = typeof document === 'undefined' ? null : document.getElementById('window-bar');
  const popup = useRef(false);
  const navigating = useRef(false);
  const setupPage = page === 'onboarding';
  const collapsed = setupPage || !sidebar;

  useLayoutEffect(() => {
    if (!enabled || !bar) return;
    bar.hidden = false;
    document.body.classList.add('custom-window-chrome');
    return () => {
      document.body.classList.remove('custom-window-chrome');
    };
  }, [enabled, bar]);

  useLayoutEffect(() => {
    if (!enabled || !bar) return;
    bar.classList.toggle('sidebar-collapsed', collapsed);
  }, [bar, collapsed, enabled]);

  async function openMenu(button: HTMLButtonElement) {
    if (popup.current) return;
    popup.current = true;
    setExpanded(true);
    const rect = button.getBoundingClientRect();
    try {
      await host.invoke('window.menu', {
        id: button.dataset.menu,
        x: Math.round(rect.left),
        y: Math.round(rect.bottom + 2),
      });
    } catch (error) {
      host.reportError(error);
    } finally {
      popup.current = false;
      setExpanded(false);
    }
  }

  async function move(delta: number) {
    if (navigating.current || document.querySelector('.modal')) return;
    navigating.current = true;
    try {
      await host.navigateHistory(delta);
    } catch (error) {
      host.reportError(error);
    } finally {
      navigating.current = false;
    }
  }

  useLayoutEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('.modal')) return;
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        ['ArrowLeft', 'ArrowRight'].includes(event.key)
      ) {
        event.preventDefault();
        void move(event.key === 'ArrowLeft' ? -1 : 1);
      } else if (event.key === 'F10' && !event.shiftKey) {
        event.preventDefault();
        document.querySelector<HTMLButtonElement>('#window-bar [data-menu][tabindex="0"]')?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  if (!enabled || !bar) return null;

  return createPortal(
    <>
      <div className="window-brand-cell">
        <nav className="window-menus" aria-label={tr('desktop.windowChrome.applicationMenu')} role="menubar">
          <button
            type="button"
            className="window-brand"
            data-menu="app"
            role="menuitem"
            aria-label={tr('desktop.windowChrome.applicationMenu')}
            aria-haspopup="menu"
            aria-expanded={expanded}
            tabIndex={0}
            onClick={(event) => void openMenu(event.currentTarget)}
            onKeyDown={(event) => {
              const buttons = Array.from(bar.querySelectorAll<HTMLButtonElement>('[data-menu]'));
              const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              if (direction || event.key === 'Home' || event.key === 'End') {
                event.preventDefault();
                const index =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? buttons.length - 1
                      : (buttons.indexOf(event.currentTarget) + direction + buttons.length) % buttons.length;
                buttons.forEach((item, i) => (item.tabIndex = i === index ? 0 : -1));
                buttons[index]?.focus();
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                void openMenu(event.currentTarget);
              }
            }}
          >
            <img className="window-brand-symbol" src="../resources/icon.png" alt="" />
            <img className="brand-wordmark" src="../resources/wordmark.png" alt="OPENBAKA" />
            <Icon name="chevron" />
          </button>
        </nav>
        {setupPage ? null : (
          <button
            type="button"
            className="window-tool"
            data-window-action="windowSidebar"
            data-testid="sidebar"
            aria-label={tr('common.showHideSidebar')}
            title={tr('common.showHideSidebar')}
            aria-expanded={sidebar}
            onClick={() => host.toggleSidebar()}
          >
            <Icon name="panel" />
          </button>
        )}
      </div>
      <div className="window-navigation">
        <button
          type="button"
          className="window-tool"
          data-window-action="windowBack"
          aria-label={tr('desktop.windowChrome.back')}
          title={tr('desktop.windowChrome.back')}
          disabled={!canBack}
          onClick={() => void move(-1)}
        >
          <Icon name="navBack" />
        </button>
        <button
          type="button"
          className="window-tool"
          data-window-action="windowForward"
          aria-label={tr('desktop.windowChrome.forward')}
          title={tr('desktop.windowChrome.forward')}
          disabled={!canForward}
          hidden={!canForward}
          onClick={() => void move(1)}
        >
          <Icon name="navForward" />
        </button>
      </div>
      <div className="window-heading">{title}</div>
      <div className="window-actions">{actions}</div>
    </>,
    bar,
  );
}
