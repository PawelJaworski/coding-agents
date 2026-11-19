'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pimFromEventModeling } = require('./pim-facade.js');

const SCRIPT = path.join(__dirname, 'pim-facade.js');

const BASE_COMMANDS = `# Commands

## issue-policy
Name: Issue Policy
Produces: policy-issued
* policy holder
* policy coverage
`;

const BASE_EVENTS = `# Events

## policy-issued
policy:Id
Name: Policy Issued
Subprocess: Policy
* [policy id]
* policy holder
* policy coverage
* [policy number]
`;

const BASE_READMODELS = `# Read Models

## policy-details
Name: Policy Details
Subscribes: policy-issued
policy:Id
* policy holder
* policy coverage
* policy number
`;

function baseFiles(extra = {}) {
  return {
    'commands.md': BASE_COMMANDS,
    'events.md': BASE_EVENTS,
    'readmodels.md': BASE_READMODELS,
    ...extra,
  };
}

function withModel(files, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pim-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), content);
    }
    return run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('exports the public surface', () => {
  const facade = require('./pim-facade.js');
  assert.deepStrictEqual(Object.keys(facade).sort(), ['configs', 'pimCompose', 'pimFromEventModeling']);
  assert.deepStrictEqual(facade.configs.plugins, ['event-modeling']);
  const plugin = require('./plugins/event-modeling.js');
  assert.strictEqual(plugin.id, 'event-modeling');
  assert.deepStrictEqual(plugin.template, { aggregates: [], commands: [], events: [], readModels: [], externalEvents: [], translators: [] });
  assert.strictEqual(typeof plugin.generate, 'function');
  const core = require('./pim-core.js');
  const { pim, fail } = core.createPim([{ commands: [] }, { commands: [], meta2: 3 }], { strict: false, schemaVersion: 7 });
  fail('advisory');
  assert.deepStrictEqual(pim, { meta: { schemaVersion: 7 }, commands: [], meta2: 3 });
  assert.throws(() => core.createPim([], { strict: true }).fail('boom'), { message: 'boom' });
  assert.deepStrictEqual(core.createPim([{ commands: [] }, { commands: ['x'] }]).pim, { meta: { schemaVersion: 1 }, commands: ['x'] });
});

test('happy path: minimal docs-like model', () => {
  withModel(baseFiles(), (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.strictEqual(pim.meta.schemaVersion, 1);
    assert.strictEqual(pim.commands.length, 1);
    assert.strictEqual(pim.events.length, 1);
    assert.strictEqual(pim.readModels.length, 1);
    assert.strictEqual(pim.externalEvents.length, 0);
    assert.strictEqual(pim.translators.length, 0);
    assert.deepStrictEqual(pim.aggregates, [
      { id: 'policy', eventIds: ['policy-issued'], commandIds: ['issue-policy'] },
    ]);
    assert.deepStrictEqual(pim.events[0], {
      id: 'policy-issued',
      aggregate: 'policy',
      payload: [
        { attribute: 'policy-id', computed: true },
        { attribute: 'policy-holder', computed: false },
        { attribute: 'policy-coverage', computed: false },
        { attribute: 'policy-number', computed: true },
      ],
    });
    assert.strictEqual(pim.commands[0].aggregate, undefined);
  });
});

test('canonical order: sections and id-reference lists are sorted by id', () => {
  withModel({
    'commands.md': `# Commands

## zeta-cmd
Produces: zeta-event
* note
`,
    'events.md': `# Events

## zeta-event
policy:Id
* [zeta value]

## alpha-event
policy:Id
* [alpha value]
`,
    'readmodels.md': `# Read Models

## zeta-rm
Subscribes: zeta-event, alpha-event
policy:RowKey
* note

## alpha-rm
Subscribes: zeta-event, alpha-event
policy:RowKey
* note
`,
  }, (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.deepStrictEqual(pim.events.map((e) => e.id), ['alpha-event', 'zeta-event']);
    assert.deepStrictEqual(pim.readModels.map((rm) => rm.id), ['alpha-rm', 'zeta-rm']);
    assert.deepStrictEqual(pim.aggregates[0].eventIds, ['alpha-event', 'zeta-event']);
    assert.deepStrictEqual(pim.aggregates[0].commandIds, ['zeta-cmd']);
    for (const rm of pim.readModels) assert.deepStrictEqual(rm.subscribes, ['alpha-event', 'zeta-event']);
  });
});

