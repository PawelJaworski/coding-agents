'use strict';

const fs = require('fs');
const path = require('path');

// ---------- public ----------

function generate({ pim }, { source }) {
  const root = resolveSource(source);
  const classes = scan(root, '.java').map((file) => parseClass(file)).filter(Boolean);

  const aggregateEvents = aggregateEventPairs(classes);
  const computedByEvent = computedFlags(classes);
  const events = buildEvents(classes, aggregateEvents, computedByEvent);
  const commands = buildCommands(classes, byId(events));
  const aggregates = buildAggregates(aggregateEvents, commands, events);
  const readModels = buildReadModels(classes, events);
  attachGwt(readModels, buildGwt(resolveSpecsRoot(root)));
  const externalEvents = buildExternalEvents(classes);
  const translators = buildTranslators(classes);

  pim.events = events;
  pim.aggregates = aggregates;
  pim.commands = commands;
  pim.readModels = readModels;
  pim.externalEvents = externalEvents;
  pim.translators = translators;
}

module.exports = {
  id: 'java-code',
  template: { aggregates: [], commands: [], events: [], readModels: [], externalEvents: [], translators: [] },
  generate,
};

// ---------- private ----------

function resolveSource(source) {
  if (source) {
    const dir = path.resolve(source);
    if (!fs.existsSync(dir)) throw new Error(`Java source not found: ${dir}`);
    const nested = path.join(dir, 'src', 'main', 'java');
    if (fs.statSync(dir).isDirectory() && fs.existsSync(nested)) return nested;
    if (!fs.statSync(dir).isDirectory()) throw new Error(`Expected a Java source directory, got a file: ${dir}`);
    return dir;
  }
  const nested = path.join(process.cwd(), 'src', 'main', 'java');
  if (fs.existsSync(nested)) return nested;
  throw new Error(`No Java sources found: looked for src/main/java in ${process.cwd()} — pass the source root explicitly`);
}

function resolveSpecsRoot(javaRoot) {
  const specsRoot = path.join(path.resolve(javaRoot, '..', '..', '..'), 'src', 'test', 'groovy');
  return fs.existsSync(specsRoot) ? specsRoot : null;
}

function scan(dir, extension, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) scan(full, extension, out);
    else if (entry.name.endsWith(extension)) out.push(full);
  }
  return out;
}

function parseClass(file) {
  const text = fs.readFileSync(file, 'utf8');
  const pkg = text.match(/^package\s+([\w.]+);/m);
  const decl = text.match(/^\s*(?:public\s+)?(record|class|interface|enum)\s+(\w+)/m);
  if (!decl) return null;
  const [, kind, name] = decl;
  let components = [];
  if (kind === 'record') {
    const paramStart = text.indexOf('(', text.indexOf(name, decl.index));
    const paramText = sliceBalanced(text, paramStart, '(', ')');
    components = splitTopLevel(paramText).map(parseComponent).filter(Boolean);
  }
  return {
    path: file,
    text,
    pkg: pkg ? pkg[1] : '',
    kind,
    name,
    components,
  };
}

function sliceBalanced(text, start, open, close) {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start + 1, i);
    }
  }
  return '';
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of text) {
    if ('<([{'.includes(ch)) depth += 1;
    if ('>)]}'.includes(ch)) depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseComponent(text) {
  const cleaned = text.replace(/@\w+(?:\s*\([^)]*\))?/g, ' ').replace(/\s+/g, ' ').trim();
  const match = cleaned.match(/^(.+?)\s+(\w+)$/);
  if (!match) return null;
  const [, type, name] = match;
  const field = { attribute: kebab(name), computed: false };
  if (/^(?:List|Set|Collection)</.test(type)) field.list = true;
  return field;
}

