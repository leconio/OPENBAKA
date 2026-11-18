import { t as tr, catalogs } from '../../../../../packages/i18n/src/index.mjs';

export type ProblemArea =
  | 'task'
  | 'send'
  | 'phone'
  | 'preview'
  | 'mirror'
  | 'wireless'
  | 'manualConnection'
  | 'wechat'
  | 'channel'
  | 'file'
  | 'general';

export function errorDetail(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return message.replace(/^Error invoking remote method .*?: (?:Error: )?/, '').trim();
}

export function problemMessage(error: unknown, area: ProblemArea, actionsMayHaveRun = false) {
  const detail = errorDetail(error);
  const has = (...fragments: string[]) =>
    fragments.some((fragment) => {
      if (detail.includes(fragment)) return true;
      for (const [key, chinese] of Object.entries(catalogs['zh-CN']))
        if (chinese.includes(fragment) && detail.includes(tr(key))) return true;
      return detail.includes(tr(fragment));
    });
  if (has('上一次操作已中断。请核对手机上的结果，再在本会话继续。'))
    return tr('common.lastOperationInterrupted');
  if (area === 'task' && actionsMayHaveRun) return tr('desktop.feedback.operationInterruptedView');
  if (has('请先解锁手机', '手机已锁屏，请先在桌面接管解锁', '锁屏状态未确认，请先检查设备'))
    return tr('desktop.feedback.unlockPhoneCome');
  if (has('当前模型未配置图片输入', '当前模型不支持图片')) return tr('desktop.feedback.currentModelAccepts');
  if (has('等待队列已满，请先处理已有任务', '手机忙碌，当前设置不接受排队任务'))
    return tr('common.phoneBusyTry');
  if (has('补充尚未确认，请先核对任务', '补充提交状态未确认，请核对任务后再发送'))
    return tr('desktop.feedback.updateHaveSent');
  if (has('请先刷新接管画面', '手机或方向已变化，请重新操作'))
    return tr('desktop.feedback.restorePhonePicture');
  for (const instruction of [
    tr('common.saveConversationCheck'),
    tr('common.serviceStoppingTry'),
    tr('desktop.feedback.previousRunInterrupted'),
    tr('common.phoneBusyTry'),
    tr('common.messagesStillWaiting'),
    tr('common.switchBackUsual'),
    tr('common.cantAttachScreen'),
    tr('common.openPhonesConnect'),
    tr('common.connectAccountFirst'),
  ])
    if (detail.includes(instruction)) return instruction;
  if (has('运行服务未连接，请重启应用', '运行服务已退出', '运行服务意外退出，请重启应用'))
    return tr('desktop.feedback.quitKakabakaOpen');
  if (has('操作等待超时，请查看诊断后核对结果')) return tr('desktop.feedback.tookLongCheck');
  if (has('请先配置模型')) return tr('desktop.feedback.openSettingsModels');
  if (area === 'preview') return tr('desktop.feedback.cantOpenPhone');
  if (area === 'mirror') return tr('desktop.feedback.mirroringWindowCouldnt');
  if (area === 'wireless') return tr('desktop.feedback.phoneDidntConnect');
  if (area === 'manualConnection') return tr('desktop.feedback.checkAddressNumbers');
  if (area === 'wechat') return tr('desktop.feedback.couldntConnectWechat');
  if (area === 'channel') return tr('desktop.feedback.couldntConnectCheck');
  if (area === 'file') return tr('desktop.feedback.cantOpenFile');
  if (
    has('设备未连接或尚未授权', '手机未连接或未授权', '请先连接手机', '手机当前不在线') ||
    /息屏未确认|物理息屏状态未确认|physical screen[ -]off (?:state )?is unconfirmed|screen off is unconfirmed/i.test(
      detail,
    )
  )
    return tr('desktop.feedback.openPhonesCheck');
  if (
    area === 'task' &&
    /模型请求失败|model request|(?:http|status)\s*[45]\d\d|econnrefused|fetch failed|ollama/i.test(detail)
  )
    return tr('desktop.feedback.modelCouldntFinish');
  if (area === 'task') return tr('desktop.feedback.exchangeFinishOpen');
  if (area === 'send') return tr('desktop.feedback.checkConversationSending');
  if (detail.includes('mobile_click_on_screen_at_coordinates')) return tr('desktop.feedback.tapDidntFinish');
  if (area === 'phone') return tr('desktop.feedback.phoneActionDidnt');
  return tr('desktop.feedback.stepDidntFinish');
}

export function problemDetails(error: unknown, escape: (value: string) => string, id?: string) {
  const detail = errorDetail(error);
  return detail
    ? `<details class="fault-details"${id ? ` data-detail="${escape(id)}"` : ''}><summary>${tr('common.troubleshootingDetails')}</summary><pre>${escape(detail)}</pre></details>`
    : '';
}
