#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const { createPim } = require('./pim-core.js');

const configs = {
  schemaVersion: 1,
  defaultStrict: true,
  defaultPlugin: 'event-modeling',
  outputFileName: 'pim.json',
  plugins: ['event-modeling'],
};

// ---------- public ----------

function loadPlugin(pluginId) {
  try {
    return require(path.join(__dirname, 'plugins', `${pluginId}.js`));
  } catch (err) {
    if (err.code === 'MODULE_NOT_FOUND') {
      throw new Error(`Unknown PIM plugin "${pluginId}" — no plugins/${pluginId}.js (registered: ${configs.plugins.join(', ')})`);
    }
    throw err;
  }
}

function pimCompose(pluginIds, source, options = {}) {
  const plugins = pluginIds.map(loadPlugin);
  const { pim, fail } = createPim(plugins.map((p) => p.template), {
    schemaVersion: configs.schemaVersion,
    strict: options.strict !== false && configs.defaultStrict !== false,
  });
  for (const plugin of plugins) {
    plugin.generate({ pim, fail }, { source, options });
  }
  return sortPim(pim);
}

function pimFromEventModeling(source, options) {
  return pimCompose(['event-modeling'], source, options);
}

module.exports = { pimCompose, pimFromEventModeling, configs };

// ---------- private ----------

const SORTED_REFERENCE_LISTS = ['eventIds', 'commandIds', 'produces', 'subscribes', 'searchOnlyFields'];

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortPim(pim) {
  for (const section of Object.values(pim)) {
    if (!Array.isArray(section)) continue;
    if (!section.every((element) => element && typeof element === 'object' && typeof element.id === 'string')) continue;
    section.sort((a, b) => compareStrings(a.id, b.id));
    for (const element of section) {
      for (const key of SORTED_REFERENCE_LISTS) {
        if (Array.isArray(element[key])) element[key].sort(compareStrings);
      }
    }
  }
  return pim;
}

function pimText(pim) {
  return JSON.stringify(pim, null, 2) + '\n';
}

function pimSummary(pim) {
  const count = (section) => pim[section].length;
  return (
    `pim: ${count('aggregates')} aggregates, ${count('commands')} commands, ${count('events')} events, ` +
    `${count('readModels')} read models, ${count('externalEvents')} external events, ` +
    `${count('translators')} translators\n`
  );
}

function writePim(pim, cwd = process.cwd()) {
  const outPath = path.join(cwd, configs.outputFileName);
  fs.writeFileSync(outPath, pimText(pim));
  return outPath;
}

function printUsage() {
  console.log('Usage: node pim-facade.js [modelDir] [--json | --check]');
  console.log('');
  console.log('  modelDir   directory containing commands.md, events.md, readmodels.md');
  console.log('             (default: ./ then ./docs/)');
  console.log('  --json     print the PIM as JSON to stdout instead of writing pim.json');
  console.log('  --check    fail (exit 1) if ./pim.json is missing or stale');
  console.log('  --plugins  comma-separated plugin ids to compose (default: event-modeling)');
}

function main(argv) {
  const options = { source: null, json: false, check: false, plugins: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') options.json = true;
    else if (arg === '--check') options.check = true;
    else if (arg === '--plugins') {
      options.plugins = (argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!options.plugins.length) throw new Error('--plugins needs at least one plugin id');
    }
    else if (arg === '-h' || arg === '--help') { printUsage(); return 0; }
    else if (arg.startsWith('-')) {
      throw new Error(`Unknown option "${arg}" — usage: pim-facade.js [modelDir] [--json | --check]`);
    } else if (options.source) {
      throw new Error('Only one model directory may be given');
    } else {
      options.source = arg;
    }
  }
  if (options.json && options.check) throw new Error('--json and --check are mutually exclusive');

  const pim = pimCompose(options.plugins || [configs.defaultPlugin], options.source || undefined);
  if (options.json) {
    process.stderr.write(pimSummary(pim));
    process.stdout.write(pimText(pim));
    return 0;
  }
  if (options.check) {
    const outPath = path.join(process.cwd(), configs.outputFileName);
    if (!fs.existsSync(outPath)) {
      console.error('pim.json is missing — run without --check to create it');
      return 1;
    }
    if (fs.readFileSync(outPath, 'utf8') === pimText(pim)) {
      process.stdout.write(`${pimSummary(pim)}pim.json is up to date\n`);
      return 0;
    }
    console.error('pim.json is stale — rerun without --check to regenerate it');
    return 1;
  }
  const outPath = writePim(pim);
  process.stdout.write(`${pimSummary(pim)}written to ${outPath}\n`);
  return 0;
}

if (require.main === module) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