test('field markers round-trip losslessly', () => {
  const events = `# Events

## policy-issued
policy:Id
* policy holder
* [issued at]:uuid
* product (List)
* * name
* * details
* * * street
`;

  const readmodels = `# Read Models

## issued-policies
policy:RowKey
Name: Issued Policies
Subscribes: policy-issued
* policy number:Key
* policy holder?
* policy coverage risk??
* [policy number]
`;

  withModel(baseFiles({ 'events.md': events, 'readmodels.md': readmodels }), (dir) => {
    const pim = pimFromEventModeling(dir);
    const event = pim.events[0];
    assert.deepStrictEqual(event.payload, [
      { attribute: 'policy-holder', computed: false },
      { attribute: 'issued-at', computed: true, convention: 'uuid' },
      { attribute: 'product', computed: false, list: true, nested: [
        { attribute: 'name', computed: false },
        { attribute: 'details', computed: false, nested: [{ attribute: 'street', computed: false }] },
      ] },
    ]);
    const rm = pim.readModels[0];
    assert.strictEqual(rm.projection, 'persisting-list');
    assert.deepStrictEqual(rm.payload, [
      { attribute: 'policy-number', computed: false, key: true },
      { attribute: 'policy-holder', computed: false, searchable: true },
      { attribute: 'policy-number', computed: false, computed: true },
    ]);
    assert.deepStrictEqual(rm.searchOnlyFields, [{ attribute: 'policy-coverage-risk', computed: false, searchOnly: true }]);
  });
});

test('projection table: Id, Key, RowKey, named keys, query divider', () => {
  const readmodels = `# Read Models

## rm-id
policy:Id
Subscribes: policy-issued
* policy holder

## rm-key
policy:Key
Subscribes: policy-issued
* policy holder

## rm-row
policy:RowKey
Subscribes: policy-issued
* policy holder

## rm-named
customerId:Key
region:Key
Subscribes: policy-issued
* policy holder

## rm-query
policy:Id
Subscribes: policy-issued
* policy key
---
* policy holder
* [policy number]
`;

  withModel(baseFiles({ 'readmodels.md': readmodels }), (dir) => {
    const pim = pimFromEventModeling(dir);
    const byIdMap = Object.fromEntries(pim.readModels.map((rm) => [rm.id, rm]));
    assert.strictEqual(byIdMap['rm-id'].projection, 'on-demand');
    assert.strictEqual(byIdMap['rm-id'].aggregate, 'policy');
    assert.deepStrictEqual(byIdMap['rm-id'].keys, [{ attribute: 'policy', mode: 'Id' }]);
    assert.strictEqual(byIdMap['rm-key'].projection, 'persisting-single');
    assert.strictEqual(byIdMap['rm-key'].aggregate, 'policy');
    assert.strictEqual(byIdMap['rm-row'].projection, 'persisting-list');
    assert.strictEqual(byIdMap['rm-row'].aggregate, 'policy');
    assert.strictEqual(byIdMap['rm-named'].projection, 'persisting-list');
    assert.strictEqual(byIdMap['rm-named'].aggregate, undefined);
    assert.deepStrictEqual(byIdMap['rm-named'].keys, [
      { attribute: 'customerId', mode: 'Key' },
      { attribute: 'region', mode: 'Key' },
    ]);
    const query = byIdMap['rm-query'];
    assert.strictEqual(query.projection, 'query');
    assert.strictEqual(query.aggregate, 'policy');
    assert.deepStrictEqual(query.request, [{ attribute: 'policy-key', computed: false }]);
    assert.deepStrictEqual(query.payload, [
      { attribute: 'policy-holder', computed: false },
      { attribute: 'policy-number', computed: false, computed: true },
    ]);
    assert.strictEqual('request' in byIdMap['rm-id'], false);
  });
});

test('Observes: is validated but not carried in the PIM', () => {
  const commands = `# Commands

## submit-policy-application
Produces: policy-application-submitted

## auto-underwrite
Observes: policy-application-submitted
Produces: policy-underwritten
`;

  const events = `# Events

## policy-application-submitted
policy:Id
* policy holder

## policy-underwritten
policy:Id
* policy holder

## policy-issued
policy:Id
* policy holder

## policy-issued-confirmed
policy:Id
* policy holder
`;

  const readmodels = `# Read Models

## statuses
policy:RowKey
Subscribes: policy-issued
* policy holder
`;

  withModel(baseFiles({ 'commands.md': commands, 'events.md': events, 'readmodels.md': readmodels }), (dir) => {
    const pim = pimFromEventModeling(dir);
    const underwrite = pim.commands.find((c) => c.id === 'auto-underwrite');
    assert.deepStrictEqual(underwrite, {
      id: 'auto-underwrite',
      payload: [],
      produces: ['policy-underwritten'],
    });
  });
});

