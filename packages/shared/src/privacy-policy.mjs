export function privacyPolicy(locale, profile) {
  const en = locale === 'en' || locale?.startsWith('en-');
  const contact = profile.supportEmail || profile.supportUrl;
  return {
    title: en ? 'OPENBAKA Privacy Policy' : 'OPENBAKA 隐私政策',
    revision: profile.privacyRevision,
    sections: en
      ? [
          [
            'Contact',
            profile.supportEmail
              ? `${profile.publisherDisplayName} publishes and maintains OPENBAKA. For privacy requests, support, or reports of inappropriate AI content, email ${contact}.`
              : `${profile.publisherDisplayName} publishes and maintains OPENBAKA. General support is available at ${contact}. Ask the maintainer for a private contact before sharing personal information.`,
          ],
          [
            'What the app does',
            'OPENBAKA is a desktop AI assistant for Android phone operations and local workspace tasks. You choose and configure the model service. The desktop app is free; model providers and connected services may charge separately. Features and service availability depend on your device, provider, account, and region.',
          ],
          [
            'Sharing with AI services',
            'After you authorize sharing, your selected main model receives your messages, relevant conversation history, task attachments and media, and phone screenshots or interface text needed for the task. If enabled, the decision model receives the task goal and relevant interface text and control candidates. A local endpoint can still forward requests to a cloud model, including Ollama cloud models. Check your model service settings and its privacy policy.',
          ],
          [
            'Your choices',
            'In the Microsoft Store edition, the app asks before sending task data to a configured model. Changing the model destination or model requires fresh authorization. You can revoke authorization in Settings > Data controls; this stops active AI tasks and blocks later requests until you authorize sharing again. Data already received by a provider is subject to that provider’s retention and deletion policy. Phone access, channel access, local file access and model sharing are separate permissions.',
          ],
          [
            'Local storage and credentials',
            'Conversation history, settings, schedules, diagnostic logs, attachments, screenshots and the workspace are stored on your computer. Saved secrets use the operating system’s credential protection. Model API keys are sent to the configured model endpoint for authentication; they are not included in the assistant’s task instructions. Phone unlock secrets are used locally for the phone unlock feature. Protect your computer, backups and exported files.',
          ],
          [
            'Connected services',
            'Connecting a chat channel sends authentication and message data to that service. After you allow a conversation, its messages can start tasks and replies can return through that channel. Local file access is separately controlled. Remote phone sharing uses your configured signaling service; phone media travels between the connected peers. The phone network feature routes phone traffic through this computer when enabled. These services have their own terms and privacy policies. WhatsApp is available when running from source.',
          ],
          [
            'Retention and deletion',
            'Use the app’s data settings to clear conversation history, screenshots or logs, or open the local data folder to manage your files. Stop tasks and disconnect channels before removing data. Back up anything you need before uninstalling or resetting the Store app. Exported files and backups must be deleted separately. Contact the maintainer to request deletion of support correspondence.',
          ],
          [
            'Support and AI content reports',
            profile.supportEmail
              ? 'The report form opens an email draft containing only the text you enter and the app version. The app does not automatically attach conversations, screenshots, diagnostic archives or API keys. Review the draft and send it yourself. We use the information you submit to investigate and respond; share only what is needed.'
              : 'Reports shared on public GitHub issues can be read by other people. Include only information suitable for public disclosure. Use a private channel for sensitive reports.',
          ],
          [
            'International processing and changes',
            'Your chosen model, channel, or remote access service may process data in another country. Review those services before enabling them. This policy describes the app version distributed with it. Changes affecting AI sharing require renewed authorization in the Store edition.',
          ],
        ]
      : [
          [
            '联系我们',
            profile.supportEmail
              ? `${profile.publisherDisplayName} 发布和维护 OPENBAKA。隐私请求、使用支持或 AI 不当内容举报，请发送邮件至 ${contact}。`
              : `${profile.publisherDisplayName} 发布和维护 OPENBAKA。一般使用问题可在 ${contact} 提出。涉及个人信息时，请先向维护者索取私下联系方式。`,
          ],
          [
            '应用用途',
            'OPENBAKA 是用于操作 Android 手机和处理本地工作目录任务的桌面 AI 助手。模型服务由你选择并配置。桌面应用免费，模型供应商和接入服务可能另行收费。功能和服务是否可用，取决于设备、供应商、账号和所在地区。',
          ],
          [
            '向 AI 服务分享数据',
            '获得你的授权后，所选主模型会收到你的消息、相关会话历史、任务附件和媒体，以及完成任务所需的手机画面或界面文字。启用决策模型时，它会收到任务目标、相关界面文字和候选控件。本机接口也可能把请求转发至云端，包括 Ollama 云模型。请核对模型服务设置及其隐私政策。',
          ],
          [
            '你的选择',
            'Microsoft Store 版会在向配置的模型发送任务数据前征求授权。更换模型地址或模型后需重新授权。可在“设置 > 数据控制”中撤回；撤回会停止正在运行的 AI 任务，并阻止后续请求，直到你重新授权。供应商已经收到的数据，按其保留和删除政策处理。手机访问、渠道接入、本地文件访问和模型数据分享分别授权。',
          ],
          [
            '本机数据与凭据',
            '会话、设置、定时任务、诊断日志、附件、截图和工作目录保存在你的电脑。保存的密钥使用操作系统凭据保护。模型 API Key 仅向你配置的模型接口用于身份验证，不会写入助手的任务指令。手机解锁凭据仅在本机用于解锁功能。请保护好电脑、备份和导出文件。',
          ],
          [
            '接入服务',
            '连接聊天渠道时，身份验证及消息数据会发送给该服务。你授权的对话可触发任务，回复可经该渠道返回；本地文件访问需另行开启。远程查看手机使用你配置的信令服务，手机媒体在连接的双方之间传输。启用手机网络功能后，手机流量会经这台电脑转发。各项服务适用各自的条款和隐私政策。从源码运行时可使用 WhatsApp。',
          ],
          [
            '保留与删除',
            '可在应用的数据设置中清理会话、截图或日志，也可打开本机数据目录管理文件。删除前请停止任务并断开渠道。卸载或重置商店应用前，请先备份需要保留的内容。导出文件和备份需要单独删除。需要删除你提交的支持信息时，请联系维护者。',
          ],
          [
            '支持与 AI 内容举报',
            profile.supportEmail
              ? '举报表单会打开邮件草稿，只包含你填写的文字和应用版本。应用不会自动附加会话、截图、诊断包或 API Key。请核对草稿后自行发送。我们仅使用你提交的必要信息调查和回复。'
              : '公开的 GitHub issue 可被他人阅读。请仅提交可以公开的信息，通过私下渠道报告敏感内容。',
          ],
          [
            '跨境处理与政策变更',
            '你选择的模型、聊天或远程访问服务可能在其他国家或地区处理数据。启用前请了解相关服务。本政策对应随包提供的应用版本。商店版涉及 AI 分享范围的变更，需要重新获得授权。',
          ],
        ],
  };
}

