# 本地文件与 Node 脚本

App 默认使用应用数据目录下的 `workspace/`。Windows 默认位置为 `%APPDATA%\OPENBAKA\host\workspace`；设置 `KAKA_DATA_DIR` 时使用其下的 `workspace/`。文件在会话结束、应用重启及自动任务重复运行后保留，不放入应用安装目录或 Git 仓库。

已授权聊天可直接使用本地文件和脚本工具，不再需要第二个“允许本地文件和脚本”开关。渠道连接与对话授权仍在任务调用时校验。旧记忆命名空间保持不变，避免已有经验因本轮权限简化而消失或串入其他聊天。

可以直接描述任务，例如「把这个 CSV 保存到工作目录，写一个统计脚本，返回汇总表」或「每天上午九点运行这个脚本，返回生成的报表」。助手把任务附件复制到工作目录，保存脚本，运行并核对退出码，再把结果文件作为附件返回。脚本默认使用 `scripts/用途.mjs`；数据、辅助模块和结果可存放在其他子目录。

## DSH 复用和产品适配

- 沿用 DSH SDK 的 Session 和原生 `setWorkingDirectory`，把会话工作目录绑定到同一个持久化 workspace；恢复会话时重新核对工作目录。
- 文件替换直接复用同版本 `@deepseek-ai/dsh-atomic-write`，包括 Windows 的原子替换重试。
- 本地文件调用通过现有宿主 MCP gate，继续关联任务记录、取消信号、渠道授权及附件归属。DSH 原生通用文件工具允许读取工作目录外的文件；文件工具支持 workspace 相对路径、绝对本机路径和普通文件系统链接，并提供任务附件导入、结果回传的适配。
- DSH 的项目注册表用于 GUI 多目录分组；当前产品用默认 workspace，不要求先注册项目。保留以后按实际需求接入的可能。

## 工具与运行约定

`workspace_list` 分页列目录；`workspace_read` 返回 UTF-8 文件预览并标记是否截断，大文件可由 Node 继续读取和处理。`workspace_write` 默认覆盖，需保留已有文件时显式传 `overwrite=false`。`workspace_import_attachment` 导入本任务附件；`workspace_return_file` 把指定本机文件加入任务结果，不再使用 32 MiB 的宿主配额。渠道平台可能另有文件限额。

`node_run` 接受已保存的 `.mjs`、`.cjs` 或 `.js` 脚本，以及字符串数组 `args`、可选 `timeoutMs` 和 `outputs` 路径列表。`.mjs` 明确采用 ESM，`.cjs` 明确采用 CommonJS，`.js` 沿用 Node 的模块判定。运行目录固定为 workspace，可通过 `process.cwd()` 或 `process.env.KAKA_WORKSPACE` 获取。Node 内置模块可用，脚本可按任务调用本机程序和包管理器。

脚本本身是 Node 的原生入口，保留 `require.main === module`、`import.meta.main`、原文件路径及相对模块引用。生命周期与入口校验代码通过预加载接入，不把脚本作为另一个模块导入。

安装后的 App 复用 Electron 内置 Node（`process.execPath`、`ELECTRON_RUN_AS_NODE=1`），无需另装解析器。默认不按固定时长终止；可传 `timeoutMs`，0 表示无固定超时。stdout/stderr 的模型预览保持紧凑，完整日志保存在结果的 `stdoutPath`、`stderrPath`，不丢弃超过预览的字节。结果记录实际执行摘要、退出码、信号、超时、取消和时长；成功运行后收集指定 `outputs`。

DSH、MCP 和 Host 的环境隔离及可选功能依赖见 [运行环境依赖](runtime-dependencies.md)。

脚本支持所需本机文件、普通链接、子进程、Worker、原生模块和网络，不使用原来的 Node `--permission` 限制。保留正常系统、代理、SDK 和 PATH 配置，但不注入宿主内部凭据与 IPC 令牌。用户取消、宿主退出或模型运行失败会结束对应脚本及其子进程。

## 可重复的本地自动任务

先保存脚本，再调用 `schedule_create`，使用 `kind=task`、`target=local` 及 `script`。例如：

```json
{
  "title": "每日汇总",
  "kind": "task",
  "target": "local",
  "prompt": "统计工作目录的输入数据并返回汇总文件。",
  "script": {
    "path": "scripts/daily-summary.mjs",
    "args": ["inputs/data.csv"],
    "outputs": ["reports/summary.csv"],
    "timeoutMs": 30000
  },
  "repeat": "daily",
  "time": "09:00",
  "timeZone": "Asia/Hong_Kong"
}
```

宿主保存脚本相对路径、参数、输出路径和入口文件 SHA-256，到点后直接执行，无需调用模型或连接手机。电脑须保持唤醒、App 须运行。延迟、一次性时间、每日、工作日及每周规则均可用；本地脚本不使用手机事件或签到类型。

排程记录入口摘要，显式更新 `script` 会采纳新的排程参数和摘要；改时间、暂停或恢复保留原记录。实际执行的入口摘要会单独记录，文件编辑不再触发额外批准或固定版本拒绝。输入数据和辅助模块按执行时文件读取。

Node 预加载会报告实际加载的入口源码摘要，并将同一份源码交给解释器。纯本地脚本排程不把手机截图交给模型，也不要求配置图片模型。

自动任务沿用现有串行队列、持久化游标、运行历史和渠道返回路由。取消任务会终止 Node 并等到进程退出；已完成的文件改动保留。保存排程不立即执行脚本；在自动任务中点「立即运行」可单独试跑。

模型运行异常或 DSH 意外退出时，宿主会终止仍在执行的关联脚本，并在进程退出后记录任务失败。