test('translation pattern: external events, translators, system name default, orphan flag', () => {
  const externalEvents = `# External Events

## application-received
Name: Application Received
* underwritter message

## policy-issued-externally
Name: Policy Issued Externally
System name: Underwriter Portal
`;

  const translators = `# Translators

## translate-application
Name: Translate Application
Type: kafka
Subscribes: application-received
Produces: issue-policy

## translate-external-issue
Name: Translate External Issue
Subscribes: policy-issued-externally
Produces: issue-policy
`;

  withModel(baseFiles({ 'external-events.md': externalEvents, 'translators.md': translators }), (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.deepStrictEqual(pim.externalEvents[0], {
      id: 'application-received',
      systemName: 'External',
      payload: [{ attribute: 'underwritter-message', computed: false }],
    });
    assert.strictEqual(pim.externalEvents[1].systemName, 'Underwriter Portal');
    assert.deepStrictEqual(pim.translators[0], {
      id: 'translate-application',
      typeHint: 'kafka',
      subscribes: ['application-received'],
      produces: ['issue-policy'],
      payload: [],
    });
    assert.strictEqual(pim.externalEvents[1].payload.length, 0);
  });
});

test('aggregates derive from events and command headers', () => {
  const commands = `# Commands

## issue-policy
policy:Id
Name: Issue Policy
Produces: policy-issued
`;

  withModel(baseFiles({ 'commands.md': commands }), (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.strictEqual(pim.commands[0].aggregate, 'policy');
    assert.deepStrictEqual(pim.aggregates, [
      { id: 'policy', eventIds: ['policy-issued'], commandIds: ['issue-policy'] },
    ]);
  });
});

test('gwt: attached by gwt-<readModelId>.md convention, absent otherwise', () => {
  withModel(baseFiles(), (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.strictEqual('gwt' in pim.readModels[0], false);
  });
});

test('gwt parses colon format', () => {
  const colon = `# Given When Then

## when issue policy then policy number has next ordinal
given:
issue policy (POL-1)

when:
issue policy (POL-2)

then:
policy number has next ordinal (POL-2)
`;

  const bold = `# GWT: Policy Details

## Scenario 1: Active Policy
**Given** a policy exists with status "active"
**When** the policy holder requests a status update
**Then** the system returns "active" status
`;

  const second = `# Read Models

## issued-policies
policy:RowKey
Subscribes: policy-issued
* policy holder
`;

  withModel(baseFiles({
    'readmodels.md': `${BASE_READMODELS}\n${second}`,
    'gwt-policy-details.md': bold,
    'gwt-issued-policies.md': colon,
  }), (dir) => {
    const pim = pimFromEventModeling(dir);
    const details = pim.readModels.find((rm) => rm.id === 'policy-details');
    const issued = pim.readModels.find((rm) => rm.id === 'issued-policies');
    assert.deepStrictEqual(details.gwt, {
      title: 'policy-details',
      scenarios: [{
        name: 'Scenario 1: Active Policy',
        given: ['a policy exists with status "active"'],
        when: ['the policy holder requests a status update'],
        then: ['the system returns "active" status'],
      }],
    });
    assert.deepStrictEqual(issued.gwt, {
      title: 'issued-policies',
      scenarios: [{
        name: 'when issue policy then policy number has next ordinal',
        given: ['issue policy (POL-1)'],
        when: ['issue policy (POL-2)'],
        then: ['policy number has next ordinal (POL-2)'],
      }],
    });
  });
});

test('bold gwt format parses', () => {
  const bold = `# GWT: Policy Details

## Scenario 1: Active Policy
**Given** a policy exists with status "active"
**When** the policy holder requests a status update
**Then** the system returns "active" status
`;

  withModel(baseFiles({ 'gwt-policy-details.md': bold }), (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.deepStrictEqual(pim.readModels[0].gwt, {
      title: 'policy-details',
      scenarios: [{
        name: 'Scenario 1: Active Policy',
        given: ['a policy exists with status "active"'],
        when: ['the policy holder requests a status update'],
        then: ['the system returns "active" status'],
      }],
    });
  });
});

test('fenced code blocks and trailing comments are skipped/stripped', () => {
  const readmodels = `# Read Models

## policy-details
Subscribes: policy-issued
policy:Id
* policy holder
* policy coverage # display note
\`\`\`
## fake-section
* fake field
\`\`\`
`;

  withModel(baseFiles({ 'readmodels.md': readmodels }), (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.strictEqual(pim.readModels.length, 1);
    assert.deepStrictEqual(pim.readModels[0].payload, [
      { attribute: 'policy-holder', computed: false },
      { attribute: 'policy-coverage', computed: false },
    ]);
  });
});

