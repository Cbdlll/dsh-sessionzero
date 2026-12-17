<div align="center">

<img src="docs/images/hero-zh-CN.png" alt="SessionZero — Every Session. Zero Clutter." width="100%" />

<br />

<h1 align="center">SessionZero</h1>

**Every Session. Zero Clutter.**

[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.3-4f46e5?style=flat-square)](https://github.com/deepseek-ai/deepseek-harness)
[![npm](https://img.shields.io/npm/v/dsh-sessionzero?style=flat-square&label=npm&color=cb3837&logo=npm)](https://www.npmjs.com/package/dsh-sessionzero)
[![License](https://img.shields.io/badge/License-MIT-16a34a?style=flat-square)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/Cbdlll/dsh-sessionzero?style=flat-square&color=f59e0b)](https://github.com/Cbdlll/dsh-sessionzero/stargazers)

**DSH PLUGIN**

掌控你的对话。  
轻松删除已归档和未归档的会话。

[English](README.md) · **简体中文**

</div>

---

## 为什么是 SessionZero

DSH 原生只有**归档**，没有删除。归档只是隐藏，日志仍然留在磁盘；手动删除文件又容易留下打不开的残影。

SessionZero 为侧栏补上一个真正、安全、彻底的 **删除会话…** 操作：移除本地会话记录与相关账本，正确收尾正在运行的 Agent 和 subagent，并刷新界面，让删掉的对话不会变成“未分组”里无法再删除的幽灵行。

## 功能亮点

| | 能力 | 说明 |
|---|---|---|
| 🗑️ | **真正删除** | 永久移除本地会话记录、projection cache 与工作区账本。 |
| 🗂️ | **什么都能删** | 打开中、运行中、已归档或文件缺失的会话都可以删除，并在不可逆操作前给出明确提示。 |
| 🌲 | **级联 subagent** | 随父会话清理所有 `origin: "subagent"` 后代；普通 fork 保留。 |
| 🧹 | **不留幽灵行** | 刷新客户端列表并清理陈旧标记，让删掉的会话不再回到“未分组”。 |

## 安装

```bash
dsh plugin --profile desktop add dsh-sessionzero
```

插件已发布到 npm：[`dsh-sessionzero`](https://www.npmjs.com/package/dsh-sessionzero)（`1.0.0`）。把 `desktop` 换成你的 profile 名称，然后按 DSH 正常方式重启一次。

<details>
<summary>从 GitHub 源码或本地目录安装</summary>

```bash
dsh plugin --profile desktop add github:Cbdlll/dsh-sessionzero
```

```bash
dsh plugin --profile desktop add /absolute/path/to/SessionZero
```

</details>

## 使用

1. 在侧栏找到目标会话，打开该行的 `…` 菜单。
2. 点击 **删除会话…**。
3. 查看确认弹窗——会显示会话标题，并在会话正在打开/运行或已归档时给出警告。
4. 点击 **永久删除**。此操作不可恢复。

> [!WARNING]
> 删除当前正在查看的会话会关闭当前对话；正在运行的任务会被中断。如果会话无法被停止或无法完成最终持久化，SessionZero 会中止删除并报告失败，不会留下半删除状态。

## 兼容性

| | |
|---|---|
| DeepSeek Harness | **`0.3.0-rc.3`** |
| 客户端 | Web / Desktop |
| 会话存储 | 默认 JSONL 目录布局 |
| 平台 | macOS 已开发并实测；其他平台未验证 |

## 工作原理

- **Host 半（`index.js`）**
  - 注册同源 `POST /api/sessionzero`。
  - 删除前先停止父 Agent，关闭子 Agent 准入并枚举 `origin: "subagent"` 后代。
  - 取消并等待 Agent 进入 idle，flush 并卸载 live Session，再删除经 `realpath` 校验的会话目录。
  - 清理 workspace 账本、archive/pin 集合，并广播 `api-session/removed`。
  - 请求串行执行，拒绝跨站浏览器 POST，并校验 Origin / Content-Type。
- **Client 半（`client.js`）**
  - 通过正式 Slot `sidebar.workspaces.session.menu.item` 注入菜单项。
  - 通过 `shell.overlay` 渲染确认弹窗。
  - 删除成功后调用 `ctx.sessions.refresh()`，避免冷会话留下“未分组”旧行。
  - 删除进行中禁止重复提交、Esc 关闭、遮罩关闭和重复操作。

## 安全与边界

- **删除不可恢复。** 重要对话请先导出或备份。
- 仅支持默认 JSONL 会话目录布局；其他持久化后端会被拒绝。
- projection cache 清理假设默认 `$DSH_HOME/storages` 路径，不会直接修改运行中的缓存服务内存行。
- 不删除普通 fork 子会话；只级联 `origin: "subagent"` 后代。
- 不清理定时任务、外部附件、云同步副本或系统备份。
- DSH `0.3.0-rc.3` 的 `dsh-subagent` 管理器在关闭本地子 Agent 时，自身的 `agent/disposed` 监听器会抛出一个已知无害的 `reading 'catch'` TypeError。SessionZero 保留正常销毁流程，仅在插件启用期间精确过滤这一条已知日志；其他 warning 原样输出。
- 独立社区插件，与 DeepSeek 官方无隶属或背书关系。

## 开发与测试

需要 Node.js 24+：

```bash
node --test test/delete.test.mjs
```

测试覆盖 subagent 级联删除与 fork 保留、跨站请求拒绝、缺少 location 的失败处理，以及符号链接路径逃逸拒绝。

```text
SessionZero/
├── index.js            Host 插件与删除逻辑
├── client.js           Web 客户端菜单与确认弹窗
├── cordis.patch.yml    DSH bundle patch
├── locale/             插件管理页标题与描述（en / zh）
├── docs/images/        README 主视觉
├── test/               删除流程测试
├── README.md           English
├── README.zh-CN.md     简体中文
└── LICENSE
```

## 许可证

MIT © 2026 [Cbdlll](https://github.com/Cbdlll)
