# SKILL / 常用流程

技能是可复用的 Markdown 操作说明，可附带文本参考资料。可用于之后整理跨 App 比价、查机票等流程。本版先接入管理、存储和任务读取链路，未内置这些业务流程。

## 使用

1. 进入侧栏“SKILL”，点击“新建流程”，填写名称、适用场景和操作步骤并保存。也可点击“导入流程”选择现有的 `SKILL.md`。
2. 从列表查看、搜索、启用、停用、编辑、导出或删除技能。“打开技能文件夹”可进入本机保存位置；外部编辑后点击“刷新”。编辑器检测版本冲突，避免覆盖另一处已保存的改动。
3. 点击“使用”仅准备草稿。输入框旁的书本按钮提供“自动匹配”“不使用技能”和已启用的技能，填写目标后发送。
4. 自动匹配把本次可用技能的名称和用途交给模型，模型按需读取正文及资源。指定技能提供操作参考，模型按需读取其 `SKILL.md`；它不限制其他工具调用。任务中会显示已读取的技能。

任务提交时固定技能目录和内容版本。之后编辑、停用或删除技能只影响新任务；已提交任务继续读取原版本。执行中不可更换技能。微信新任务采用自动匹配。技能沿用现有 DSH、手机匹配、停止与人工接管流程。

## 安装、卸载与权限

内置流程默认启用。用户可以提供简称、用途或同一会话中的“继续”“再试试”，目标由模型从上下文和当前设备状态解析；用户无需提供完整商店标题、包名或开发者。

- 来源优先使用已安装的厂商商店，再 Google Play、F-Droid 等其他已安装商店，之后是官网、开发者发布页和其他可用下载来源。直接详情链接失败时可留在该商店搜索；一处失败后继续换方法。
- 本机 APK 可在工作台选择，也可在任务中指定本机路径。宿主检查实际 APK、设备用户和安装状态，不额外弹出 App 批准。Android SDK Build-Tools 与 Java 仍用于读取 APK 信息。
- 安装、卸载、重装、权限设置可在同一任务内完成，助手工具与普通手机工具可组合使用。按所选设备当前 Android 用户核验真实包状态和版本。
- 名称、图标、用途、开发者和包名都是模型判断线索，不要求凑齐固定身份字段。只有确实无法区分的目标才请用户选择可理解的候选。
- 普通系统安装和权限步骤按任务处理，需要本人才能提供的信息或系统验证时请求帮助。在会话的“应用与权限”中查看结果。

## 目录格式

```text
my-skill/
  SKILL.md
  references/
    rules.md
  scripts/
    helper.js
  assets/
    output-template.txt
```

`SKILL.md` 使用 YAML 头部和 Markdown 正文：

```markdown
---
name: my-workflow
title: 我的常用流程
description: 说明何时使用，以及流程解决什么问题。
---

# 操作步骤

1. 确认本次目标和缺少的信息。
2. 按用户要求完成操作，必要时读取 references/rules.md。
3. 给出结果与依据。
```

`name` 是 1–64 字符的小写英文、数字或短横线标识；可选 `title` 是显示名称，省略时使用 `name`。`description` 与正文需为非空文本，未设固定字数配额。应用内新建时自动生成标识，编辑保留未知头部字段和已有资源。

导入包含 `SKILL.md` 及 `references/`、`scripts/`、`assets/` 中的 UTF-8 文本。文件大小、文件数、目录层数、技能总数不再设固定配额；实际读写受本机资源影响。托管技能包继续校验普通文本、资源归属与路径，导出在所选目录下新建目录。

## 存储与执行

技能位于应用数据目录下的 `skills/`，不随项目提交。`index.json` 保存启用状态，`.versions/` 按内容摘要保留任务所需版本；删除列表中的技能会保留这些历史版本。用户可通过库中的文件夹按钮定位目录。

模型通过 `skill_list` 查看本次绑定的目录，通过 `skill_read` 读取指定技能及文本资源；不能读取本任务目录以外的技能或任意本机路径。界面状态只包含目录和读取记录，不包含整份内部版本快照。

技能中的 `scripts/` 按任务保存的版本读取。需要执行时可保存到 workspace，再通过 App 内置 Node 运行。脚本可调用本机已有的 Python、PowerShell、Shell、包管理器等程序，也可按任务需要联网或安装依赖。导入技能本身只导入内容，不执行代码。已保存脚本可绑定本地自动任务，见 [本地文件与脚本](local-workspace.md)。

## English

Open **SKILL** to create, edit, search, enable, disable, import, export or delete reusable instructions. **Use** prepares a draft without executing it. The book button beside the composer offers automatic matching, one enabled skill, or no skills.

The built-in **Install app and review permissions** workflow supports a local APK or Google Play on one connected Android phone’s primary profile. Local APK verification uses Android SDK Build-Tools and Java. Confirm the APK on the desktop, make permission choices in Android, and choose **Resume task** to check the resulting state.

Packages contain `SKILL.md` and optional UTF-8 text resources in `references/`, `scripts/` and `assets/`. There are no fixed file-size, package-size, file-count, folder-depth or library-count quotas. Managed resource paths and text formats are validated; actual capacity depends on the host.

Submission freezes available revisions. Library changes affect future tasks; already submitted tasks retain their original instructions. The model reads applicable files through the task-scoped `skill_list` and `skill_read` tools. Selected skills must be read before phone actions. Stop, takeover and phone bindings keep their existing behavior.

Attached scripts are read from the task revision and can be saved to the persistent workspace for execution with the bundled Node runtime. Scripts can call installed Python, PowerShell, shell and package-manager programs as needed for the task. Importing a skill does not execute it. Saved scripts support local schedules.
