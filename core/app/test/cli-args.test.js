'use strict';
// bin/recall.js: --key=value в разборе аргументов, служебные скиллы _* не зеркалятся в .agents/skills.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const lib = require('../../../bin/recall.js');

test('parseArgs: --key=value и --key value дают одно и то же', () => {
  assert.deepEqual(lib.parseArgs(['serve', '--port=4481', '--dir=/tmp/x']), { _: ['serve'], port: '4481', dir: '/tmp/x' });
  assert.deepEqual(lib.parseArgs(['serve', '--port', '4481', '--dir', '/tmp/x']), { _: ['serve'], port: '4481', dir: '/tmp/x' });
  assert.deepEqual(lib.parseArgs(['--domain=A=B', '--dry-run']), { _: [], domain: 'A=B', 'dry-run': true });
  assert.deepEqual(lib.parseArgs(['--empty=']), { _: [], empty: '' });
});

test('expectedSkillMirror: скиллы с именем на _ не зеркалятся', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recall-mirror-'));
  try {
    for (const name of ['quiz', '_template']) {
      fs.mkdirSync(path.join(dir, '.claude', 'skills', name), { recursive: true });
      fs.writeFileSync(path.join(dir, '.claude', 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: d\n---\nтекст\n`);
    }
    const skills = new Set([...lib.expectedSkillMirror(dir).keys()].map((k) => k.split('/')[0]));
    assert.deepEqual([...skills], ['quiz']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
