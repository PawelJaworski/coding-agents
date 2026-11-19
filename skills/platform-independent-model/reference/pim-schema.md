# PIM schema (platform-independent model)

`pim.json` is a normalized, platform-independent representation of the event
model. It is **generated, never hand-edited** (same rule as `eventmodel.html`):

```
node .opencode/skills/platform-independent-model/scripts/pim-facade.js [modelDir]
node .opencode/skills/platform-independent-model/scripts/pim-facade.js [modelDir] --json    # to stdout
node .opencode/skills/platform-independent-model/scripts/pim-facade.js [modelDir] --check  # CI gate
```

Source of truth is the markdown model (`commands.md`, `events.md`,
`readmodels.md`, optional `external-events.md` / `translators.md`,
plus `gwt-<readModelId>.md`). PIM has its own independent parser — no other
skill's code is imported. `uis.md` is intentionally **not** read: UIs (ids,
actors, types, urls, trigger/consists-of links) are a frontend/platform
concern and the frontend tooling consumes `uis.md` directly.

## Determinism

No timestamps, no absolute paths. The same model always yields byte-identical
`pim.json` (2-space JSON + trailing newline), which is what makes `--check` a
plain equality test. Warnings go to stderr, never into the file.

**Canonical ordering.** Every element section is sorted by `id`, and the
id lists that are semantically sets (`eventIds`, `commandIds`, `produces`,
`subscribes`, `searchOnlyFields`) are sorted too — whatever order the source
(file or code tree) had. `payload` and `keys` keep their source order (field
order is meaningful). This makes PIMs from different plugins (docs vs code)
byte-comparable.

## Top level

```jsonc
{
  "meta": { "schemaVersion": 1 },
  "aggregates":     [ /* derived, see below */ ],
  "commands":       [ /* one per commands.md section */ ],
  "events":         [ /* one per events.md section */ ],
  "readModels":     [ /* one per readmodels.md section */ ],
  "externalEvents": [ /* one per external-events.md section */ ],
  "translators":    [ /* one per translators.md section */ ]
}
```

Element `id`s are the `## heading` texts as written. `Name:` display lines
are **not** carried — ids are the only identity the PIM keeps (one
`System name:` on external events is kept: it names the sending system, not
a display title). All ids referenced anywhere
(`Produces:`/`Subscribes:`/`Observes:`/translator links) must resolve —
unknown ids are a hard error.

### aggregates (derived)

```jsonc
{ "id": "policy", "eventIds": ["policy-issued"], "commandIds": ["issue-policy"] }
```

Derived from each event's mandatory `<aggregateName>:Id` line (an event without
one is a hard error; `:Key`/`:RowKey` on an event is a hard error — events
always use `:Id`). `commandIds` collects commands either carrying their own
`<aggregate>:Id` header or producing that aggregate's first event.

## Uniform element schema

Every element keeps the same shape: `id`, then `payload` (the standard field
array), then its type-specific keys.

### commands

```jsonc
{
  "id": "issue-policy",
  "payload": [ /* fields */ ],
  "aggregate": "policy",                   // only when the command has its own <aggregate>:Id line
  "produces": ["policy-issued"]
}
```

A `Produces:` line is mandatory. `Observes:` is still validated (it must name
an existing event) but its value is **not carried** in the PIM for now — an
automation is its own concept (`event → automation → command`), and modeling
it as a command attribute would misattribute the subscription. Fields marked
`??` on a command/event/external event/translator are a hard error (search
criteria only exist on read models).

### events

```jsonc
{
  "id": "policy-issued",
  "payload": [ /* fields */ ],
  "aggregate": "policy"
}
```

Producing commands are derivable (`commands[].produces`) — the PIM does not
carry them on the event.

### readModels

```jsonc
{
  "id": "issued-policies",
  "payload": [ /* fields */ ],
  "searchOnlyFields": [ /* "??" fields */ ],
  "projection": "persisting-list",
  "aggregate": "policy",                   // omitted when null (non-classic named-key form)
  "keys": [ { "attribute": "policy", "mode": "RowKey" } ],
  "subscribes": ["policy-issued"],
  "gwt": { "title": "...", "scenarios": [ { "name", "given", "when", "then" } ] }
  // title is the read model id; a code-derived PIM carries scenarios by name only
}
```

