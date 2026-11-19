'use strict';

const fs = require('fs');
const path = require('path');

const PROP_KEYS = new Set([
  'produces', 'observes', 'subscribes',
  'consistsof', 'actor', 'type', 'system name', 'url',
]);

// ---------- public ----------

function generate({ pim, fail }, { source }) {
  const modelDir = resolveModelDir(source);
  const raw = {
    commands: parseModelFile(modelDir, 'commands.md'),
    events: parseModelFile(modelDir, 'events.md'),
    readModels: parseModelFile(modelDir, 'readmodels.md'),
    externalEvents: parseModelFile(modelDir, 'external-events.md', true),
    translators: parseModelFile(modelDir, 'translators.md', true),
  };

  const events = buildEvents(raw.events);
  const eventById = byId(events);
  const commands = buildCommands(raw.commands, eventById);
  const commandById = byId(commands);
  const readModels = buildReadModels(raw.readModels, eventById);
  const externalEvents = buildExternalEvents(raw.externalEvents);
  const externalEventById = byId(externalEvents);
  const translators = buildTranslators(raw.translators, externalEventById, commandById);
  attachGwt(modelDir, readModels);

  pim.events = events;
  pim.commands = commands;
  pim.readModels = readModels;
  pim.externalEvents = externalEvents;
  pim.translators = translators;
  pim.aggregates = deriveAggregates(events, commands, eventById);

  validatePim({ pim, fail });
}

function resolveModelDir(source) {
  if (source) {
    const dir = path.resolve(source);
    if (!fs.existsSync(dir)) throw new Error(`Model directory not found: ${dir}`);
    if (!fs.statSync(dir).isDirectory()) {
      throw new Error(`Expected a model directory, got a file: ${dir} — pass the directory containing commands.md`);
    }
    if (!fs.existsSync(path.join(dir, 'commands.md'))) throw new Error(`No commands.md in ${dir}`);
    return dir;
  }
  const cwd = process.cwd();
  if (fs.existsSync(path.join(cwd, 'commands.md'))) return cwd;
  if (fs.existsSync(path.join(cwd, 'docs', 'commands.md'))) return path.join(cwd, 'docs');
  throw new Error(
    `No model found: looked for commands.md in ${cwd} and ${path.join(cwd, 'docs')} — pass the model directory explicitly`,
  );
}

module.exports = {
  id: 'event-modeling',
  template: { aggregates: [], commands: [], events: [], readModels: [], externalEvents: [], translators: [] },
  generate,
};

// ---------- private ----------

function parseModelFile(dir, fileName, optional = false) {
  const filePath = path.join(dir, fileName);
  if (!fs.existsSync(filePath)) {
    if (optional) return [];
    throw new Error(`Missing model file: ${filePath}`);
  }
  const sections = parseSections(fs.readFileSync(filePath, 'utf8'));
  const seen = new Set();
  for (const section of sections) {
    if (seen.has(section.id)) throw new Error(`Duplicate id "${section.id}" in ${fileName}`);
    seen.add(section.id);
  }
  return sections;
}

function parseSections(text) {
  const sections = [];
  let current = null;
  let inFence = false;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) { inFence = !inFence; continue; }
    if (inFence) continue;
    const heading = line.match(/^##\s+(.+)/);
    if (heading) {
      current = { id: heading[1].trim(), props: {}, aggregateId: null, keys: [], fieldTrees: [], dividerIndex: null };
      sections.push(current);
      continue;
    }
    if (!current || !trimmed || line.startsWith('#')) continue;
    if (trimmed === '---') {
      if (current.dividerIndex === null) current.dividerIndex = current.fieldTrees.length;
      continue;
    }
    const kv = line.match(/^\s*(?:-\s*)?([A-Za-z][A-Za-z0-9 -]*?)\s*:\s*(.+)/);
    if (kv) {
      const rawKey = kv[1].trim();
      const value = kv[2].trim();
      if (value === 'Id') { current.aggregateId = rawKey; continue; }
      if (value === 'Key' || value === 'RowKey') { current.keys.push({ attribute: rawKey, mode: value }); continue; }
      const key = rawKey.toLowerCase();
      if (PROP_KEYS.has(key)) current.props[key] = value;
      continue;
    }
    const field = line.match(/^\s*(\*(?:\s+\*)*|-)\s+(.+)/);
    if (field) pushField(current, field[1], field[2]);
  }
  return sections;
}

