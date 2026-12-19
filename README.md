# dsh-plugin-intent-recognition

[English](README.en.md) | 中文

DeepSeek Harness（DSH）的“场景导航员”插件：用 DSH 自带的模型，把用户的一句话对到你自己配置的**场景**和**参数**，再由本地规则校验结果。只做识别，不生成方案、不执行操作，也不单独接模型服务。

## 功能

- **场景清单由你配置**：在插件页用表格填写场景名称、做什么用、什么情况下应该选它，以及每个场景需要的参数（名称、类型、是否必填、说明）。
- **对话里直接识别**：用户在 DSH 对话中描述需求，模型按固定规则分析，并调用 `recognize_intent` 工具提交结构化结果。
- **模型识别，规则兜底**：插件校验场景 ID 是否存在、参数名是否编造、类型是否匹配、必填项是否遗漏；不合格的提交会返回错误让模型修正，不会展示给用户。
- **按场景 SQL 模板生成 SQL（仅展示）**：每个场景可配置一个可选的 SQL 模板，用 `{{参数名}}` 占位；模板引用的参数齐全时，插件在本地按类型填充模板（字符串自动加引号并转义单引号，数字/布尔原样）并返回 SQL 供查看。模型不能自己写 SQL，插件也不执行 SQL、不连数据库。
- **无业务绑定**：插件本体不带业务场景，换一套场景表即可复用到别的团队；示例预设只是 3 个通用虚构场景。
- **一键开关**：可在插件页关闭识别，关闭后不向系统提示词加入规则，也不提供识别工具。

## 安装

要求 DSH `0.2.2-rc.5` 及以上（`<0.3.0`）。

从 GitHub 安装（纯 JS，无需构建脚本，建议锁定版本标签）：

```sh
dsh plugin --profile <profile> add github:DUOXU1203/dsh-plugin-intent-recognition#v0.2.0
```

或在 DSH 桌面端的 **插件** 页选择 **添加插件** → 本地插件目录，选中本仓库目录。

安装后确认插件行处于启用状态，并打开一个**新会话**使用。

## 使用

### 1. 配置场景

打开 **插件** → 本插件 → **配置**（行配置页，或包详情页中的配置区）。

- 填写场景表：场景 ID、场景名称、做什么用、什么情况下应该选它；
- 为每个场景填写参数表：参数名称、类型（文本 / 数字 / 布尔）、是否必填、说明；
- 可选填写 **SQL 模板**：用 `{{参数名}}` 引用本场景参数，例如 `UPDATE credit_limit SET contract_no = {{contractNo}} WHERE credit_no = {{creditNo}}`。不要自己给占位符加单引号：字符串会自动加引号并转义，数字输出原样，布尔输出 `TRUE`/`FALSE`；
- 可点击 **导入示例预设** 载入 3 个通用示例场景（含示例 SQL 模板）后修改；
- 点击 **保存** 立即生效，无需重启；配置保存在使用者本地 profile 中，不会写进插件包。

### 2. 在对话里识别并生成 SQL

例如已配置示例场景后，在对话里说：

> 把合同 CON-001 绑定到授信 CRE-001

模型会调用识别工具，插件校验后返回：

- 最多 3 个候选场景（按可能性排序）；
- 每个候选的选择理由；
- 已从原话提取的参数；
- 还缺的必填参数；
- 候选场景配置了 SQL 模板且模板引用的参数都已提供时，返回按模板生成的完整 SQL（仅展示）；
- 模板引用的参数不齐时不生成 SQL，并列出缺失的模板参数，让模型追问用户补齐；
- 对不上任何场景时明确返回“未识别（unrecognized）”，不硬凑。

## 设计边界

- 只把一句话对上场景、提取参数、指出缺失项，并可选按你配置的模板生成 SQL 文本供查看。
- **不执行 SQL**：不连数据库、不跑语句；SQL 只是展示给人看的结果。
- **模型不写 SQL**：SQL 只来自你配置的模板和经过类型校验的参数值；模型只负责选场景和提取原话中的参数。
- 模板必须用占位符引用参数；字符串值中的单引号会被转义（`'` → `''`），不解析或修改模板本身的 SQL。
- 不调用 Runbook 等外部平台接口，也不共享其登录态或权限。
- 不单独接大模型：识别使用 DSH 当前会话的模型。
- 开启时识别规则会加入所有对话的系统提示词；不需要时在插件页关闭即可。
- 识别结果和生成的 SQL 只是建议，是否执行仍由后续系统或人工审核决定。

## 配置结构

保存在 profile 的 `cordis.patch.yml` 中本插件条目的 `config` 下：

```json
{
  "enabled": true,
  "scenes": [
    {
      "id": "bind_contract_credit",
      "name": "Bind contract to credit limit",
      "purpose": "Bind an existing contract to an existing credit limit record.",
      "whenToUse": "Use when the user asks to bind or link a contract to a credit limit record.",
      "template": "UPDATE credit_limit SET contract_no = {{contractNo}} WHERE credit_no = {{creditNo}}",
      "params": [
        { "name": "contractNo", "type": "string", "required": true, "description": "Contract number, e.g. CON-001" },
        { "name": "creditNo", "type": "string", "required": true, "description": "Credit limit number, e.g. CRE-001" }
      ]
    }
  ]
}
```

`presets/example-scenes.json` 是可分享的示例场景文件（仅示例数据，不含个人配置）。

## 开发

纯 ESM JavaScript，无构建步骤：

```
index.js          Host：Config、系统提示词段、recognize_intent 工具
client.js         Web UI：插件页场景/参数配置表单
lib/core.js       纯函数：场景归一化、提交校验、提示词与结果格式化
presets/          通用示例场景
locale/           插件标题与描述（en / zh）
docs/             设计展望与插件详情图
test/             Node 内置测试
```

```sh
npm run check   # 语法检查
npm test        # 规则与校验单元测试
npm pack --dry-run   # 查看发布包内容
```

## 许可

MIT
