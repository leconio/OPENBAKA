import * as React from 'react';
import { Fragment, useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useStore } from 'zustand';
import { officialUrl } from '../../packages/shared/src/site.mjs';
import { t as tr } from '../../packages/i18n/src/share.mjs';
import { createController, type ShareController, type ShareElements } from './controller.js';

function useAppState(controller: ShareController) {
  return useStore(controller.store);
}

function JoinPanel({ controller, state }: { controller: ShareController; state: any }) {
  return (
    <section id="join-panel" className="entry" aria-labelledby="title" hidden={!state.join.visible}>
      <div className="entry-head">
        <div className="wordmark">OPENBAKA</div>
        <button
          className="language-toggle"
          type="button"
          data-lang-toggle=""
          onClick={() => controller.switchLanguage()}
        >
          {state.locale === 'zh-CN' ? 'EN' : '中文'}
        </button>
      </div>
      <h1 id="title">{state.join.title}</h1>
      <p id="intro" hidden={state.join.introHidden}>
        {state.join.intro}
      </p>
      <p id="trust-note" className="trust-note" data-i18n="share.trust.note">
        {tr('share.trust.note')}
      </p>
      <button
        id="join"
        type="button"
        className="primary"
        data-i18n="common.reconnect"
        hidden={!state.join.buttonVisible}
        disabled={state.join.buttonDisabled}
        onClick={() => void controller.openShare()}
      >
        {tr('common.reconnect')}
      </button>
    </section>
  );
}

