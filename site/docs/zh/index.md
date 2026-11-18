---
title: OPENBAKA 使用文档
navTitle: 认识 OPENBAKA
description: 运行条件，以及文件、手机、聊天这三条入口分别从哪一页开始。
updated: 2026-11-13
---

# OPENBAKA 使用文档

OPENBAKA 跑在你的电脑上。你描述任务，它用你配置的模型处理；需要手机时，通过已授权的 Android 调试连接操作那台手机。

## 运行条件

- Windows 11 x64，或 Apple 芯片上的 macOS 15 及以上。不操作 iPhone。
- 模型地址、模型 ID 和密钥由你提供。安装包不附带模型额度。
- 安装包自带 Node、ADB 和 scrcpy。日常使用不用另装开发环境。
- 任务和定时任务执行时，电脑保持唤醒，OPENBAKA 保持运行。关闭窗口默认「后台运行」，渠道消息仍会进来；要停掉，用「退出应用」。见[数据、记忆与备份](/zh/docs/data/)。
- 手机任务需要一台已允许 USB 调试的 Android。只处理网页或本机文件时可以不连手机。

## 三条入口

- 只处理文件或公开网页：先[完成第一个任务](/zh/docs/quickstart/)。
- 操作手机：先[连接 Android 手机](/zh/docs/phones/)，再看[发任务、停止、接管](/zh/docs/tasks/)。
- 从聊天发任务：先读[接入渠道](/zh/docs/channels/)的共用规则。微信的扫码和记忆开关在[微信](/zh/docs/wechat/)。

模型怎么填见[配置 AI 模型](/zh/docs/models/)。
