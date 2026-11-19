'use strict';

function createPim(sectionTemplates, { schemaVersion = 1, strict = true } = {}) {
  const pim = { meta: { schemaVersion } };
  for (const template of sectionTemplates) {
    for (const [key, value] of Object.entries(template)) {
      const current = pim[key];
      if (current === undefined) pim[key] = structuredClone(value);
      else if (Array.isArray(value) && Array.isArray(current)) current.push(...value);
      else if (typeof value === 'object' && value !== null && typeof current === 'object' && current !== null) {
        Object.assign(current, value);
      } else {
        pim[key] = value;
      }
    }
  }
  const fail = (message) => {
    if (strict) throw new Error(message);
    console.warn(`PIM warning: ${message}`);
  };
  return { pim, fail };
}

module.exports = { createPim };