function Viewer({
  controller,
  state,
  viewerRef,
  mirrorUnitRef,
  toolbarRef,
  videoRef,
  textFormRef,
  phoneTextRef,
  textToggleRef,
  unlockToggleRef,
  unlockDialogRef,
  unlockInputRef,
  unlockTitleRef,
  menuRef,
  moreToggleRef,
  detailsSummaryRef,
}: {
  controller: ShareController;
  state: any;
  viewerRef: React.RefObject<HTMLElement | null>;
  mirrorUnitRef: React.RefObject<HTMLDivElement | null>;
  toolbarRef: React.RefObject<HTMLDivElement | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  textFormRef: React.RefObject<HTMLFormElement | null>;
  phoneTextRef: React.RefObject<HTMLInputElement | null>;
  textToggleRef: React.RefObject<HTMLButtonElement | null>;
  unlockToggleRef: React.RefObject<HTMLButtonElement | null>;
  unlockDialogRef: React.RefObject<HTMLDialogElement | null>;
  unlockInputRef: React.RefObject<HTMLInputElement | null>;
  unlockTitleRef: React.RefObject<HTMLHeadingElement | null>;
  menuRef: React.RefObject<HTMLDetailsElement | null>;
  moreToggleRef: React.RefObject<HTMLElement | null>;
  detailsSummaryRef: React.RefObject<HTMLElement | null>;
}) {
  const composing = useRef(false);
  const inlineFullscreen = state.inlineFullscreen;

  return (
    <section
      id="viewer"
      className={'viewer' + (inlineFullscreen ? ' expanded' : '')}
      aria-labelledby="device-name"
      hidden={!state.viewerVisible}
      ref={viewerRef as React.RefObject<HTMLElement>}
      style={{ '--keyboard-room': state.stage.keyboardRoom || undefined } as React.CSSProperties}
    >
      <header className="viewer-head">
        <div className="viewer-identity">
          <h1 id="device-name">{state.deviceName}</h1>
          <p id="connection" role="status" aria-atomic="true" data-error={String(state.connection.error)}>
            {state.connection.message}
          </p>
        </div>
        <div
          className="viewer-actions"
          role="group"
          data-i18n-aria-label="share.viewer.actionsLabel"
          aria-label={tr('share.viewer.actionsLabel')}
        >
          <div id="ownership" className="ownership" hidden={state.ownership.hidden}>
            <p id="ownership-status" className="sr-only" role="status" aria-atomic="true">
              {state.ownership.status}
            </p>
            <button
              id="take-control"
              type="button"
              aria-describedby="ownership-status"
              hidden={state.ownership.takeControlHidden}
              disabled={state.ownership.takeControlDisabled}
              onClick={() => controller.requestOwnership('takeover')}
            >
              {state.ownership.takeControlLabel}
            </button>
            <button
              id="continue-agent"
              className="primary"
              type="button"
              data-i18n="share.viewer.continueTaskCompact"
              data-i18n-aria-label="share.viewer.continueTask"
              data-i18n-title="share.viewer.continueTask"
              aria-describedby="ownership-status"
              aria-label={tr('share.viewer.continueTask')}
              title={tr('share.viewer.continueTask')}
              hidden={state.ownership.continueHidden}
              disabled={state.ownership.continueDisabled}
              onClick={() => controller.requestOwnership('continue')}
            >
              {tr('share.viewer.continueTaskCompact')}
            </button>
          </div>
          <button
            type="button"
            id="text-toggle"
            className="icon-button"
            data-i18n-aria-label="share.viewer.textToggle"
            aria-label={tr('share.viewer.textToggle')}
            aria-expanded={state.textFormVisible}
            aria-controls="text-form"
            data-i18n-title="share.viewer.textToggle"
            title={tr('share.viewer.textToggle')}
            hidden={state.textToggleHidden}
            onClick={() => (state.textFormVisible ? controller.closeText() : controller.openText())}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="6" width="18" height="12" rx="2" />
              <path d="M7 10h.01m5 0h.01m5 0h.01M8 14h8" />
            </svg>
          </button>
          <button
            type="button"
            id="unlock-toggle"
            className="icon-button"
            data-i18n-aria-label="share.viewer.unlockToggle"
            aria-label={tr('share.viewer.unlockToggle')}
            aria-haspopup="dialog"
            aria-controls="unlock-dialog"
            data-i18n-title="share.viewer.unlockToggle"
            title={tr('share.viewer.unlockToggle')}
            hidden={state.unlock.toggleHidden}
            disabled={state.unlock.toggleDisabled}
            onClick={() => controller.openUnlock()}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="5" y="10" width="14" height="10" rx="2" />
              <path d="M8 10V7a4 4 0 0 1 8 0m-4 7v2" />
            </svg>
          </button>
          <button
            id="fullscreen"
            className="icon-button"
            type="button"
            aria-label={tr(
              state.fullscreenActive ? 'share.viewer.exitFullscreen' : 'share.viewer.fullscreen',
            )}
            aria-pressed={state.fullscreenActive}
            title={tr(state.fullscreenActive ? 'share.viewer.exitFullscreen' : 'share.viewer.fullscreen')}
            onClick={() => void controller.toggleFullscreen()}
          >
            <svg className="expand-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5" />
            </svg>
            <svg className="collapse-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5" />
            </svg>
          </button>
          <details
            id="viewer-menu"
            className="viewer-menu"
            open={state.menuOpen}
            ref={menuRef}
            onToggle={(event) => controller.setMenuOpen(event.currentTarget.open)}
          >
            <summary
              id="more-toggle"
              className="icon-button"
              data-i18n-aria-label="share.viewer.more"
              data-i18n-title="share.viewer.more"
              aria-label={tr('share.viewer.more')}
              title={tr('share.viewer.more')}
              ref={moreToggleRef}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="5" cy="12" r="1" />
                <circle cx="12" cy="12" r="1" />
                <circle cx="19" cy="12" r="1" />
              </svg>
            </summary>
            <div className="viewer-menu-panel">
              <p id="ownership-info" className="menu-note" hidden={state.ownership.hidden}>
                {state.ownership.status}
              </p>
              <button
                id="details-toggle"
                className="menu-action"
                type="button"
                aria-expanded={state.detailsOpen}
                aria-controls="connection-details"
                data-i18n="share.details.summary"
                onClick={() => {
                  const next = !state.detailsOpen;
                  controller.detailsToggle(next);
                  window.setTimeout(
                    () =>
                      (next ? detailsSummaryRef.current : moreToggleRef.current)?.focus({
                        preventScroll: true,
                      }),
                    0,
                  );
                }}
              >
                {tr('share.details.summary')}
              </button>
              <button
                className="menu-action"
                type="button"
                data-lang-toggle=""
                onClick={() => controller.switchLanguage()}
              >
                {state.locale === 'zh-CN' ? 'EN' : '中文'}
              </button>
              <button
                id="disconnect"
                className="menu-action"
                type="button"
                data-i18n="common.disconnect"
                onClick={() => controller.disconnect()}
              >
                {tr('common.disconnect')}
              </button>
            </div>
          </details>
        </div>
      </header>
      <div
        id="mirror-unit"
        className="mirror-unit"
        ref={mirrorUnitRef}
        style={
          {
            '--screen-ratio': state.stage.ratio || undefined,
            '--stage-width': state.stage.width || undefined,
          } as React.CSSProperties
        }
      >
        <div className="phone-frame">
          <div className="stage">
            <video
              id="screen"
              ref={videoRef}
              autoPlay
              playsInline
              webkit-playsinline=""
              muted
              data-i18n-aria-label="share.viewer.liveScreen"
              aria-label={tr('share.viewer.liveScreen')}
              onPlaying={() => controller.onVideoPlaying()}
              onPause={() => controller.onVideoPause()}
              onWaiting={() => controller.onVideoWaiting()}
              onCanPlay={() => controller.onVideoCanPlay()}
              onEnded={() => controller.onVideoEnded()}
              onResize={() => controller.onVideoResize()}
              onPointerDown={(event) => controller.pointerDown(event.nativeEvent)}
              onPointerMove={(event) => controller.pointerMove(event.nativeEvent)}
              onPointerUp={(event) => controller.pointerUp(event.nativeEvent)}
              onPointerCancel={(event) => controller.pointerUp(event.nativeEvent)}
              onLostPointerCapture={(event) => controller.pointerUp(event.nativeEvent)}
            ></video>
            <div
              id="video-placeholder"
              className="video-placeholder"
              aria-hidden="true"
              hidden={state.video.placeholderHidden}
            ></div>
            <div className="stage-actions">
              <button
                id="play-video"
                type="button"
                data-i18n="share.viewer.play"
                hidden={!state.video.playVisible}
                onClick={() => controller.onVideoPlayRequest()}
              >
                {tr('share.viewer.play')}
              </button>
              <button
                id="reconnect"
                type="button"
                data-i18n="common.reconnect"
                hidden={!state.video.reconnectVisible}
                onClick={() => controller.manualReconnect()}
              >
                {tr('common.reconnect')}
              </button>
            </div>
          </div>
          <div id="toolbar" className="toolbar" ref={toolbarRef} hidden={state.toolbarHidden}>
            <div
              id="controls"
              className="controls"
              role="group"
              data-i18n-aria-label="share.viewer.navigationLabel"
              aria-label={tr('share.viewer.navigationLabel')}
              hidden={state.controlsHidden}
            >
              {[
                ['back', 'share.viewer.back', <path key="back" d="m14 6-6 6 6 6" />],
                ['home', 'share.viewer.home', <path key="home" d="m4 11 8-7 8 7v8H4z" />],
                [
                  'recent',
                  'share.viewer.recents',
                  <rect key="recent" x="5" y="5" width="14" height="14" rx="2" />,
                ],
              ].map(([key, labelKey, icon]) => (
                <button
                  key={key as string}
                  type="button"
                  className="icon-button"
                  data-key={key}
                  data-i18n-aria-label={labelKey}
                  aria-label={tr(labelKey as string)}
                  data-i18n-title={labelKey}
                  title={tr(labelKey as string)}
                  onClick={() => controller.sendKey(key as string)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    {icon}
                  </svg>
                </button>
              ))}
            </div>
          </div>
          <p className="session-meta">
            <span id="expiry">{state.expiry}</span>
          </p>
        </div>
      </div>
      <div className="viewer-side">
        <p className="viewer-note muted" data-i18n="share.trust.note">
          {tr('share.trust.note')}
        </p>
        <p className="viewer-help">
          <a
            data-site-path="/docs/remote/"
            data-i18n="share.site.help"
            href={officialUrl('/docs/remote/', state.locale)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr('share.site.help')}
          </a>
          <a
            data-site-path="/privacy/"
            data-i18n="share.site.privacy"
            href={officialUrl('/privacy/', state.locale)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr('share.site.privacy')}
          </a>
        </p>
        <details
          id="connection-details"
          open={state.detailsOpen}
          onToggle={(event) => controller.onDetailsToggle(event.currentTarget.open)}
        >
          <summary ref={detailsSummaryRef} data-i18n="share.details.summary">
            {tr('share.details.summary')}
          </summary>
          <p className="muted" data-i18n="share.details.hint">
            {tr('share.details.hint')}
          </p>
          <p id="network-help" hidden={state.networkHelp.hidden}>
            {state.networkHelp.text}
          </p>
          <dl id="diagnostics">
            {state.diagnostics.map(([key, value]: [string, string], index: number) => (
              <Fragment key={index}>
                <dt>{key}</dt>
                <dd>{value}</dd>
              </Fragment>
            ))}
          </dl>
        </details>
      </div>
      <form
        id="text-form"
        className="form-row"
        ref={textFormRef}
        hidden={!state.textFormVisible}
        onSubmit={(event) => {
          event.preventDefault();
          if (!composing.current && state.textValue) controller.sendText(state.textValue);
        }}
      >
        <label className="sr-only" htmlFor="phone-text" data-i18n="share.text.label">
          {tr('share.text.label')}
        </label>
        <input
          id="phone-text"
          ref={phoneTextRef}
          maxLength={2000}
          autoComplete="off"
          data-i18n-placeholder="share.text.placeholder"
          placeholder={tr('share.text.placeholder')}
          value={state.textValue}
          onChange={(event) => controller.setTextValue(event.currentTarget.value)}
          onBlur={() => window.setTimeout(() => controller.positionText(), 50)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
              event.preventDefault();
          }}
        />
        <button className="primary" type="submit" data-i18n="share.text.send">
          {tr('share.text.send')}
        </button>
        <button
          id="text-close"
          className="icon-button"
          type="button"
          data-i18n-aria-label="common.close"
          data-i18n-title="common.close"
          aria-label={tr('common.close')}
          title={tr('common.close')}
          onClick={() => {
            controller.closeText();
            textToggleRef.current?.focus();
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18" />
          </svg>
        </button>
      </form>
      <dialog
        id="unlock-dialog"
        className="unlock-dialog"
        aria-labelledby="unlock-title"
        ref={unlockDialogRef}
        onCancel={(event) => {
          event.preventDefault();
          controller.dismissUnlock();
        }}
      >
        <form
          id="unlock-form"
          className="unlock-form"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (controller.submitUnlock() === 'invalid') unlockInputRef.current?.focus();
          }}
        >
          <h2 id="unlock-title" tabIndex={-1} ref={unlockTitleRef} data-i18n="share.unlock.title">
            {tr('share.unlock.title')}
          </h2>
          <label htmlFor="unlock-password" data-i18n="share.unlock.passwordLabel">
            {tr('share.unlock.passwordLabel')}
          </label>
          <input
            id="unlock-password"
            ref={unlockInputRef}
            type="password"
            autoComplete="off"
            maxLength={64}
            spellCheck={false}
            aria-describedby="unlock-hint"
            value={state.unlockPassword}
            disabled={state.unlock.inputDisabled}
            onChange={(event) => controller.setUnlockPassword(event.currentTarget.value)}
          />
          <div>
            <p id="unlock-hint" data-i18n="share.unlock.hint">
              {state.unlock.hint}
            </p>
            <p
              id="unlock-feedback"
              role="status"
              aria-atomic="true"
              data-error={String(state.unlock.feedbackError)}
            >
              {state.unlock.feedback}
            </p>
          </div>
          <div className="unlock-actions">
            <button
              id="unlock-cancel"
              className="quiet"
              type="button"
              data-i18n="common.cancel"
              disabled={state.unlock.cancelDisabled}
              onClick={() => controller.cancelUnlock()}
            >
              {tr('common.cancel')}
            </button>
            <button
              id="unlock-submit"
              className="primary"
              type="submit"
              disabled={state.unlock.submitDisabled}
            >
              {state.unlock.submitLabel}
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}

function Footer({ state }: { state: any }) {
  return (
    <footer className="site-links">
      <span className="wordmark">OPENBAKA</span>
      <a
        data-site-path="/docs/remote/"
        data-i18n="share.site.help"
        href={officialUrl('/docs/remote/', state.locale)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {tr('share.site.help')}
      </a>
      <a
        data-site-path="/privacy/"
        data-i18n="share.site.privacy"
        href={officialUrl('/privacy/', state.locale)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {tr('share.site.privacy')}
      </a>
      <a
        data-site-path="/support/"
        data-i18n="share.site.support"
        href={officialUrl('/support/', state.locale)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {tr('share.site.support')}
      </a>
    </footer>
  );
}

export function App({ controller }: { controller: ShareController }) {
  const state = useAppState(controller);
  const viewerRef = useRef<HTMLElement>(null);
  const mirrorUnitRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const textFormRef = useRef<HTMLFormElement>(null);
  const phoneTextRef = useRef<HTMLInputElement>(null);
  const textToggleRef = useRef<HTMLButtonElement>(null);
  const unlockToggleRef = useRef<HTMLButtonElement>(null);
  const unlockDialogRef = useRef<HTMLDialogElement>(null);
  const unlockInputRef = useRef<HTMLInputElement>(null);
  const unlockTitleRef = useRef<HTMLHeadingElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const moreToggleRef = useRef<HTMLElement>(null);
  const detailsSummaryRef = useRef<HTMLElement>(null);
  const unlockWasOpen = useRef(false);

  useEffect(() => {
    const elements: ShareElements = {
      video: videoRef.current,
      viewer: viewerRef.current,
      mirrorUnit: mirrorUnitRef.current,
      toolbar: toolbarRef.current,
      textForm: textFormRef.current,
      phoneText: phoneTextRef.current,
    };
    controller.attachElements(elements);
    controller.start();
  }, [controller]);

  useEffect(() => {
    const dialog = unlockDialogRef.current;
    if (!dialog) return;
    if (state.unlock.open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      unlockTitleRef.current?.focus();
    } else if (!state.unlock.open && dialog.open) {
      dialog.close();
    }
  }, [state.unlock.open]);

  useEffect(() => {
    if (unlockWasOpen.current && !state.unlock.open) {
      const toggle = unlockToggleRef.current;
      if (toggle && !toggle.hidden && !toggle.disabled) toggle.focus({ preventScroll: true });
    }
    unlockWasOpen.current = state.unlock.open;
  }, [state.unlock.open]);

  useEffect(() => {
    document.body.classList.toggle('viewer-expanded', state.inlineFullscreen);
    return () => document.body.classList.remove('viewer-expanded');
  }, [state.inlineFullscreen]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!state.menuOpen) return;
      const menu = menuRef.current;
      if (event.target instanceof Node && menu && !menu.contains(event.target)) controller.setMenuOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [controller, state.menuOpen]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || state.unlock.open) return;
      if (state.menuOpen) {
        controller.setMenuOpen(false);
        moreToggleRef.current?.focus({ preventScroll: true });
      } else if (state.textFormVisible) {
        controller.closeText();
        textToggleRef.current?.focus();
      } else if (state.inlineFullscreen) {
        void controller.exitFullscreen();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [controller, state.unlock.open, state.menuOpen, state.textFormVisible, state.inlineFullscreen]);

  useEffect(() => {
    if (!state.textFormVisible) return;
    phoneTextRef.current?.focus();
    controller.positionText();
    const timer = window.setTimeout(() => controller.positionText(), 50);
    return () => window.clearTimeout(timer);
  }, [controller, state.textFormVisible]);

  return (
    <>
      <main>
        <JoinPanel controller={controller} state={state} />
        <Viewer
          controller={controller}
          state={state}
          viewerRef={viewerRef}
          mirrorUnitRef={mirrorUnitRef}
          toolbarRef={toolbarRef}
          videoRef={videoRef}
          textFormRef={textFormRef}
          phoneTextRef={phoneTextRef}
          textToggleRef={textToggleRef}
          unlockToggleRef={unlockToggleRef}
          unlockDialogRef={unlockDialogRef}
          unlockInputRef={unlockInputRef}
          unlockTitleRef={unlockTitleRef}
          menuRef={menuRef}
          moreToggleRef={moreToggleRef}
          detailsSummaryRef={detailsSummaryRef}
        />
      </main>
      <Footer state={state} />
    </>
  );
}

export function mountApp() {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('root');
  if (!container) return;
  const controller = createController();
  const root = createRoot(container);
  // Render before DOMContentLoaded so integrations can reach the media element,
  // matching the previous server-rendered markup.
  flushSync(() => root.render(<App controller={controller} />));
}

mountApp();