test('structural errors throw regardless of strictness', () => {
  const cases = [
    ['unknown produces id', { 'commands.md': `# Commands\n## issue-policy\nProduces: nope\n` }],
    ['command observes unknown event', { 'commands.md': `# Commands\n## issue-policy\nObserves: nope\nProduces: policy-issued\n` }],
    ['event without :Id', { 'events.md': `# Events\n## policy-issued\n* policy holder\n` }],
    ['event with only :Key', { 'events.md': `# Events\n## policy-issued\npolicy:Key\n` }],
    ['event with ?? field', { 'events.md': `# Events\n## policy-issued\npolicy:Id\n* risk??\n` }],
    ['rm without identifying line', { 'readmodels.md': `# Read Models\n## policy-details\nSubscribes: policy-issued\n` }],
    ['rm subscribes unknown event', { 'readmodels.md': `# Read Models\n## policy-details\nSubscribes: nope\n` }],
    ['rm mixed key lines', { 'readmodels.md': `# Read Models\n## policy-details\nSubscribes: policy-issued\npolicy:Id\ncustomerId:Key\n` }],
    ['rm non-classic :Id', { 'readmodels.md': `# Read Models\n## policy-details\nSubscribes: policy-issued\nshipment:Id\n` }],
    ['translator without subscribes', { 'translators.md': `# Translators\n## t\nProduces: issue-policy\n` }],
    ['translator subscribes unknown ext event', { 'translators.md': `# Translators\n## t\nSubscribes: nope\nProduces: issue-policy\n` }],
    ['translator produces unknown command', { 'translators.md': `# Translators\n## t\nSubscribes: x\nProduces: nope\n` }],
    ['nested field orphan', { 'events.md': `# Events\n## policy-issued\npolicy:Id\n* * orphan\n` }],
    ['field :RowKey marker', { 'readmodels.md': `# Read Models\n## x\npolicy:RowKey\nSubscribes: policy-issued\n* policy:RowKey\n` }],
    ['duplicate ids', { 'events.md': `# Events\n## policy-issued\npolicy:Id\n## policy-issued\npolicy:Id\n` }],
    ['missing readmodels.md', { 'readmodels.md': undefined }],
  ];
  for (const [name, overrides] of cases) {
    const files = baseFiles();
    for (const [file, content] of Object.entries(overrides)) {
      if (content === undefined) delete files[file];
      else files[file] = content;
    }
    withModel(files, (dir) => {
      assert.throws(() => pimFromEventModeling(dir), { message: /.+/ }, name);
      assert.throws(() => pimFromEventModeling(dir, { strict: false }), { message: /.+/ }, name);
    });
  }
});

test('query rm needs event ids resolved and commands require Produces', () => {
  withModel(baseFiles({ 'commands.md': `# Commands\n## issue-policy\nName: Issue Policy\n` }), (dir) => {
    assert.throws(() => pimFromEventModeling(dir), /has no "Produces:" line/);
  });
});

test('validation tier: strict throws, non-strict warns and continues', () => {
  const nonBracketedConvention = `# Commands

## issue-policy
Produces: policy-issued
* issued at:now
`;

  withModel(baseFiles({ 'commands.md': nonBracketedConvention }), (dir) => {
    assert.throws(() => pimFromEventModeling(dir), { message: /not \[bracketed\]/ });
    const pim = pimFromEventModeling(dir, { strict: false });
    assert.deepStrictEqual(pim.commands[0].payload, [{ attribute: 'issued-at', computed: false, convention: 'now' }]);
  });

  const keyOnOnDemand = `# Read Models

## policy-details
Subscribes: policy-issued
policy:Id
* policy holder:Key
`;

  withModel(baseFiles({ 'readmodels.md': keyOnOnDemand }), (dir) => {
    assert.throws(() => pimFromEventModeling(dir), { message: /not a persisting row-list projection/ });
    const pim = pimFromEventModeling(dir, { strict: false });
    assert.deepStrictEqual(pim.readModels[0].payload, [{ attribute: 'policy-holder', computed: false, key: true }]);
  });

  const searchOnlyOnOnDemand = `# Read Models

## policy-details
Subscribes: policy-issued
policy:Id
* policy holder
* risk??
`;

  withModel(baseFiles({ 'readmodels.md': searchOnlyOnOnDemand }), (dir) => {
    assert.throws(() => pimFromEventModeling(dir), { message: /search-only field/ });
    const pim = pimFromEventModeling(dir, { strict: false });
    assert.deepStrictEqual(pim.readModels[0].searchOnlyFields, [{ attribute: 'risk', computed: false, searchOnly: true }]);
  });

  const orphanExternal = `# External Events

## orphan-external
Name: Orphan
`;

  withModel(baseFiles({ 'external-events.md': orphanExternal }), (dir) => {
    assert.throws(() => pimFromEventModeling(dir), { message: /no translator subscribing/ });
    const pim = pimFromEventModeling(dir, { strict: false });
    assert.deepStrictEqual(pim.externalEvents[0], {
      id: 'orphan-external',
      systemName: 'External',
      payload: [],
    });
  });

  const bracketedConvention = `# Commands

## issue-policy
Produces: policy-issued
* [issued at]:now
* [x]:notuuid
`;

  withModel(baseFiles({ 'commands.md': bracketedConvention }), (dir) => {
    const pim = pimFromEventModeling(dir);
    assert.deepStrictEqual(pim.commands[0].payload, [
      { attribute: 'issued-at', computed: true, convention: 'now' },
      { attribute: 'x', computed: true, convention: 'notuuid' },
    ]);
  });
});

