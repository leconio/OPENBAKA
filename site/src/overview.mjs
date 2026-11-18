export const overview = {
  zh: {
    title: 'OPENBAKA — 手机信息与任务助手',
    description:
      'OPENBAKA 在电脑上连接 Android，帮助你跨 App 查询、整理信息，按清单处理任务，并安排重复工作。支持远程查看和人工操作。',
    socialSubtitle: '跨 App 整理信息，按计划处理任务。',
    headline: '手机里的信息和待办，\n交给 AI 处理。',
    intro:
      '跨 App 查找、比较和整理信息，按清单逐项处理。重复的事安排好时间；你可以在电脑上查看结果，也能通过微信交代任务、远程查看或接管手机。',
    primary: '申请测试版',
    secondary: '查看上手指南',
    setup: 'Windows / Mac 连接 Android。自带运行环境，客户端免费；模型由你配置，服务可能另行收费。',
    taskLabel: '你可以这样交代任务',
    taskPrompt: '把收藏里的游玩笔记按地点、片区和活动类型整理成清单。没写清楚的信息标出来。',
    taskSteps: [
      ['给出清单', '对象、要求和要用的 App'],
      ['逐项处理', '查询、比较、整理或操作'],
      ['查看结果', '核对记录，补充下一步要求'],
    ],
    taskNote: '任务示例。使用自己的 Android 设备，具体流程需先在目标 App 中试跑。',
    navWork: '能做什么',
    navRemote: '远程操作',
    batchTitle: '一份清单，\n逐项处理。',
    batchBody:
      '每天要查的资料、要比较的内容，往往分散在几个 App 里。把对象和要求交代清楚，让 OPENBAKA 按清单处理，再把结果整理到同一段对话或文件里。',
    batchRows: [
      ['收集与整理', '查找指定内容，按你给的字段整理，保留待核对的信息。'],
      ['比较与筛选', '明确型号、规格或其他条件，把符合要求的结果放在一起。'],
      ['按清单操作', '给出处理对象和步骤，助手依次执行。你可以核对结果，或继续补充要求。'],
    ],
    appCaption: 'Windows 版真实界面，使用演示数据。示例对话没有调用模型，也未执行手机任务。',
    imageAlt: 'OPENBAKA 桌面对话，展示一份使用演示数据整理的信息清单。',
    excerptTitle: '示例整理结果',
    excerptRows: [
      ['南山', '前海石公园，海边散步。'],
      ['福田', '莲花山公园，公园散步；深圳博物馆，室内参观。'],
    ],
    excerptNote: '开放时间、预约要求和费用待核对。',
    imageLink: '查看完整桌面截图',
    remoteTitle: '人不在电脑前，\n也能接着处理。',
    remoteBody:
      '通过已授权的微信对话发起或补充任务。想看进展时，在对话里请求手机画面链接，再用浏览器查看连接在电脑上的 Android。',
    remoteSteps: [
      ['先看画面', '链接默认仅查看，AI 可以继续执行。'],
      ['亲自操作', '点击接管，等自动操作暂停后再操作手机。'],
      ['交给 AI 继续', '处理好后选择「已完成，继续任务」交还操作权。'],
    ],
    remoteNote:
      '需自行配置 HTTPS 远程访问服务，保持电脑和桌面应用运行、Android 已连接。部分网络、VPN 或防火墙可能阻止直连。',
    remoteLink: '了解远程查看与操作',
    shareLink: '了解临时手机分享',
    remoteDiagramLabel: '远程使用流程',
    remoteDiagram: ['微信交代任务', '浏览器查看手机', '需要时接管', '处理后交还'],
    automationTitle: '重复的事，\n安排成流程。',
    automationBody:
      '把到点执行、常用步骤和本地文件处理放在同一套流程里。需要你处理时，任务会停下来等你。',
    automationCards: [
      ['定时任务与签到', '按一次、每天、工作日或每周执行。手机任务到点在已连接设备上处理，保留结果。'],
      ['常用流程', '把验证过的步骤保存成流程，之后按任务选择，或让模型自动匹配。'],
      ['文件和脚本', '使用持久化工作目录和内置 Node 处理文件；本地脚本可以按时间直接运行。'],
    ],
    automationNote:
      '纯本地脚本排程不需要再次调用模型或连接手机；手机任务仍需要相应模型和设备。停止任务不会撤销已经完成的操作。',
    extendLink: '了解文件、排程与渠道',
    chooseLink: 'OPENBAKA、Codex、DSH 怎么选',
    getTitle: '从一件能核对\n结果的事开始。',
    getBody:
      '准备一台电脑、一部你拥有或获准操作的 Android 手机，以及兼容模型。先完成一个能核对结果的小任务，再安排批量或重复工作。',
    privacyLine:
      '会话和工作目录保存在本机。模型可能收到消息、相关历史、附件和任务所需的手机画面或界面文字。启用前请查看数据分享说明。',
    faqTitle: '开始前，先了解这些。',
    faqs: [
      [
        '可以使用 iPhone 吗？',
        '被操作的手机目前支持 Android。Mac 版本同样连接 Android，不提供 iPhone 自动化。',
      ],
      ['费用怎么算？', '桌面客户端免费。你配置的模型和其他接入服务可能收费，费用与使用限制由对应服务决定。'],
      [
        '电脑关机后，定时任务还能执行吗？',
        '不能。请保持桌面应用运行、模型可访问，所需手机已连接并授权。锁屏、网络变化和服务限制都可能中断任务。',
      ],
      [
        '任务数据会去哪里？',
        '会话、设置和工作目录保存在本机。所选模型可能收到任务消息、相关历史、附件以及需要的手机画面或界面文字；渠道与远程访问也使用你配置的服务。',
      ],
    ],
    docs: {
      examples: {
        title: '把任务交代清楚。',
        intro:
          '先确定对象、条件和想拿到的结果，再安排重复执行。下面是可参考的任务写法，具体流程需要在你的模型和目标 App 中验证。',
        sections: [
          [
            '整理一批信息',
            '给出清单、来源 App 和需要的字段。例如：从指定收藏中整理地点、片区和活动类型；看不到的信息留空。先处理少量内容，逐项核对，再增加数量。',
          ],
          [
            '比较同一批商品',
            '明确商品型号、规格、数量和要查询的平台，分别记录页面可见价格、优惠条件与时间。会员资格、优惠券和运费可能改变实付价格，缺少条件时不要把结果当作同价比较。',
          ],
          [
            '安排后续复查',
            '先试跑查询流程，再设置受支持的执行时间。复查指令应说明要读写哪份工作目录文件、保留哪些历史以及怎样比较。当前预览没有内置商品监控清单、价格曲线或降价提醒，需要自行准备流程并核对。',
          ],
          [
            '安排签到',
            '为每个目标 App 明确签到指令、手机和时间。第一次先手动试跑。记录会区分已签到、已经完成、未确认、失败或需人工；登录、验证码等情况可能需要你处理后重新运行核对。',
          ],
          [
            '批量任务的结果',
            '让助手逐项列出已完成、失败和待确认的内容。先检查少量结果，再扩大范围。当前任务队列串行运行，一个任务可以依次操作已绑定的多台手机。',
          ],
          [
            '保存常用流程',
            '把已经验证的做法保存为流程。后续任务仍应提供本次对象和条件；流程本身不会新增手机或渠道权限。',
          ],
        ],
      },
      remote: {
        title: '远程查看，也能亲自操作。',
        intro:
          '步骤、15 分钟链接和接管按钮在使用文档里。这一页只保留入口。',
        sections: [
          [
            '文档',
            '微信里要链接，以及桌面「手机分享」页的有效期、操作和唤醒解锁，都写在使用文档的「远程查看手机」。',
          ],
        ],
      },
      share: {
        title: '临时手机分享。',
        intro: '桌面「手机分享」页的有效期、操作权限和锁屏密码走哪条路，写在使用文档的「远程查看手机」。',
        sections: [
          [
            '文档',
            '创建链接、只看或接管、允许唤醒和解锁，以及直连失败时回到本机，都在同一页。',
          ],
        ],
      },
      choose: {
        title: '按你的工作方式选工具。',
        intro:
          'OPENBAKA 把 Android 任务、文件、排程和远程操作放在一个桌面应用里。下面比较的是默认使用方式，具体能力还取决于版本、配置和扩展。',
        sections: [
          [
            'OPENBAKA',
            '适合每天需要通过 Android 查询和处理多项信息，希望在同一处安排任务、查看结果并人工操作的人。需要配置模型和手机授权；具体业务流程应先验证。',
          ],
          [
            'Codex 与 Mobile MCP',
            'Codex 提供文件、工具、技能、排程和电脑操作等能力；Mobile MCP 可以为 Codex 接入手机工具。已有这套环境的用户，可以继续组合自己的工作流程。OPENBAKA 提供围绕 Android 任务组织的桌面使用路径。',
          ],
          [
            'DeepSeek Harness',
            'DSH 是 OPENBAKA 使用的 Agent 底座，本身已有 Web UI、工作目录、模型、插件和排程。需要开发或组合自己的 Agent 系统时，可以直接使用 DSH。OPENBAKA 在其上整合手机与任务交互。',
          ],
          [
            'OpenClaw',
            'OpenClaw 提供通用助手、聊天渠道、设备节点和自动化扩展，也有 Android 相关路径。可以按已有渠道、设备环境以及愿意维护的配置来选择。',
          ],
          [
            'Tasker',
            '适合把明确的条件和动作设为 Android 自动化规则。OPENBAKA 的自然语言任务适合需要读取当前界面、根据内容处理并允许中途补充要求的场景；两种方式都应先验证结果。',
          ],
          [
            '先验证你自己的任务',
            '用同一个小任务试跑，比较准备步骤、结果核对和出错后的处理方式。模型、技能、排程或手机操作本身都不是 OPENBAKA 独有的能力。',
          ],
        ],
      },
    },
  },
  en: {
    title: 'OPENBAKA — AI help for your Android tasks',
    description:
      'OPENBAKA connects your computer to Android. Look up and organize information across apps, work through a list, schedule repeat tasks, and view or control your phone remotely.',
    socialSubtitle: 'Help with information and repeat tasks across your Android apps.',
    headline: 'Put AI to work\non your Android.',
    intro:
      'Look things up across apps, compare information, and work through a list. Schedule the jobs you repeat. Check results on your computer, or send a task through WeChat and view or control your connected phone remotely.',
    primary: 'Request the preview',
    secondary: 'Read the setup guide',
    setup:
      'Windows or Mac, connected to Android. The client includes its runtime. The desktop app is free; bring your own model, and model services may charge separately.',
    taskLabel: 'A task you could give it',
    taskPrompt:
      'Organize the trip notes in my saved collection by place, area, and activity. Mark any details the posts do not give.',
    taskSteps: [
      ['Give it a list', 'Items, requirements, and apps'],
      ['Work through it', 'Look up, compare, organize, or act'],
      ['Check the results', 'Review the record and give the next instruction'],
    ],
    taskNote:
      'Example request. Use an Android device you are authorized to operate, and test the workflow in your target apps first.',
    navWork: 'What it does',
    navRemote: 'Remote access',
    batchTitle: 'Give it the list.\nReview the results.',
    batchBody:
      'The information you need is often spread across several apps. Tell OPENBAKA what to look for and how to handle each item. Keep the results together in the conversation or a file.',
    batchRows: [
      [
        'Collect and organize',
        'Find specified content, use the fields you request, and keep missing details visible.',
      ],
      [
        'Compare and filter',
        'Specify the product model, specifications, or other criteria, then bring matching results together.',
      ],
      [
        'Work through a list',
        'Provide the items and steps. Review each result and add instructions when needed.',
      ],
    ],
    appCaption:
      'Actual Windows interface with demonstration data. The example conversation did not call a model or run a phone task.',
    imageAlt: 'OPENBAKA desktop conversation showing an information list made from demonstration data.',
    excerptTitle: 'Example organized notes',
    excerptRows: [
      ['Nanshan', 'Qianhai Stone Park, for a seaside walk.'],
      ['Futian', 'Lianhuashan Park, for a park walk; Shenzhen Museum, for an indoor visit.'],
    ],
    excerptNote: 'Still to check: opening hours, booking requirements, and admission fees.',
    imageLink: 'View the full desktop screenshot',
    remoteTitle: 'Away from your desk?\nYou can still step in.',
    remoteBody:
      'Start a task or add instructions in an authorized WeChat conversation. Ask for a phone-viewing link, then open it in a browser to see the Android connected to your computer.',
    remoteSteps: [
      ['Watch the phone', 'Links open in view-only mode. AI can keep working.'],
      ['Take control', 'Choose Take over. Automatic actions pause before you can operate the phone.'],
      ['Hand it back', 'Choose Done, continue task to return control.'],
    ],
    remoteNote:
      'Requires your own configured HTTPS remote-access service, a running computer and desktop app, and a connected Android. Some networks, VPNs, or firewalls may block a direct connection.',
    remoteLink: 'How remote viewing and control work',
    shareLink: 'Learn about temporary phone sharing',
    remoteDiagramLabel: 'Remote access flow',
    remoteDiagram: [
      'Send a task in WeChat',
      'View the phone in a browser',
      'Take control when needed',
      'Finish and hand it back',
    ],
    automationTitle: 'Put repeat work\non a routine.',
    automationBody:
      'Combine scheduled runs, tested procedures, and local file handling. When your input is needed, the task stops and waits.',
    automationCards: [
      ['Schedules and check-ins', 'Run once, daily, on weekdays, or weekly. Phone tasks run on the connected device and keep the outcome.'],
      ['Reusable workflows', 'Save a tested procedure as a workflow, then select it or let the model match it.'],
      ['Files and scripts', 'Process files in the persistent workspace with the built-in Node runtime. Local scripts can run on a schedule.'],
    ],
    automationNote:
      'Local script schedules run without another model call or a phone. Phone tasks still need the required model and device. Stopping a task does not undo actions already completed.',
    extendLink: 'About files, schedules, and channels',
    chooseLink: 'Choosing between OPENBAKA, Codex, DSH, and other tools',
    getTitle: 'Start with a result you can check.',
    getBody:
      'Bring a computer, an Android you are authorized to operate, and a compatible model. Finish one small task before moving on to batches or repeat work.',
    privacyLine:
      'History and the workspace are stored locally. Your model may receive messages, relevant history, attachments, and required phone screens or interface text. Read the data-sharing information before enabling it.',
    faqTitle: 'Before you begin.',
    faqs: [
      [
        'Can it operate an iPhone?',
        'Phone automation currently supports Android. The Mac app also connects to Android; it does not provide iPhone automation.',
      ],
      [
        'What does it cost?',
        'The desktop client is free. Your model and other connected services may charge separately, with their own fees and usage limits.',
      ],
      [
        'Do scheduled tasks run with the computer off?',
        'No. Keep the desktop app running, the model reachable, and any required phone connected and authorized. Phone locks, network changes, and service limits can interrupt a task.',
      ],
      [
        'Where does task data go?',
        'History, settings, and the workspace are stored locally. Your chosen model may receive messages, relevant history, attachments, and required phone screens or interface text. Channels and remote access also use the services you configure.',
      ],
    ],
    docs: {
      examples: {
        title: 'Give the task a clear brief.',
        intro:
          'Set the items, conditions, and result before scheduling repeat work. These are example requests to adapt and test with your model and target apps.',
        sections: [
          [
            'Organize a set of information',
            'Provide the list, source apps, and fields. For example, organize places from a specified collection by area and activity, leaving unavailable details blank. Start with a few items, check them, then expand the list.',
          ],
          [
            'Compare the same products',
            'Specify the model, specification, quantity, and platforms. Record visible prices, offer conditions, and timestamps separately. Membership, coupons, and delivery can change the total; do not treat prices with missing conditions as directly equivalent.',
          ],
          [
            'Schedule a follow-up',
            'Test the lookup first, then choose a supported schedule. State which workspace file to read and write, what history to keep, and how to compare it. The preview has no built-in product watchlist, price charts, or price-drop alerts. Prepare and check the workflow yourself.',
          ],
          [
            'Schedule a check-in',
            'For each app, specify the instructions, phone, and time. Run it manually first. Records distinguish checked in, already done, unconfirmed, failed, and needs attention. Login or verification may require you to intervene and run the check again.',
          ],
          [
            'Review a batch',
            'Ask for item-by-item completed, failed, and uncertain results. Check a small batch before expanding it. The current queue runs serially; one task can operate its bound phones in sequence.',
          ],
          [
            'Keep a useful procedure',
            'Save a tested method as a workflow. Supply the current items and criteria with later tasks. A workflow does not grant extra device or channel permissions.',
          ],
        ],
      },
      remote: {
        title: 'View your phone. Take control when needed.',
        intro: 'The steps, the 15-minute link, and the control buttons are in the documentation. This page only points there.',
        sections: [
          [
            'Documentation',
            'Requesting a link from WeChat, and duration, control, and wake or unlock on the desktop Phone sharing page, are in View a phone remotely.',
          ],
        ],
      },
      share: {
        title: 'Temporary phone sharing.',
        intro:
          'Duration, control, and where the lock-screen password goes on the desktop Phone sharing page are documented in View a phone remotely.',
        sections: [
          [
            'Documentation',
            'Creating a link, watching or taking control, waking and unlocking, and returning to the computer when a direct connection fails are on that page.',
          ],
        ],
      },
      choose: {
        title: 'Choose around the work you do.',
        intro:
          'OPENBAKA brings Android tasks, files, schedules, and remote control into a desktop app. This compares default workflows; capabilities depend on the version, setup, and extensions.',
        sections: [
          [
            'OPENBAKA',
            'For people who use Android to look up and process many items each day, and want one place to arrange tasks, review results, and take control. Configure a model and phone authorization, then test the workflows you need.',
          ],
          [
            'Codex with Mobile MCP',
            'Codex supports files, tools, skills, schedules, and computer use. Mobile MCP can connect phone tools to Codex. If you already use that setup, you can compose your own workflows. OPENBAKA provides a desktop path organized around Android tasks.',
          ],
          [
            'DeepSeek Harness',
            'DSH is the Agent runtime OPENBAKA uses. It has a Web UI, working directories, models, plugins, and scheduling. Use DSH directly to build or compose your own Agent system; OPENBAKA integrates phone and task interactions on top.',
          ],
          [
            'OpenClaw',
            'OpenClaw provides a general assistant, chat channels, device nodes, and automation extensions, including Android-related paths. Choose around your existing channels, devices, and the configuration you want to maintain.',
          ],
          [
            'Tasker',
            'Tasker is suited to Android rules with defined conditions and actions. OPENBAKA’s natural-language tasks suit work that needs to read the current interface, act on content, and accept further instructions. Test either approach against your own results.',
          ],
          [
            'Try your own task',
            'Run the same small task and compare setup, result checking, and recovery from a problem. Models, skills, schedules, and phone control are not exclusive to OPENBAKA.',
          ],
        ],
      },
    },
  },
};
