# 设计：解决方案字段与未识别时提议/保存新场景

日期：2026-12-19
版本：v0.3.0

## 目标

1. 每个场景新增可选的“解决方案 / 操作步骤”文字字段（`solution`），支持 `{{参数}}` 占位符，识别结果中按参数原值替换展示。
2. 识别不到场景时，模型可提议新场景草稿；用户明确确认后，经 DSH 审批对话框批准，把新场景保存到配置并立即生效。

## 场景配置

场景结构：`{ id, name, purpose, whenToUse, params, template, solution }`。

- `solution`：多行文本，默认空。与 SQL 模板不同，占位符按参数原值纯文本替换（字符串不加引号）。
- 配置页：场景卡片新增“解决方案 / 操作步骤（可选）”文本框与说明、可用占位符提示。
- 保存前校验：`solution` 和 `template` 中的 `{{name}}` 必须引用本场景已定义参数；`template` 中占位符不得被单引号包裹（`solution` 允许）。
- 旧配置无 `solution`/`template` 字段时使用默认空字符串，向后兼容。

## 识别结果扩展

每个候选场景新增可选字段：

- `solution: string` — 引用参数齐全时渲染出的解决方案文字；
- `solutionMissing: string[]` — 方案引用但未提供的参数，此时不输出 `solution`；
- `solutionError: string` — 方案引用未定义参数等配置错误。

`formatResult` 依次展示已提取参数、缺失必填项、SQL（如有）、解决方案（如有）；缺失时说明未渲染并列出缺失参数。提示词要求模型原样展示，不得自行编写或补全。

## 新场景提议与保存

### 提示词

- 插件启用时始终注入规则段（包括 0 个场景）；0 个场景时目录显示“(no scenes configured yet)”。
- `recognize_intent` 返回未识别，或用户明确要求新增场景时，模型可调用 `propose_scene` 草拟场景，把草稿展示给用户并询问是否保存。
- 只有用户明确确认后才调用 `save_scene`；用户拒绝或保存被拒/取消时告知未保存且不自动重试。
- 保存成功后场景立即生效，可继续在插件页编辑。

### 工具

- `propose_scene`（无副作用）：入参为场景草稿 `{ id, name, purpose, whenToUse, params[{name,type,required,description}], template?, solution? }`。规则校验（ID 非空、格式合法、不与已有场景重复；名称/用途/适用条件非空；参数名非空、无空格、不重复、类型合法；模板/方案占位符必须是草稿参数，SQL 模板占位符不得加引号）通过后返回规范化草稿与给模型看的草稿预览文本；不通过抛出错误让模型修正。
- `save_scene`（有副作用，复用同一入参和校验）：重新按当前配置校验草稿，追加到 `scenes`；通过 settings 服务 `mutate` 写入 volatile 配置 `['scenes']`，即时生效。返回 `{ status:'saved', sceneId, sceneName, scenesCount }`。

### 用户确认

`save_scene` 在执行前由插件的 `tools/pre-execute` 监听器在其它门禁允许后返回 `{ kind: 'ask', reason, displayReason: { en, zh } }`，由 DSH 审批对话框请用户再次确认；拒绝或取消则不会写入配置。

## 安全边界

- 不执行任何 SQL 或操作，不连接数据库。
- 已有场景的 SQL/解决方案仍只来自用户配置模板 + 校验过的参数；模型可为新场景草拟模板和方案，但必须经用户确认与 DSH 审批后保存才生效。
- 新场景 ID 不能与已有场景重复；参数与占位符全部经过规则校验。