test('resolveModelDir: explicit dir, auto ./, auto ./docs, error', () => {
  withModel(baseFiles(), (dir) => {
    assert.strictEqual(pimFromEventModeling(dir).events.length, 1);
    assert.strictEqual(pimFromEventModeling(dir + path.sep).events.length, 1);
    assert.throws(() => pimFromEventModeling(path.join(dir, 'nope')), { message: /not found/ });
    const file = path.join(dir, 'commands.md');
    assert.throws(() => pimFromEventModeling(file), { message: /Expected a model directory/ });
  });
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'pim-empty-'));
  try {
    const originalCwd = process.cwd();
    process.chdir(empty);
    try {
      assert.throws(() => pimFromEventModeling(undefined), { message: /No model found/ });
      fs.mkdirSync('docs');
      fs.writeFileSync(path.join('docs', 'commands.md'), BASE_COMMANDS);
      fs.writeFileSync(path.join('docs', 'events.md'), BASE_EVENTS);
      fs.writeFileSync(path.join('docs', 'readmodels.md'), BASE_READMODELS);
      assert.strictEqual(pimFromEventModeling(undefined).events.length, 1);
    } finally {
      process.chdir(originalCwd);
    }
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test('cli: writes pim.json, --check passes, stale fails, --json prints, deterministic', () => {
  withModel(baseFiles(), (dir) => {
    const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });
    const first = run([]);
    assert.strictEqual(first.status, 0, first.stderr);
    assert.match(first.stdout, /pim: 1 aggregates, 1 commands, 1 events, 1 read models/);
    const outPath = path.join(dir, 'pim.json');
    const bytes = fs.readFileSync(outPath, 'utf8');
    const parsed = JSON.parse(bytes);
    assert.strictEqual(parsed.meta.schemaVersion, 1);
    const checkOk = run(['--check']);
    assert.strictEqual(checkOk.status, 0, checkOk.stderr);
    assert.match(checkOk.stdout, /up to date/);
    fs.writeFileSync(outPath, bytes.replace('"schemaVersion": 1', '"schemaVersion": 999'));
    const checkStale = run(['--check']);
    assert.strictEqual(checkStale.status, 1);
    assert.match(checkStale.stderr, /stale/);
    const rerun = run([]);
    assert.strictEqual(rerun.status, 0);
    assert.strictEqual(fs.readFileSync(outPath, 'utf8'), bytes);
    const json = run(['--json']);
    assert.strictEqual(json.status, 0);
    assert.deepStrictEqual(JSON.parse(json.stdout), parsed);
    const conflict = run(['--json', '--check']);
    assert.strictEqual(conflict.status, 1);
    assert.match(conflict.stderr, /mutually exclusive/);
    const badFlag = run(['--wat']);
    assert.strictEqual(badFlag.status, 1);
    assert.match(badFlag.stderr, /Unknown option/);
    const missing = run([path.join(dir, 'no-such-dir')]);
    assert.strictEqual(missing.status, 1);
    assert.match(missing.stderr, /Error: /);
  });
});

test('cli: check fails when pim.json is missing', () => {
  withModel(baseFiles(), (dir) => {
    const check = spawnSync(process.execPath, [SCRIPT, '--check'], { cwd: dir, encoding: 'utf8' });
    assert.strictEqual(check.status, 1);
    assert.match(check.stderr, /missing/);
  });
});
