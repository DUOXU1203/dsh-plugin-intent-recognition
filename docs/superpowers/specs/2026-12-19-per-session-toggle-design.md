# 设计：按会话关闭/开启插件

日期：2026-12-19
版本：v0.4.0

## 目标

允许在不影响其它会话的前提下，在单个会话中关闭本插件的系统提示词规则与全部工具，并可随时恢复。状态跨 DSH 重启保留。

## 交互：`/intent` 斜杠命令

通过 Host 命令注册表（`ctx.commands.register`，可选注入 `commands`）注册：

- 名称：`intent`，描述：Turn intent recognition on or off for this session
- 输入提示：`[on|off|status]`
- 命令直接作用于接收的 Agent，不产生模型消息
- `/intent off`：把当前会话 ID 加入 `disabledSessions`
- `/intent on`：从 `disabledSessions` 移除当前会话 ID
- `/intent status`（或不带参数）：显示全局开关与本会话状态
- 其它输入返回用法错误；重复设置幂等

会话 ID 取自 `agent.id`（回退 `agent.session.id`）。

## 存储

- Config 新增 volatile 字段 `disabledSessions: string[]`，默认 `[]`。
- 存于 profile 的 `cordis.patch.yml` 用户层，随配置持久化，重启后保留。
- 命令通过 settings 服务的 `mutate` 更新该字段；设置服务不可用时返回错误且不更改状态。
- 配置页保存 `enabled` / `scenes` 使用路径级 `mutate`，不会覆盖 `disabledSessions`。

## 生效范围

对已关闭的会话：

- 系统提示词规则段 `text(context)` 返回空字符串（该会话不注入识别规则与场景清单）；
- `recognize_intent`、`propose_scene`、`save_scene` 的 `when({ agent })` 返回 false，工具不可见；
- 命令本身仍可用，以便 `/intent on` 恢复；
- 其它会话不受影响；插件页的全局 `enabled` 开关仍独立控制全部会话。

## 边界

- 判定按 Agent 的会话 ID 进行；会话被删除/归档后其 ID 仍保留在 `disabledSessions` 中，无副作用。
- 不修改或删除用户场景配置。
