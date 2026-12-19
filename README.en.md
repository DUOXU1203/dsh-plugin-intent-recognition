# dsh-plugin-intent-recognition

English | [中文](README.md)

A "scene navigator" plugin for DeepSeek Harness (DSH): use the built-in DSH model to map a user's request to a **scene** and its **parameters** that you configure, then validate the result with local rules. Recognition only: it does not generate plans, execute operations, or call a separate model service.

## Features

- **You own the scene catalog**: fill in scene name, purpose, when to choose it, and its parameters (name, type, required, description) in a table on the plugin page.
- **Recognize in chat**: the user describes a request in DSH chat; the model analyzes it under fixed rules and submits a structured result through the `recognize_intent` tool.
- **Model understands, rules verify**: the plugin checks that scene ids exist, no parameter is invented, types match, and missing required fields are reported. Invalid submissions return an error so the model can correct them and are never shown to the user.
- **No business coupling**: the package ships no business scenes; replace the scenario table to reuse it for another team. The bundled preset is three generic fictional scenes.
- **One switch**: disable recognition on the plugin page; then no rules are added to the prompt and the tool is not offered.

## Install

Requires DSH `0.2.2-rc.5` or newer (`<0.3.0`).

From npm:

```sh
dsh plugin --profile <profile> add dsh-plugin-intent-recognition
```

Or in the DSH desktop app: **Plugins** → **Add plugin** → local plugin directory, and select this repository directory.

From GitHub source (plain JS, no build script):

```sh
dsh plugin --profile <profile> add github:DUOXU1203/dsh-plugin-intent-recognition
```

After installing, make sure the plugin row is enabled and open a **new session**.

## Usage

### 1. Configure scenes

Open **Plugins** → this plugin → **Configure** (the row configuration page, or the configuration area on the bundle detail page).

- Fill in the scene table: scene ID, scene name, what it does, when to choose it;
- Fill in parameters per scene: name, type (text / number / boolean), required, description;
- **Import example preset** loads three generic demo scenes you can edit;
- **Save** takes effect immediately without restarting. Configuration stays in the local profile and is never written into the plugin package.

### 2. Recognize in chat

With the example scenes configured, say in chat:

> Bind contract CON-001 to credit limit CRE-001

The model calls the recognition tool, and after local validation the plugin returns:

- up to 3 candidate scenes, ordered by likelihood;
- a short reason for each candidate;
- parameters extracted from the message;
- missing required parameters;
- an explicit "unrecognized" result when nothing matches, never a forced match.

## Boundaries

- Only maps a request to scenes, extracts parameters, and reports missing fields; it does not generate SQL or steps, and performs no operation.
- Does not call external platforms such as a Runbook service and shares no login state or permissions with them.
- Uses the current DSH session model; needs no API key or separate model configuration.
- While enabled, the recognition rules are added to every conversation's system prompt; turn it off on the plugin page when not needed.
- The result is only an aid; deciding or executing anything remains with downstream systems or human review.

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
