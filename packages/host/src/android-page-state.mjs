import { observationElements } from './android-observation.mjs';
import { t as tr } from '../../i18n/src/index.mjs';

export function androidPageState(elements) {
  const ids = elements.map((e) => e.identifier || '');
  if (
    ids.some((id) =>
      /^(?:android|com\.(?:android|google\.android)\.intentresolver):id\/(?:resolver_list|resolver_grid|resolver_empty_state|profile_pager|button_once|button_always)$/.test(
        id,
      ),
    )
  )
    return { kind: 'blocked', reason: 'app_chooser' };
  if (
    ids.some((id) =>
      /^com\.(?:android|google\.android)\.permissioncontroller:id\/(?:permission_message|permission_allow_button|permission_deny_button|grant_dialog)$/.test(
        id,
      ),
    )
  )
    return { kind: 'blocked', reason: 'permission_dialog' };
  const content = elements.filter(
    (e) =>
      e.package !== 'com.android.systemui' &&
      !/^com\.android\.systemui:/.test(e.identifier || '') &&
      (e.text ||
        e.label ||
        e.editable ||
        e.clickable ||
        /WebView|SurfaceView|TextureView/.test(e.type || '')),
  );
  if (!content.length && elements.length) return { kind: 'transition', reason: 'no_app_content' };
  if (!elements.length) return { kind: 'unknown', reason: 'empty_tree' };
  return { kind: 'ready' };
}
export function observePageState(result) {
  if (result.isError) return result;
  let pageState;
  try {
    pageState =
      result.structuredContent?.uiSnapshot?.backend === 'android-rpc'
        ? result.structuredContent.pageState
        : null;
    pageState ||= androidPageState(observationElements(result));
  } catch {
    return result;
  }
  const text =
    pageState.kind === 'blocked'
      ? tr('host.systemDialogBlocking')
      : pageState.kind === 'transition'
        ? tr('host.systemInterfaceVisible')
        : '';
  return {
    ...result,
    structuredContent: { ...result.structuredContent, pageState },
    content: [...(text ? [{ type: 'text', text }] : []), ...(result.content || [])],
  };
}
