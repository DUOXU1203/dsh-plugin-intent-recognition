# dsh-plugin-intent-recognition

English | [中文](README.md)

A "scene navigator" plugin for DeepSeek Harness (DSH): use the built-in DSH model to map a user's request to a **scene** and its **parameters** that you configure, then validate the result with local rules. Recognition only: it does not generate plans, execute operations, or call a separate model service.

## Features

- **You own the scene catalog**: fill in scene name, purpose, when to choose it, and its parameters (name, type, required, description) in a table on the plugin page.
- **Recognize in chat**: the user describes a request in DSH chat; the model analyzes it under fixed rules and submits a structured result through the `recognize_intent` tool.
- **Model understands, rules verify**: the plugin checks that scene ids exist, no parameter is invented, types match, and missing required fields are reported. Invalid submissions return an error so the model can correct them and are never shown to the user.
- **Optional SQL template per scene (display only)**: each scene may carry an SQL template with `{{param}}` placeholders; when every referenced value is present, the plugin fills the template locally (strings are quoted and escaped; numbers and booleans are emitted as-is) and returns the SQL for review. The model never writes SQL, and the plugin never executes SQL or connects to a database.
- **Optional solution / steps text (display only)**: each scene may carry solution text with `{{param}}` placeholders; values are substituted as plain text in the result.
- **Create a scene when nothing matches**: the model can submit a new-scene draft with `propose_scene` (id, name, purpose, when to use, parameters, SQL template, solution text) and show it to you. After you explicitly confirm, `save_scene` saves it; DSH also shows an approval dialog. Once approved, the scene is active immediately and editable on the plugin page.
- **Adjust an existing scene in chat**: to rename a scene or change its when-to-use, parameters, SQL template, or solution text, the model reads the current definition with `get_scene`, shows a proposed update with `propose_scene_update`, and saves it with `save_scene_update` only after your explicit confirmation and DSH approval. The scene id is immutable.
- **No business coupling**: the package ships no business scenes; replace the scenario table to reuse it for another team. The bundled preset is three generic fictional scenes.
- **One switch**: disable recognition on the plugin page; then no rules are added to the prompt and no recognition or scene-creation tools are offered.
- **Per-session switch**: type `/intent off` in any session to disable the rules and tools for that session only, `/intent on` to re-enable, `/intent status` to check. The state is stored per profile and survives restarts; other sessions are unaffected.

## Install

Requires DSH `0.2.2-rc.5` or newer (`<0.3.0`).

From GitHub (plain JS, no build script; pin a release tag):

```sh
dsh plugin --profile <profile> add github:DUOXU1203/dsh-plugin-intent-recognition#v0.5.0
```

Or in the DSH desktop app: **Plugins** → **Add plugin** → local plugin directory, and select this repository directory.

After installing, make sure the plugin row is enabled and open a **new session**.

## Usage

### 1. Configure scenes

Open **Plugins** → this plugin → **Configure** (the row configuration page, or the configuration area on the bundle detail page).

- Fill in the scene table: scene ID, scene name, what it does, when to choose it;
- Fill in parameters per scene: name, type (text / number / boolean), required, description;
- Optionally fill in an **SQL template** referencing the scene's parameters as `{{name}}`, e.g. `UPDATE credit_limit SET contract_no = {{contractNo}} WHERE credit_no = {{creditNo}}`. Do not add quotes around placeholders yourself: strings are quoted and escaped automatically, numbers are emitted as-is, booleans as `TRUE`/`FALSE`;
- Optionally fill in **solution / steps** text referencing parameters as `{{name}}`; values are substituted as plain text in results;
- **Import example preset** loads three generic demo scenes (with sample SQL templates and solution text) you can edit;
- **Save** takes effect immediately without restarting. Configuration stays in the local profile and is never written into the plugin package.

### 2. Recognize in chat and generate SQL

With the example scenes configured, say in chat:

> Bind contract CON-001 to credit limit CRE-001

The model calls the recognition tool, and after local validation the plugin returns:

