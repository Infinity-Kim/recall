'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE = path.join(__dirname, 'fixtures', 'base');

/** Копия фикстуры обучалки во временную папку. */
function tmpLearner(name = 'base') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `recall-app-${name}-`));
  fs.cpSync(path.join(__dirname, 'fixtures', name), dir, { recursive: true });
  return dir;
}

/** Управляемые часы. */
function clock(iso = '2026-12-16T09:00:00') {
  let t = new Date(iso).getTime();
  const now = () => new Date(t);
  now.advance = (ms) => (t += ms);
  now.days = (d) => (t += d * 86400000);
  return now;
}

function rm(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

module.exports = { tmpLearner, clock, rm, BASE };
