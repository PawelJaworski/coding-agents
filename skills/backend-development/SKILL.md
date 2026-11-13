---
name: backend-development
description: >
  # Responsibility
  Facade for all backend code work in a sliced, event-sourced project. Scaffolding is
  NOT written by an agent — it is generated deterministically from the event model by
  `scripts/codegen` (this skill owns the generator). The only code an agent writes is
  business logic, and only when a GWT scenario demands it (delegated to backend-implement).
  # When to use
  Use when backend code must be created or changed: a command/event/read model was added
  or updated in the event model, a GWT scenario must be implemented, or a business rule in
  `<docs>/business-rules-raw.md` was added or changed (rules are an implicit source of GWT
  scenarios and must end up covered by a unit test).
  # **Important** This skill is parametrized
  * parameters: <docs>, <eventModel> are passed from outside. You have to know them
    before starting this skill execution. Don't ever execute this skill without exactly
    knowing those params.
---

# Incremental model generation

When model documentation has an accepted generation baseline, start with:

```
node .opencode/skills/backend-development/scripts/codegen --delta --json
```

Process only the model items listed in that delta. Do not regenerate unchanged
commands, events, read models, or other scaffolding. Use the normal `--next` workflow
only for an initial generation without a baseline or when the delta prompt explicitly
directs you to continue with it.

# Drive the loop

```
node .opencode/skills/backend-development/scripts/codegen --next --json
```

One small prompt per call. Execute it, call again, until `state: "DONE"`.
The prompt is complete on its own — hand it to a subagent with a fresh context.
**Do not read ahead in this file to "understand the flow". The prompt is the flow.**

A `gwt-scenario` or `business-rule` prompt is one unit of work for `backend-implement`.
Dispatch it to that skill as its own subagent invocation (e.g. via the Task tool) —
do not implement it inline in the orchestrating session. `backend-implement` owns the
conventions (verbatim spec naming, ability-DSL-only tests, collaborator-state resets) that
are easy to get subtly wrong from a fresh reading of just this facade.

If `--next` ever disagrees with what you already verified — e.g. it re-reports a
scenario/rule whose test you just wrote and watched go green — read
`scripts/codegen/README.md` and the relevant script in full before reaching for ad-hoc
debugging. Most surprises here are documented design decisions (patch files are a diff,
not live state) rather than bugs, and re-deriving that from scratch by trial and error
wastes far more context than reading the ~200-line module once.

Each step is a package under `scripts/codegen/steps/<name>/` — its emitters, its
prompt and its scanner behind one `index.js`. Steps are data, not code:
adding a new construct = adding a new directory there and listing its manifest in
`scripts/codegen/steps/index.js`.

`codegen --test` prints the step machine.

# What is NOT in the prompts

Only these, because a script cannot derive them.

## Brackets
A `[bracketed]` model field has no upstream source. The generator delegates it to a
private command-handler method that throws until a GWT scenario forces it into
existence. Brackets mark what must be DECIDED; they say nothing about what must be
ENFORCED. Business-rule guards go directly in the hand-owned handler body. A rule never
needs a bracket, a model edit, or a new class.

## Aggregates
An aggregate is a plain domain object, never a Spring component or injected collaborator.
The generator scaffolds one `<Name>Aggregate` for each `<name>:Id` declared by an event.
It implements `StateProjector` and is hydrated locally when a handler needs state:
`new NameAggregate(...).hydrate(null, eventStream.findAllById(aggregateId))`.
Aggregate ids are `Long`, allocated by the `AggregateIdSequence` collaborator
(`aggregate_id_seq` database sequence; `AggregateIdSequence.inMemory()` in tests).
Aggregate ids are `Long`, allocated by the `AggregateIdSequence` collaborator
(`aggregate_id_seq` database sequence; `AggregateIdSequence.inMemory()` in tests).

Only state and rules derived exclusively from events carrying that aggregate id belong
inside it. Cross-aggregate decisions (for example, a policy number based on all policies)
stay in a private handler method or a dedicated domain service/repository. A handler that
does not need aggregate state must not hydrate or inject the aggregate.

## The model is frozen
Every model document — `commands.md`, `events.md`, `readmodels.md`, `uis.md`,
`business-rules-raw.md`, `business-definitions-raw.md`, every `gwt-*.md`, the diagram —
is READ-ONLY. Do not edit one, do not create one, do not ask the architect to either.
If you catch yourself writing a scenario down: **a test IS the scenario written down**,
and it belongs in `src/test/groovy`.

When the model cannot express something — a rule with no command, a GWT needing a field
that does not exist, a `MODEL ERROR` — skip that fragment and record it in
`development-report.md`. A blocked fragment is a normal outcome of a run. An unreported
one is not.

Treat `development-report.md` as the last thing touched in a run, not a one-time write
made early and left behind. New work discovered or completed after it was first written
(another business rule, another scenario) makes its "Additional — Not Implemented"
section stale. Update it immediately before the final `--next` check so it reflects the
true end state, not a snapshot from partway through the run.

## Ad-hoc extensions
A search criterion, a repository query, an endpoint filter or sort over fields a read
model ALREADY has is an implementation improvement, not a model change: no doc edit, no
regeneration, still TDD. A new *field* or a new *event* is not ad-hoc — escalate it.
Full recipe and traps: `reference/ad-hoc-extensions.md`.

## Hand edits to a generated file
Rewriting a method body is allowed and needs nothing — bodies are yours, the contract is
the generator's. A *structural* deviation (a new type, a renamed field) means listing the
file's path in `"preserved"` in `generator-state.json`: class-level, one line, and the
only way to close an `UPDATE`. Explain the decision in a comment beside the code. From
then on the build is the feedback loop — nothing watches for the deviation going stale,
because javac already does. Which is which: `reference/edit-classification.md`.

## During code generation NEVER change code generator js files