function kebab(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

const stripSuffix = (name, suffix) => (name.endsWith(suffix) ? name.slice(0, -suffix.length) : name);
const byId = (list) => new Map(list.map((x) => [x.id, x]));
const sortById = (list) => list.sort((a, b) => a.id.localeCompare(b.id));

function payloadOf(record, drop = []) {
  return record.components.filter((c) => !drop.includes(c.attribute)).map((c) => ({ ...c }));
}

function aggregateEventPairs(classes) {
  return classes
    .filter((c) => c.name.endsWith('Aggregate') && /implements\s+StateProjector/.test(c.text))
    .map((c) => ({
      id: kebab(stripSuffix(c.name, 'Aggregate')),
      eventIds: [...new Set(
        [...c.text.matchAll(/apply\(\s*\w+\s+state\s*,\s*(\w+)Event\s+\w+\s*\)/g)]
          .map((m) => kebab(stripSuffix(m[1], 'Event'))),
      )].sort(),
    }));
}

function computedFlags(classes) {
  const flags = new Map();
  for (const handler of classes.filter((c) => c.name.endsWith('Handler'))) {
    for (const match of handler.text.matchAll(/new\s+(\w+)Event\s*\(/g)) {
      const eventId = kebab(stripSuffix(match[1], 'Event'));
      if (flags.has(eventId)) continue;
      const argsText = sliceBalanced(handler.text, match.index + match[0].length - 1, '(', ')');
      const args = splitTopLevel(argsText).slice(1);
      if (args.length) flags.set(eventId, args.map((arg) => !/^command\./.test(arg.trim())));
    }
  }
  return flags;
}

function buildEvents(classes, aggregateEvents, computedByEvent) {
  return sortById(
    classes
      .filter((c) => c.kind === 'record' && c.name.endsWith('Event') && /\bimplements\s+DomainEvent\b/.test(c.text))
      .map((c) => {
        const id = kebab(stripSuffix(c.name, 'Event'));
        const owner = aggregateEvents.find((aggregate) => aggregate.eventIds.includes(id));
        const payload = payloadOf(c, ['aggregate-id']);
        const flags = computedByEvent.get(id);
        if (flags && flags.length === payload.length) {
          payload.forEach((field, i) => { field.computed = flags[i]; });
        }
        return {
          id,
          payload,
          ...(owner ? { aggregate: owner.id } : {}),
        };
      }),
  );
}

function buildAggregates(aggregateEvents, commands, events) {
  const eventById = byId(events);
  return sortById(
    aggregateEvents.map((aggregate) => {
      const commandIds = [...new Set(
        commands
          .filter((command) => command.produces.some((eventId) => eventById.get(eventId)?.aggregate === aggregate.id))
          .map((command) => command.id),
      )].sort();
      return { id: aggregate.id, eventIds: aggregate.eventIds, commandIds };
    }),
  );
}

function buildCommands(classes, eventById) {
  const commands = [];
  for (const cmd of classes.filter((c) => c.kind === 'record' && c.name.endsWith('Cmd'))) {
    const stem = stripSuffix(cmd.name, 'Cmd');
    const handler = classes.find((c) => c.name === `${stem}Handler` && c.pkg === cmd.pkg);
    if (!handler) continue;
    const postMapping = handler.text.match(/@PostMapping\("([^"]+)"\)/);
    const produces = [...new Set(
      [...handler.text.matchAll(/new\s+(\w+)Event\s*\(/g)]
        .map((m) => kebab(stripSuffix(m[1], 'Event')))
        .filter((id) => eventById.has(id)),
    )].sort();
    commands.push({
      id: postMapping ? postMapping[1] : kebab(stem),
      payload: payloadOf(cmd),
      produces,
    });
  }
  return sortById(commands);
}

function buildReadModels(classes, events) {
  const eventById = byId(events);
  const aggregateById = new Map();
  for (const event of events) {
    if (!event.aggregate) continue;
    if (!aggregateById.has(event.aggregate)) aggregateById.set(event.aggregate, event.aggregate);
  }
  const readModels = [];
  for (const projector of classes.filter((c) => c.name.endsWith('Projector'))) {
    const stem = stripSuffix(projector.name, 'Projector');
    const record = classes.find((c) => c.name === stem && c.kind === 'record' && c.pkg === projector.pkg);
    if (!record) continue;

    const request = classes.find((c) => c.name === `${stem}Request` && c.kind === 'record' && c.pkg === projector.pkg);
    const onDemand = /implements\s+StateProjector</.test(projector.text);
    const getMapping = projector.text.match(/@GetMapping\("([^"]+)"\)/);
    const collectionEndpoint = getMapping ? !getMapping[1].includes('{aggregateId}') : true;

    let projection;
    if (request) projection = 'query';
    else if (onDemand) projection = 'on-demand';
    else projection = collectionEndpoint ? 'persisting-list' : 'persisting-single';

    const keys = [];
    const drop = [];
    for (const component of record.components) {
      const raw = component.attribute;
      if (raw.endsWith('-key')) {
        keys.push({ attribute: stripSuffix(raw, '-key'), mode: projection === 'persisting-single' ? 'Key' : 'RowKey' });
        drop.push(raw);
      }
    }
    if (projection === 'on-demand' && record.components.length) {
      const first = record.components[0].attribute;
      if (first.endsWith('-id')) {
        keys.push({ attribute: stripSuffix(first, '-id'), mode: 'Id' });
        drop.push(first);
      }
    }

    const subscribes = [...new Set(
      [...projector.text.matchAll(/\b(\w+)Event\b/g)]
        .map((m) => kebab(stripSuffix(m[1], 'Event')))
        .filter((id) => eventById.has(id)),
    )].sort();

    const aggregate = keys.length === 1
      && aggregateById.has(keys[0].attribute)
      && subscribes.length > 0
      && subscribes.every((id) => eventById.get(id)?.aggregate === keys[0].attribute)
      ? keys[0].attribute
      : undefined;

    readModels.push({
      id: kebab(stem),
      payload: payloadOf(record, drop),
      searchOnlyFields: [],
      projection,
      ...(aggregate ? { aggregate } : {}),
      keys,
      subscribes,
      ...(request ? { request: payloadOf(request) } : {}),
    });
  }
  return sortById(readModels);
}

function buildGwt(specsRoot) {
  const gwtByReadModel = new Map();
  if (!specsRoot) return gwtByReadModel;
  for (const file of scan(specsRoot, '.groovy')) {
    const text = fs.readFileSync(file, 'utf8');
    const spec = text.match(/^\s*(?:abstract\s+)?class\s+(\w+)/m);
    if (!spec || !/extends\s+Specification\b/.test(text)) continue;
    const scenarios = [...text.matchAll(/def\s+"([^"]+)"\s*\(\s*\)\s*\{/g)].map((m) => ({ name: m[1] }));
    if (!scenarios.length) continue;
    const id = kebab(stripSuffix(stripSuffix(spec[1], 'Specification'), 'Spec'));
    const existing = gwtByReadModel.get(id);
    if (existing) existing.scenarios.push(...scenarios);
    else gwtByReadModel.set(id, { title: id, scenarios });
  }
  return gwtByReadModel;
}

function attachGwt(readModels, gwtByReadModel) {
  for (const readModel of readModels) {
    const gwt = gwtByReadModel.get(readModel.id);
    if (gwt) readModel.gwt = gwt;
  }
}

function buildExternalEvents(classes) {
  return sortById(
    classes
      .filter((c) => c.kind === 'record' && c.name.endsWith('External'))
      .map((c) => {
        const from = c.text.match(/\(from\s+([^)]+)\)/);
        const pkgSegment = c.pkg.split('.').pop();
        return {
          id: kebab(stripSuffix(c.name, 'External')),
          payload: payloadOf(c),
          systemName: from ? from[1].trim() : pkgSegment,
        };
      }),
  );
}

function buildTranslators(classes) {
  return sortById(
    classes
      .filter((c) => c.name.endsWith('Translator'))
      .map((c) => {
        const topics = [...c.text.matchAll(/@KafkaListener\([^)]*topics\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
        const subscribes = topics.length
          ? topics
          : [...c.text.matchAll(/public\s+void\s+on(\w+)\s*\(\s*\w+\s+raw\s*\)/g)].map((m) => kebab(m[1]));
        const produces = [...new Set([
          ...[...c.text.matchAll(/CommandHandler<(\w+)Cmd>/g)].map((m) => kebab(stripSuffix(m[1], 'Cmd'))),
          ...[...c.text.matchAll(/to(\w+)Cmd\s*\(/g)].map((m) => kebab(stripSuffix(m[1], 'Cmd'))),
        ])].sort();
        const typeHint = /@KafkaListener/.test(c.text) ? 'kafka' : /@(?:RestController|PostMapping|RequestMapping)/.test(c.text) ? 'rest' : null;
        return {
          id: kebab(stripSuffix(c.name, 'Translator')),
          payload: [],
          typeHint,
          subscribes: [...new Set(subscribes)].sort(),
          produces,
        };
      }),
  );
}
