# 决策模型

设置 → 模型页面在主模型下方提供“决策模型”开关。默认关闭，接口地址、模型 ID、API Key 均留空。示例只作为占位提示。开启后填写配置并保存，影响之后提交的任务；已经排队或执行中的任务使用提交时冻结的配置。

决策模型辅助选择当前手机界面中的点击目标。明确的文字或控件标识由代码定位；需要语义选择时，主模型可以调用 `mobile_tap_target`，由宿主读取当前控件、请求一次结构化选择、重新检查页面后执行一次点击。动作和新界面在同一工具结果中返回，主模型直接继续规划或总结。关闭时不发出决策请求，语义判断继续由主模型完成。

优势是可能减少主模型调用和等待。代价是多一次请求、可能的云端费用，以及模型选择错误、网络慢或频繁回退时的额外延迟，不保证整体更快或选择正确。默认请求超时 2500 毫秒，最低选择概率 0.9；高级选项可调整。选择概率与概率分布的 confidence 都不能当作实际正确率。

支持以下服务，均填写**完整 POST 接口地址**，模型 ID 可自行填写，不限定为某个模型：

| 调用服务                 | 接口示例                                                                              | 模型 ID 示例  |
| ------------------------ | ------------------------------------------------------------------------------------- | ------------- |
| Ollama                   | `http://127.0.0.1:11434/v1/systemone`                                                 | `clef:cloud`  |
| Cloudflare Workers AI    | `https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/run/@cf/cloudflare/clef` | `clef`        |
| TypeSafe                 | `https://api.typesafe.ai/v1/systemone`                                                | `jev-latest`  |
| 其他 System One 兼容服务 | 服务提供的 `/v1/systemone` 完整地址                                                   | 服务支持的 ID |

Clef 由 Cloudflare 发布；Ollama 是另一种调用入口。Cloudflare 直连需要替换账户 ID 并填写有权限的 Bearer Token，响应使用 Workers AI 的 `success/result` 包装；其他服务读取 System One 的 `answers`。本地 Ollama 通常不需要 Key。此设置不负责下载或安装模型。

“检查连接”发送虚构的评论/分享按钮示例，验证真实的结构化选择，不只是 HTTP 成功，也不会启用或保存配置。配置不会因为模型名包含 Clef/Jev 就推断出额外权限。

API Key 使用现有系统凭据保护加密保存，不返回到界面、任务导出或诊断。修改接口地址后旧 Key 不会转发到新地址，需要重新填写；支持清除已保存 Key。启用后会发送当前界面文字与候选控件，不发送截图；密码控件和可编辑字段的值不进入决策上下文。云模型，包括本地 Ollama 的 `:cloud`，仍会转发到云端。

宿主仅接受当前候选 ID 和有效概率分布。服务失败、超时、低概率、无合适候选、候选超过 25 个、页面变化或手机未就绪时不点击，交回主模型；服务不自动重试。任务停止、手机绑定、接管、每批动作数量、技能和物理息屏检查继续适用。身份、密码、发送、购买、删除等步骤仍遵守原有授权和人工接管规则。决策模型没有任意工具或脚本执行权限。

协议依据：[Ollama Decision](https://docs.ollama.com/capabilities/decision)、[Cloudflare Clef](https://developers.cloudflare.com/workers-ai/models/clef/)、[TypeSafe System One](https://docs.typesafe.ai/api/system-one)。本机协议夹具与真实服务、真机验收分别记录，夹具通过不代表真实 Cloudflare 或 Jev 已调用成功。