- up to 3 candidate scenes, ordered by likelihood;
- a short reason for each candidate;
- parameters extracted from the message;
- missing required parameters;
- when the candidate scene has an SQL template and every referenced parameter is provided, the complete SQL filled from the template (display only);
- when a template-referenced parameter is missing, no SQL is generated; the missing template parameters are listed so the model asks the user for them;
- when the scene has solution text and every referenced value is present, the substituted solution text;
- an explicit "unrecognized" result when nothing matches, never a forced match.

### 3. Create a scene when nothing matches

When nothing is recognized, the model can call `propose_scene` to produce a draft (scene id, name, purpose, when to use, parameters, SQL template, solution text) and show it to you. After you explicitly confirm, the model calls `save_scene`; DSH shows an approval dialog. When approved, the scene is written to configuration and active immediately; you can edit it on the plugin page afterwards. Declining or cancelling saves nothing.

### 4. Adjust an existing scene in chat

For example:

> Make `contract_num` required in the "Bind contract to credit limit" scene, and add a time condition to its SQL template

The model reads the current definition with `get_scene` and returns a proposed update with `propose_scene_update` (changed fields plus the complete updated scene). After you explicitly confirm, it calls `save_scene_update`; DSH shows an approval dialog. Once approved, the update is active immediately and editable on the plugin page. Only the fields you asked for change; `changes.params`, when provided, replaces the whole parameter list; the scene id cannot be changed. Declining or cancelling changes nothing.

### 5. Turn off / on per session

Type these slash commands in a session's composer (they are not sent to the model):

- `/intent off`: disable the plugin for this session only — no rules are injected and `recognize_intent` / `propose_scene` / `save_scene` are not offered in it
- `/intent on`: re-enable it for this session
- `/intent status`: show the global switch and this session's state

The disabled state is stored by session id in this plugin's `disabledSessions` config field and survives DSH restarts; other sessions are unaffected. The "Enable intent recognition" switch on the plugin page remains the global switch.

## Boundaries

- Maps a request to scenes, extracts parameters, reports missing fields, and optionally renders SQL text and solution text from your configured templates for review. Creating new scenes and updating existing scenes are only saved through draft → explicit user confirmation → DSH approval dialog.
- **Never executes SQL**: no database connection, no statements run; generated SQL is text shown to a person.
- **The model never writes SQL for existing scenes**: for existing scenes, SQL and solution text come only from your configured templates and type-validated parameter values. For a new scene, the model drafts the SQL template/solution, which takes effect only after you confirm and approve saving in the DSH dialog.
- Templates reference parameters only through placeholders; single quotes in string values are escaped (`'` → `''`). Template SQL itself is not parsed or rewritten.
- Does not call external platforms such as a Runbook service and shares no login state or permissions with them.
- Uses the current DSH session model; needs no API key or separate model configuration.
- While enabled, the recognition rules are added to every conversation's system prompt; turn it off on the plugin page when not needed.
- Recognition results and generated SQL are advisory only; deciding or executing anything remains with downstream systems or human review.

## Configuration shape

Stored under this plugin entry's `config` in the profile's `cordis.patch.yml`:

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
      "solution": "1. Check that contract {{contractNo}} exists and is not closed.\n2. Bind it to credit limit {{creditNo}}.",
      "params": [
        { "name": "contractNo", "type": "string", "required": true, "description": "Contract number, e.g. CON-001" },
        { "name": "creditNo", "type": "string", "required": true, "description": "Credit limit number, e.g. CRE-001" }
      ]
    }
  ]
}
```

`presets/example-scenes.json` is a shareable example scene file (sample data only, no personal configuration).

## Development

Plain ESM JavaScript, no build step:

```
index.js          Host: Config, system-prompt section, recognize_intent tool
client.js         Web UI: scene/parameter configuration form on the Plugins page
lib/core.js       Pure functions: scene normalization, submission validation, prompt and result formatting
presets/          Generic example scenes
locale/           Plugin title and description (en / zh)
docs/             Design outlook and plugin detail image
test/             Node built-in tests
```

```sh
npm run check        # syntax check
npm test             # rule and validation unit tests
npm pack --dry-run   # inspect the published package contents
```

## License

MIT