Projection derivation (mirrors the backend generator's grammar):

| identifying lines in readmodels.md              | `projection`       |
|-------------------------------------------------|--------------------|
| single `x:Id` naming a subscribed aggregate      | `on-demand`        |
| single `x:Key` naming a subscribed aggregate     | `persisting-single`|
| single `x:RowKey` naming a subscribed aggregate  | `persisting-list`  |
| one or more `x:Key` lines, none naming a subscribed aggregate (named-key form) | `persisting-list`, `aggregate` omitted |
| a standalone `---` divider                       | `query` (plus `request` = fields above the divider; `payload` = response fields) |

A `---`-divided query read model has `aggregate` set only when its single
identifying line names a subscribed aggregate. A non-classic mix (e.g. `x:Id`
plus named `y:Key`, or `x:Id` not naming a subscribed aggregate) is a hard
error — only the single classic line may use `:Id`/`:RowKey`.

`gwt` is present only when `gwt-<readModelId>.md` exists beside the model
files. Both GWT formats are parsed: bold `**Given**/**When**/**Then**` and
colon `given:`/`when:`/`then:` sections (bullets or plain lines).

The `java-code` plugin derives `gwt` from the Spock specs instead:
`<ReadModel>Spec.groovy` (a `Specification` subclass, name mapped to the read
model id) yields the same `title` (the read model id) and one scenario per
`def "<name>"()` feature — name only, because given/when/then are Groovy code,
not prose.

Placement validation (strict = error, non-strict = stderr warning):
`??` fields and `:Key` field markers only on `persisting-list` read models.

### externalEvents

```jsonc
{ "id": "application-received",
  "systemName": "Underwriter Portal", "payload": [ /* fields */ ] }
```

`systemName` is the `System name:` line naming the sending system — semantic
model information, not a display title. It falls back to the first external
event's `System name:` or `"External"` (same as the diagram). A `:Id` line on
an external event is not carried — the external contract has no local
aggregate.

### translators

```jsonc
{ "id": "translate-application",
  "typeHint": "kafka",                     // null when no Type: line
  "subscribes": ["application-received"],  // external event ids
  "produces": ["issue-policy"],            // command ids
  "payload": [] }
```

Both `Subscribes:` and `Produces:` are mandatory and must resolve. An external
event subscribed by no translator is flagged in strict mode (warning otherwise).

There is no `slices` array and no `uis` array — the canonical patterns
(`command → event(s)`, `event(s) → view`, `event → automation → command`,
`external event → translator → command`) are fully derivable from the element
arrays above; each platform codegen composes the slices it needs itself, and
UI work starts from `uis.md`.

## Field objects

```jsonc
{
  "attribute": "issued-at",   // standardized field name: markdown text lowercased,
                              // whitespace and non-[a-z0-9] runs collapsed to '-'
  "computed": false,          // always present; true when [bracketed]
  "list": true,               // * field (List)
  "nested": [ /* fields */ ], // * * children (nested lists nest further)
  "convention": "uuid",       // [field]:uuid | [field]:now (only valid on computed)
  "searchable": true,         // field? — DB-queryable marker (read models)
  "searchOnly": true,         // field?? — never stored, post-fetch business logic (read models)
  "key": true                 // field:Key — part of a row-list composite key (read models)
}
```

Every field object always carries `attribute` and `computed` (so `{attribute,
computed}` is the minimal shape); the remaining keys appear only when true.

Marker mapping:

| markdown              | PIM                                     |
|-----------------------|-----------------------------------------|
| `* field (List)`      | `list: true` (children via `nested`)     |
| `* [field]`           | `computed: true`                         |
| `* [field]:uuid/now`  | `computed: true, convention: "uuid/now"` |
| `* field?`            | `searchable: true`                       |
| `* field??`           | `searchOnly: true` (moved to `searchOnlyFields`) |
| `* field:Key`         | `key: true`                              |
| `* field:RowKey`      | hard error (field level keeps the `:Key` spelling) |
| trailing ` # text`    | treated as a comment and dropped         |

A trailing `:word` without brackets parses as `convention` and is flagged
(strict error / warning): conventions are only valid on `[bracketed]` fields.
Unknown convention values are carried as-is — their meaning is a platform
decision.

Fenced code blocks (` ``` `) are skipped entirely (documentation, not model).

## Explicitly NOT in the PIM

Packages, class/field member names, Java (or any) types, imports, persistence
mapping, layout geometry, swimlanes, diagram column placement. Each platform
codegen derives those itself from the PIM (e.g. from `attribute` and `projection`).
Business-definition type resolution is a future addition, not part of v1.

## Validation tiers

- **Structural (always hard errors):** missing required model file
  (`commands.md`, `events.md`, `readmodels.md`); duplicate ids;
  command without `Produces:`; unknown ids in any link; event without `:Id`;
  event with `:Key`/`:RowKey`; `??` on non-read-model elements; read model
  without an identifying line; non-classic `:Id`/`:RowKey` mixes; nested
  field without parent; field-level `:RowKey`; translator without either side.
- **Advisory (strict = error, `{ strict: false }` = stderr warning):**
  `??`/`:Key` placement vs projection; `:convention` on a non-computed field;
  orphan external events.
