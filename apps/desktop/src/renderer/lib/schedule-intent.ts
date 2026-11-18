export type Repeat = 'once' | 'daily' | 'weekdays' | 'weekly';
export type DeviceTrigger = { kind: string; app?: string; threshold?: number | null };
export type ScheduleDraft = {
  repeat?: Repeat;
  date?: string;
  weekdays?: number[];
  time?: string;
  app?: string;
  prompt: string;
  event?: DeviceTrigger;
};

export function localDate(days = 0) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function chineseHour(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = '零一二三四五六七八九';
  const [tens, units] = value.replace('两', '二').split('十');
  if (units === undefined) return digits.indexOf(tens);
  return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
}

function targetApp(prompt: string) {
  const app =
    prompt.match(/打开\s*[「『“"']?([^，,。！!]{1,80}?)[」』”"']?\s*(?:进行)?(?:签到|打卡)/)?.[1] ||
    prompt.match(
      /(?:open|check[ -]in (?:on|in))\s+["']?(.+?)["']?(?:\s+(?:and|to)\s+check[ -]in|[,.!](?=\s|$)|$)/i,
    )?.[1];
  return app?.trim();
}

function deviceIntent(text: string): ScheduleDraft | null {
  const foreground =
    text.match(
      /^(?:当)?\s*[「“"]?([^「」“"，,。]{1,80}?)[」”"]?\s*(进入|离开)\s*前台(?:时|后)[，,：:\s]*(.+)/,
    ) || text.match(/^when\s+["']?([^"',]{1,80}?)["']?\s+(enters|leaves)\s+(?:the\s+)?foreground[, :]+(.+)/i);
  if (foreground) {
    const [, name, transition, action] = foreground;
    const prompt = action.trim();
    return {
      event: { kind: /^(进入|enters)$/i.test(transition) ? 'app-enter' : 'app-leave', app: name.trim() },
      app: targetApp(prompt),
      prompt,
    };
  }
  const power = text.match(
    /^(?:当)?(?:手机)?(接上电源|拔掉电源|开始充电|停止充电|连接\s*Wi-?Fi|断开\s*Wi-?Fi|息屏|亮屏|锁屏|解锁)(?:时|后)[，,：:\s]*(.+)/i,
  );
  const notification = text.match(
    /^(?:当)?收到\s*[「“"]?([^「」“”"，,。]{1,80}?)[」”"]?\s*(?:的)?(?:新)?通知(?:时|后)[，,：:\s]*(.+)/,
  );
  const english = text.match(
    /^when (?:the )?phone (is plugged in|is unplugged|connects to wi-?fi|disconnects from wi-?fi)[,:\s]+(.+)/i,
  );
  const match = power || notification || english;
  if (!match) return null;
  const kinds: Record<string, string> = {
    接上电源: 'power-on',
    拔掉电源: 'power-off',
    开始充电: 'charging-start',
    停止充电: 'charging-stop',
    连接wifi: 'wifi-connected',
    断开wifi: 'wifi-disconnected',
    息屏: 'screen-off',
    亮屏: 'screen-on',
    锁屏: 'device-locked',
    解锁: 'device-unlocked',
    'is plugged in': 'power-on',
    'is unplugged': 'power-off',
    'connects to wifi': 'wifi-connected',
    'disconnects from wifi': 'wifi-disconnected',
  };
  const event = notification
    ? { kind: 'app-notification', app: match[1].trim() }
    : {
        kind: kinds[
          match[1]
            .replace(/wi-?fi/i, 'wifi')
            .replace(/^(连接|断开)\s+/, '$1')
            .toLowerCase()
        ],
      };
  const prompt = match[2].trim();
  return event.kind && prompt ? { event, app: targetApp(prompt), prompt } : null;
}

export function scheduleIntent(message: string): ScheduleDraft | 'list' | null {
  const request = message
    .trim()
    .replace(/^(?:(?:请|帮我|麻烦)\s*)+/, '')
    .replace(/^please\s+/i, '');
  if (
    /^(?:查看|管理|列出|显示)\s*(?:我的|所有)?\s*(?:自动|定时|触发|手机事件|事件)任务(?:列表)?[。！!]?$/.test(
      request,
    ) ||
    /^(?:show|list|view|manage)\s+(?:me\s+)?(?:(?:my|all)\s+)?(?:automations|scheduled tasks|event-triggered tasks)[.!]?$/i.test(
      request,
    )
  )
    return 'list';
  if (/[?？]$/.test(request)) return null;
  const creation =
    request.match(
      /^(?:创建|新建|设置|添加|安排)\s*(?:一[个条项]\s*)?(定时|触发|手机事件|事件|自动)任务(?:吧)?(?=$|[\s，,：:。！!])/,
    ) ||
    request.match(
      /^(?:create|add|set up|new)\s+(?:(?:a|an)\s+)?(scheduled task|phone event task|event-triggered task|automation)\b/i,
    );
  const text = (creation ? request.slice(creation[0].length).replace(/^[\s，,：:。.!！]+/, '') : request)
    .replace(/^在\s*/, '')
    .replace(/^(?:please\s+)?(?:schedule(?:\s+a\s+task)?[ :]*|remind me to\s+)/i, '');
  const fallback: ScheduleDraft | null = creation
    ? {
        app: targetApp(text),
        prompt: text,
        time: '',
        event: /^(?:触发|手机事件|事件|phone event task|event-triggered task)$/i.test(creation[1])
          ? { kind: '' }
          : undefined,
      }
    : null;
  const zh = text.match(
    /^(每天|每日|每(?:个)?工作日|每(?:周|星期)([一二三四五六日天](?:[、，,和及与]\s*(?:周|星期)?[一二三四五六日天])*)|今天|明天|后天|20\d{2}-\d{2}-\d{2})/,
  );
  const en = zh
    ? null
    : text.match(
        /^(every day|daily|(?:on\s+|every\s+)?weekdays?\b|every\s+((?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:(?:,?\s+and\s+|,\s*)(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))*)|today|tomorrow|on 20\d{2}-\d{2}-\d{2})/i,
      );
  const cadence = zh || en;
  if (!cadence || fallback?.event) return deviceIntent(text) || fallback;
  const rule = cadence[0].toLowerCase();
  const weekdays = zh?.[2]
    ? [...zh[2].matchAll(/[一二三四五六日天]/g)].map(([day]) =>
        Math.min(7, '一二三四五六日天'.indexOf(day) + 1),
      )
    : en && en[2]
      ? (en[2].toLowerCase().match(/[a-z]+day/g) || []).map(
          (day) =>
            ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'].indexOf(day) + 1,
        )
      : [];
  const repeat = weekdays.length
    ? 'weekly'
    : /工作日|weekday/.test(rule)
      ? 'weekdays'
      : /每天|每日|daily|every day/.test(rule)
        ? 'daily'
        : 'once';
  const date =
    repeat === 'once'
      ? rule.match(/\d{4}-\d{2}-\d{2}/)?.[0] ||
        localDate(/明天|tomorrow/.test(rule) ? 1 : rule === '后天' ? 2 : 0)
      : '';
  const tail = text.slice(cadence[0].length).replace(/^[\s，,]+/, '');
  const zhTime = zh
    ? tail.match(
        /^(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2}|[零一二两三四五六七八九十]{1,3})\s*(?::([0-5]\d)|[点时時](?:钟)?\s*(?:(半)|([0-5]?\d)\s*分?)?)/,
      )
    : null;
  const enTime = en ? tail.match(/^(?:at\s+)?(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?(?=\s|[,.;]|$)/i) : null;
  if (!zhTime && !enTime) return fallback;
  let hour = zhTime ? chineseHour(zhTime[2]) : Number(enTime?.[1]);
  const minute = Number(zhTime?.[3] || (zhTime?.[4] ? '30' : zhTime?.[5]) || enTime?.[2] || 0);
  if (enTime && /^(am|pm)$/i.test(enTime[3] || '') && hour >= 1 && hour <= 12)
    hour = (hour % 12) + (enTime[3].toLowerCase() === 'pm' ? 12 : 0);
  if (zhTime && /中午|下午|傍晚|晚上/.test(zhTime[1] || '') && hour < 12) hour += 12;
  if (zhTime?.[1] === '凌晨' && hour === 12) hour = 0;
  const time =
    Number.isInteger(hour) && hour >= 0 && hour < 24
      ? String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
      : '';
  const prompt = tail.slice((zhTime || enTime)?.[0].length || 0).replace(/^[\s，,：:]+/, '');
  return { repeat, date, weekdays, time, app: targetApp(prompt), prompt };
}
