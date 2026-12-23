#!/usr/bin/env node
// Downloads Buddy's hearing model (shared/hearing-model.js) the way the app does, into the folder given, and prints the
// folder that holds its files. CI uses it to run the real wake test on Windows:
//   node tools/get-hearing-model.js <folder>
const path = require('node:path');
const { createHearingModel } = require('../src/main/hearing-model');

const dir = path.resolve(process.argv[2] || 'hearing-model');
const model = createHearingModel({ dir, env: {} });
model.ensure().then(() => {
  process.stdout.write(`${path.dirname(model.paths().encoder)}\n`);
}, (err) => {
  console.error(`The hearing model could not be downloaded: ${err.message}`);
  process.exit(1);
});