export function privacyText(profile) {
  return ['zh-CN', 'en']
    .map((locale) => {
      const policy = privacyPolicy(locale, profile);
      return `${policy.title}\n${policy.revision}\n\n${policy.sections.map((section) => section.join('\n')).join('\n\n')}`;
    })
    .join('\n\n---\n\n');
}

export function privacyHtml(profile) {
  const escape = (s) =>
    String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
  const articles = ['zh-CN', 'en'].map((locale) => {
    const policy = privacyPolicy(locale, profile);
    return `<article lang="${locale}" id="${locale}"><h1>${escape(policy.title)}</h1><p>${escape(policy.revision)}</p>${policy.sections.map(([heading, body]) => `<section><h2>${escape(heading)}</h2><p>${escape(body)}</p></section>`).join('')}</article>`;
  });
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>OPENBAKA Privacy Policy</title><style>body{margin:40px auto;padding:0 24px;max-width:72ch;font:16px/1.7 system-ui,sans-serif;color:#242424;background:#fff}h1{font-size:28px}h2{font-size:20px;margin-top:32px}a{color:#2455a4}article+article{margin-top:64px;border-top:1px solid #ddd;padding-top:32px}</style><nav><a href="#zh-CN">简体中文</a> · <a href="#en">English</a></nav>${articles.join('')}</html>\n`;
}