function pushField(section, marker, rawValue) {
  const depth = marker === '-' ? 1 : marker.split(/\s+/).length;
  const node = { ...parseFieldMarkers(rawValue, section.id), children: [] };
  if (depth === 1) {
    section.fieldTrees.push(node);
    return;
  }
  const parent = fieldAtDepth(section.fieldTrees, depth - 1);
  if (!parent) throw new Error(`Nested field "${rawValue.trim()}" has no parent at depth ${depth - 1} in section "${section.id}"`);
  parent.children.push(node);
}

function fieldAtDepth(trees, depth) {
  let level = trees;
  let parent = null;
  for (let i = 0; i < depth; i += 1) {
    parent = level.at(-1);
    if (!parent) return null;
    level = parent.children;
  }
  return parent;
}

function standardize(text) {
  return text
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .join('-');
}

function parseFieldMarkers(raw, sectionId) {
  const out = {};
  let name = raw.trim().replace(/\s+#\s.*$/, '').trim();
  if (name.endsWith('??')) { out.searchOnly = true; name = name.slice(0, -2).trim(); }
  else if (name.endsWith('?')) { out.searchable = true; name = name.slice(0, -1).trim(); }
  const listMatch = name.match(/\s+\(list\)$/i);
  if (listMatch) { out.list = true; name = name.slice(0, -listMatch[0].length).trim(); }
  if (/:RowKey$/.test(name)) {
    throw new Error(`":RowKey" is only the classic header line's marker, not a field marker ("${raw.trim()}" in "${sectionId}") — a field-level key marker keeps the ":Key" spelling`);
  }
  if (/:Key$/.test(name)) { out.key = true; name = name.replace(/:Key$/, '').trim(); }
  const bracketedWithConvention = name.match(/^\[([^\]]+)\]:(\w+)$/);
  if (bracketedWithConvention) {
    return { ...out, attribute: standardize(bracketedWithConvention[1]), computed: true, convention: bracketedWithConvention[2] };
  }
  const bracketed = name.match(/^\[([^\]]+)\]$/);
  if (bracketed) return { ...out, attribute: standardize(bracketed[1]), computed: true };
  const withConvention = name.match(/^([^[\]]*?):([A-Za-z]\w*)$/);
  if (withConvention) return { ...out, attribute: standardize(withConvention[1]), computed: false, convention: withConvention[2] };
  if (!name) throw new Error(`Empty field name in section "${sectionId}"`);
  return { ...out, attribute: standardize(name), computed: false };
}

function treeToField(node) {
  const { children, ...rest } = node;
  const field = { ...rest };
  if (children.length) field.nested = children.map(treeToField);
  return field;
}

function splitFields(trees) {
  const stored = [];
  const searchOnly = [];
  for (const tree of trees) {
    const field = treeToField(tree);
    if (field.searchOnly) searchOnly.push(field);
    else stored.push(field);
  }
  return { stored, searchOnly };
}

const splitIds = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean);
const byId = (list) => new Map(list.map((x) => [x.id, x]));

function buildEvents(raws) {
  return raws.map((s) => {
    if (s.keys.length) {
      throw new Error(
        `Event "${s.id}" uses "<aggregate>:${s.keys[0].mode}" — ":Key"/":RowKey" are read-model-only; ` +
        `an event always declares exactly one "<aggregate>:Id" line`,
      );
    }
    if (!s.aggregateId) throw new Error(`Event "${s.id}" has no "<aggregate>:Id" line (e.g. "policy:Id")`);
    const { stored, searchOnly } = splitFields(s.fieldTrees);
    if (searchOnly.length) {
      throw new Error(`Event "${s.id}" has a "??" search-only field — search criteria only exist on read models`);
    }
    return {
      id: s.id,
      payload: stored,
      aggregate: s.aggregateId,
    };
  });
}

