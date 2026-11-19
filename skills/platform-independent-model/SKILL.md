---
name: platform-independent-model
description: >
   # Responsibility
   * is source of truth for PIM schema
   * gives js scripts for PIM creation from the documentation, model or code
   # When to use
   Use when platform independent model (PIM) creation or update is requested
---

# PIM (platform-independent model)

The PIM is a normalized JSON representation of the event model — the
intermediate layer between the event model documentation and the platform
code generators. `pim.json` is **generated, never hand-edited**; the schema
contract lives in [`reference/pim-schema.md`](reference/pim-schema.md).

**Independent implementation.** The PIM script owns its own markdown parser
and does not import any other skill's code. The source of truth is the
markdown model itself (`commands.md`, `events.md`, `readmodels.md`, optional
`external-events.md` / `translators.md`, plus `gwt-<readModelId>.md`)
— the diagram HTML is only a rendering of those files.

**Dependency direction:** event model markdown → PIM → platform codegens.
Never depend on a codegen from here. `uis.md` is deliberately not part of the
PIM — UIs are a frontend concern; frontend tooling reads `uis.md` directly.

## Parameters

* `<source>` — interpreted by the chosen plugin:
  * `event-modeling` (default) — a model directory containing the markdown
    files; inferred as `./` (a `commands.md` in the cwd) first, then `./docs/`.
  * `java-code` — a Java source tree; a project root or `src/main/java`
    itself, defaulting to `./src/main/java`.
* Output — `pim.json` in the **current working directory** (where opencode
  was started), not in the source directory.

## Workflow

1. Locate the model directory (see Parameters). If the user points at
   `eventmodel.html`, use the directory the diagram was generated from.
2. Run the script:

   ```bash
   node .opencode/skills/platform-independent-model/scripts/pim-facade.js [modelDir]
   ```

   Optional flags: `--json` (print the PIM to stdout, write nothing),
   `--check` (exit 1 if `./pim.json` is missing or stale — the CI gate) and
   `--plugins a,b` (compose these plugin ids for this run; default
   `event-modeling`).

   Architecture (loosely coupled): each plugin is self-contained —
   `scripts/plugins/<id>.js` declares `id`, its piece of the PIM
   `template` (the sections it provides, as empty arrays) and a
   `generate({ pim, fail }, { source, options })` that injects its
   elements into the composed PIM. The facade passes the raw `source`
   untouched and knows nothing about the plugin's input format — the
   event-modeling plugin alone decides that `source` is a model
   directory (a future java/python plugin could treat it as a code
   tree). `scripts/pim-facade.js` holds the public API (`pimCompose`,
   `pimFromEventModeling`), the CLI, `configs` (schema version, plugin
   ids injected by name — the facade never imports a plugin directly)
   and the output helpers. `scripts/pim-core.js` is one function,
   `createPim(sectionTemplates)`, which composes the plugin templates
   into the pim skeleton and pairs it with a strict-aware `fail`.
   Adding a generator: new file in `scripts/plugins/` + its id in
   `configs.plugins`; plugins compose by concatenating same-named
   sections.
3. Read the stdout summary (element counts) and sanity-check it
   against the model files. Warnings on stderr are advisory gaps — report
   them; structural errors abort with a clear message that names the file
   and element to fix. Fixing the model means editing the **markdown** and
   re-running, never editing `pim.json`.
4. Report the written `pim.json` path and the counts.

## When NOT to use

* Model changes (new commands/events/read models) belong to the event model
  workflow first; regenerate the PIM afterwards.
* Code generation for a specific platform (backend/frontend) is not this
  skill's job — it consumes the PIM.

## Plugins

* `plugins/event-modeling.js` — markdown model → PIM (the default; the only
  source of `gwt` scenarios, `??` search-only fields and `computed` flags as
  written in the docs).
* `plugins/java-code.js` — generated backend code → PIM, by inverting the
  backend codegen's naming conventions (records, handlers, projectors,
  translators, aggregate `apply` methods). Requires the backend codegen to
  have run. It recovers everything except `gwt` and `searchOnlyFields`.

### Comparing model PIM with code PIM

```bash
node .opencode/skills/platform-independent-model/scripts/pim-facade.js . --plugins java-code --json > /tmp/code-pim.json
node .opencode/skills/platform-independent-model/scripts/pim-facade.js --json > /tmp/model-pim.json
diff <(jq -S . /tmp/model-pim.json) <(jq -S . /tmp/code-pim.json)
```

Every PIM is canonically ordered (elements sorted by `id`; id-reference
lists sorted), so a plain diff is meaningful. Expected differences: `gwt` (docs-only), `searchOnlyFields` (never persisted
in code), and any model/code drift — which is the point of the comparison.

## Testing

```bash
node --test .opencode/skills/platform-independent-model/scripts/pim-facade.test.js
node --test .opencode/skills/platform-independent-model/scripts/plugins/java-code.test.js
```

Run after modifying the scripts, plugins or the schema documentation.
