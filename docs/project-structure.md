# 项目结构

源码、资源原稿、构建结果和本机数据分别管理。桌面前端不再把 JavaScript 编译回 TypeScript 所在目录。

```text
apps/desktop/
  src/
    main/index.cjs          Electron 主进程
    preload/index.cjs       受限 IPC 桥接
    renderer/
      app.ts                启动、宿主状态同步与手机控制组合根
      index.html
      app/
        App.tsx             一次性挂载 React 外壳
        overlays.tsx        全局 React 弹层（定时任务草稿、SKILL 选择器）
      host/
        context.tsx         页面到宿主、导航和确认框的 React Context
      state/
        host.ts             宿主快照 store
        ui.ts               页面筛选与临时 UI 状态
        activity.ts         任务动态面板状态
        workbench.ts        工作台草稿、附件和队列状态
      pages/                首次设置、历史、设备、SKILL、定时任务、渠道、设置、决策模型、微信和工作台页面
      components/           Radix 组件、按钮/图标、外壳、窗口栏、工作台/手机面板、连接指引、任务动态、模型编辑、设备详情、小弹窗和确认/未保存弹窗
      lib/
        helpers.tsx         状态、日期、设备名等 React 辅助函数
        feedback.ts         错误详情与用户提示
        format.ts           时间、模型和回答格式化
        models.ts           模型标签
        phone-network.ts    手机网络转发说明
        schedule-intent.ts  定时任务意图解析
        settings.ts         设置区段名称归一化
        phone/              手势、输入、投屏与图库控制器
      styles/base.css       公共样式
      features/             按功能拆分的样式文件
      ui/labels.ts          共享标签
  package.json
  tsconfig.json
apps/p2p-web/               手机远程查看与接管页面
apps/p2p-broker/            远程访问与 P2P 信令服务
apps/android/               正式 Android Gradle 工程
  app/                      应用入口、core、各 feature 与资源
  network-probe/            独立真机网络验收程序，不进入安装包
packages/
  host/src/                 任务、DSH、手机、渠道、模型与存储
  network-host/             无特权手机网络转发进程（Go / gVisor）
  p2p-host/                 P2P 连接和受管接管（Go）
  i18n/src/                 语言与插值逻辑
  i18n/locales/             中英文消息
  shared/src/               公共类型与会话逻辑
assets/brand/               品牌原图、生成记录与来源摘要
config/electron-builder.cjs 打包配置
scripts/
  build/                    构建、资源转换、工具装配与清理
  check/                    消息、入口与结构检查
  package/                  原生打包入口
  release/                  产物、安装包与冻结源码核验
  dev/                      预览与显式开发工具
  lib/                      路径及产物清单
  research/                 历史研究工具，不参与默认构建
tests/
  unit/                     Node 单元测试
  acceptance/ui/            Electron 界面验收及 helpers
  acceptance/harness/       模型协议与会话夹具
site/                       官网源码和构建入口
docs/                       使用、设计、架构和验收说明
dist/                       生成的可运行应用树
.cache/runtime/<平台-架构>/ 本机 SDK 输入缓存
artifacts/releases/<版本>/  程序与安装包
artifacts/qa/<版本>/        截图、日志、摘要和验收回执
.kaka/                      本机测试状态、既有预览数据和临时工具
```

## React 迁移

renderer 已从字符串渲染迁移到 React + Zustand：`app/App.tsx` 一次性挂载外壳，`app/overlays.tsx` 承载跨页面弹层，store 订阅宿主 snapshot，页面通过 `host/context.tsx` 调用 IPC。页面、外壳、窗口栏、任务动态、全部弹窗和 H5 分享页均为 React 组件；`app.ts` 只保留启动、状态同步、手机控制器和宿主动作，不再生成 HTML 或代理 `data-action`。构建使用 `jsx: automatic` 和 production React define。

React 页面的交互组件使用 [Radix Primitives](https://www.radix-ui.com/primitives)（`@radix-ui/react-select`、`@radix-ui/react-tooltip`）提供键盘、焦点和弹层行为，再由 `renderer/components/` 套用现有 CSS 变量和类名。Radix 不带视觉样式，不引入主题或 reset，因此界面风格保持不变；新增控件优先复用 `components/select.tsx`、`components/tooltip.tsx`，不要另起一套样式。React 页面通过 `host/context.tsx` 调用宿主 API；旧 DOM 动作层已移除。

## 构建边界

`npm run typecheck` 只检查类型，`noEmit` 阻止 TypeScript 向源码目录写入 JS。`npm run build` 使用锁定的 [esbuild](https://esbuild.github.io/api/#build) 将 renderer 打包为 `dist/apps/desktop/renderer/app.js`，复制必要的 CSS、HTML、主进程和运行模块，并从品牌原图生成 PNG/ICO。调试 source map 也在 `dist`，不进入安装包。

手写的 `.cjs` / `.mjs` 是 Node/Electron 源码；它们不属于原来与 `.ts` 同名的编译残留。构建后运行的副本统一位于 `dist`。`dist/build-manifest.json` 记录源文件和运行文件摘要，打包与验收都读取这份清单。

打包只收集 `dist`、生产依赖和许可证，不收集仓库中的源码目录、测试、开发脚本、原图、SDK 缓存、研究档案或本机用户数据。`npm run check:structure` 检查源码/产物边界、相对导入、命令入口、资源引用和文件摘要。

## 资源与数据

- 品牌原图只维护 `assets/brand/source/`；生成方式及摘要在 `assets/brand/generation.json`。生成图标与艺术字写入 `dist/apps/desktop/resources/`，前端、窗口与托盘复用。
- ADB、scrcpy 的缓存位于 `.cache/runtime/<平台-架构>/`；打包时装配到 `dist/runtime/`。Host、DSH、Mobile MCP 和本地脚本复用 Electron 内置 Node。`KAKA_ADB`、`KAKA_SCRCPY` 可指定本机 SDK 目录，机器路径不写进源码。
- 应用数据目录、模型凭据和用户技能不进入 Git。`npm run clean` 只清理 `dist`，不会清理用户记录或 SDK 缓存。
- `.kaka/` 和旧版本 `artifacts/` 是本地开发与验收记录，被忽略，不当作源码或安装内容。上游研究档案不随本仓库分发。

常用命令见 [脚本入口](../scripts/README.md)；技能格式见 [技能库](skills-library.md)，模型存储与协议见 [模型接入](model-providers.md)。