function buildCommands(raws, eventById) {
  return raws.map((s) => {
    const produces = splitIds(s.props.produces);
    if (!produces.length) throw new Error(`Command "${s.id}" has no "Produces:" line`);
    for (const id of produces) {
      if (!eventById.has(id)) throw new Error(`Command "${s.id}" produces unknown event "${id}"`);
    }
    if (s.props.observes && !eventById.has(s.props.observes)) {
      throw new Error(`Command "${s.id}" observes unknown event "${s.props.observes}"`);
    }
    const { stored, searchOnly } = splitFields(s.fieldTrees);
    if (searchOnly.length) {
      throw new Error(`Command "${s.id}" has a "??" search-only field — search criteria only exist on read models`);
    }
    return {
      id: s.id,
      payload: stored,
      ...(s.aggregateId ? { aggregate: s.aggregateId } : {}),
      produces,
    };
  });
}

function buildReadModels(raws, eventById) {
  return raws.map((s) => {
    const subscribes = splitIds(s.props.subscribes);
    if (!subscribes.length) throw new Error(`Read model "${s.id}" has no "Subscribes:" line`);
    for (const id of subscribes) {
      if (!eventById.has(id)) throw new Error(`Read model "${s.id}" subscribes unknown event "${id}"`);
    }
    const subscribedAggregates = new Set(subscribes.map((id) => eventById.get(id).aggregate));
    const lines = [
      ...(s.aggregateId ? [{ attribute: s.aggregateId, mode: 'Id' }] : []),
      ...s.keys,
    ];
    if (!lines.length) {
      throw new Error(
        `Read model "${s.id}" has no identifying line — add "<aggregate>:Id", "<aggregate>:Key", ` +
        `"<aggregate>:RowKey" or one or more "<keyName>:Key" lines`,
      );
    }
    const classic = lines.length === 1 && subscribedAggregates.has(lines[0].attribute);
    let projection;
    let aggregate = null;
    if (s.dividerIndex !== null) {
      projection = 'query';
      if (classic) aggregate = lines[0].attribute;
    } else if (classic) {
      aggregate = lines[0].attribute;
      projection = lines[0].mode === 'Id' ? 'on-demand' : lines[0].mode === 'Key' ? 'persisting-single' : 'persisting-list';
    } else {
      for (const line of lines) {
        if (line.mode !== 'Key') {
          throw new Error(
            `Read model "${s.id}" names key attribute "${line.attribute}:${line.mode}" — only the single ` +
            `classic line naming a subscribed aggregate may use ":Id"/":RowKey"; the named-key form ` +
            `uses ":Key" lines only`,
          );
        }
      }
      projection = 'persisting-list';
    }
    const trees = s.fieldTrees;
    const query = s.dividerIndex !== null;
    const request = splitFields(query ? trees.slice(0, s.dividerIndex) : []);
    const response = splitFields(query ? trees.slice(s.dividerIndex) : trees);
    const searchOnlyFields = [...request.searchOnly, ...response.searchOnly];
    return {
      id: s.id,
      payload: query ? response.stored : [...request.stored, ...response.stored],
      searchOnlyFields,
      projection,
      ...(aggregate ? { aggregate } : {}),
      keys: lines,
      subscribes,
      ...(query ? { request: request.stored } : {}),
    };
  });
}

function buildExternalEvents(raws) {
  const defaultSystem = (raws[0] && raws[0].props['system name']) || 'External';
  return raws.map((s) => {
    const { stored, searchOnly } = splitFields(s.fieldTrees);
    if (searchOnly.length) {
      throw new Error(`External event "${s.id}" has a "??" search-only field — search criteria only exist on read models`);
    }
    return {
      id: s.id,
      payload: stored,
      systemName: s.props['system name'] || defaultSystem,
    };
  });
}

function buildTranslators(raws, externalEventById, commandById) {
  return raws.map((s) => {
    const subscribes = splitIds(s.props.subscribes);
    const produces = splitIds(s.props.produces);
    if (!subscribes.length) throw new Error(`Translator "${s.id}" has no "Subscribes:" line`);
    if (!produces.length) throw new Error(`Translator "${s.id}" has no "Produces:" line`);
    for (const id of subscribes) {
      if (!externalEventById.has(id)) throw new Error(`Translator "${s.id}" subscribes unknown external event "${id}"`);
    }
    for (const id of produces) {
      if (!commandById.has(id)) throw new Error(`Translator "${s.id}" produces unknown command "${id}"`);
    }
    const { stored, searchOnly } = splitFields(s.fieldTrees);
    if (searchOnly.length) {
      throw new Error(`Translator "${s.id}" has a "??" search-only field — search criteria only exist on read models`);
    }
    return {
      id: s.id,
      payload: stored,
      typeHint: s.props.type || null,
      subscribes,
      produces,
    };
  });
}

function attachGwt(dir, readModels) {
  for (const readModel of readModels) {
    const gwtPath = path.join(dir, `gwt-${readModel.id}.md`);
    if (!fs.existsSync(gwtPath)) continue;
    readModel.gwt = parseGwt(fs.readFileSync(gwtPath, 'utf8'), readModel.id);
  }
}

function parseGwt(text, fallbackTitle) {
  const scenarios = [];
  let current = null;
  let section = null;
  const title = fallbackTitle;
  let inFence = false;
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^#\s+/.test(trimmed)) continue;
    const scenarioMatch = trimmed.match(/^##\s+(.+)/);
    if (scenarioMatch) {
      if (current) scenarios.push(current);
      current = { name: scenarioMatch[1], given: [], when: [], then: [] };
      section = null;
      continue;
    }
    if (!current) continue;
    const givenBold = trimmed.match(/^\*\*Given\*\*\s+(.+)/i);
    if (givenBold || /^given:\s*$/i.test(trimmed)) {
      section = 'given';
      if (givenBold) current.given.push(givenBold[1]);
      continue;
    }
    const whenBold = trimmed.match(/^\*\*When\*\*\s+(.+)/i);
    if (whenBold || /^when:\s*$/i.test(trimmed)) {
      section = 'when';
      if (whenBold) current.when.push(whenBold[1]);
      continue;
    }
    const thenBold = trimmed.match(/^\*\*Then\*\*\s+(.+)/i);
    if (thenBold || /^then:\s*$/i.test(trimmed)) {
      section = 'then';
      if (thenBold) current.then.push(thenBold[1]);
      continue;
    }
    if (section && trimmed) {
      const bullet = trimmed.match(/^[-*]\s+(.+)/);
      current[section].push(bullet ? bullet[1] : trimmed);
    }
  }
  if (current) scenarios.push(current);
  return { title, scenarios };
}

function deriveAggregates(events, commands, eventById) {
  const map = new Map();
  for (const event of events) {
    let entry = map.get(event.aggregate);
    if (!entry) {
      entry = { id: event.aggregate, eventIds: [], commandIds: [] };
      map.set(event.aggregate, entry);
    }
    entry.eventIds.push(event.id);
  }
  for (const command of commands) {
    const aggregate = command.aggregate
      || (command.produces.length ? eventById.get(command.produces[0]).aggregate : null);
    if (!aggregate) continue;
    const entry = map.get(aggregate);
    if (entry && !entry.commandIds.includes(command.id)) entry.commandIds.push(command.id);
  }
  return [...map.values()];
}

function validatePim({ pim, fail }) {
  const visitField = (field, readModel) => {
    if (field.convention && !field.computed) {
      fail(`Field "${field.attribute}" carries a :${field.convention} convention but is not [bracketed] — conventions are only valid on computed fields`);
    }
    if (field.key && readModel && readModel.projection !== 'persisting-list') {
      fail(`Read model "${readModel.id}" marks field "${field.attribute}" with ":Key" but is not a persisting row-list projection`);
    }
    if (field.nested) for (const child of field.nested) visitField(child, readModel);
  };
  for (const command of pim.commands) for (const field of command.payload) visitField(field, null);
  for (const event of pim.events) for (const field of event.payload) visitField(field, null);
  for (const externalEvent of pim.externalEvents) for (const field of externalEvent.payload) visitField(field, null);
  for (const translator of pim.translators) for (const field of translator.payload) visitField(field, null);
  for (const readModel of pim.readModels) {
    const stored = readModel.projection === 'query'
      ? [...readModel.request, ...readModel.payload]
      : readModel.payload;
    for (const field of stored) visitField(field, readModel);
    if (readModel.searchOnlyFields.length && readModel.projection !== 'persisting-list') {
      fail(`Read model "${readModel.id}" has "??" search-only field(s) but is not a persisting row-list projection`);
    }
  }
  const subscribed = new Set(pim.translators.flatMap((t) => t.subscribes));
  for (const externalEvent of pim.externalEvents) {
    if (!subscribed.has(externalEvent.id)) {
      fail(`External event "${externalEvent.id}" has no translator subscribing it`);
    }
  }
}
