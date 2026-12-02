'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const { createFixtureServer } = require('./fixture-server');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'b2s-runs', 'cli-smoke');

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd: ROOT, ...options });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function main() {
  fs.rmSync(OUT, { recursive: true, force: true });
  const fixture = await createFixtureServer();
  try {
    const stopFile = path.join(OUT, 'stop');
    fs.mkdirSync(OUT, { recursive: true });
    const recordPromise = run(process.execPath, [
      'scripts/browse2script.js', 'record',
      '--out', OUT,
      '--headless',
      '--url', `${fixture.url}/`,
      '--dom-snapshots',
      '--port', '9333',
    ]);
    setTimeout(() => {
      try { fs.writeFileSync(stopFile, 'stop\n'); } catch { /* ignore */ }
    }, 2000);
    const record = await recordPromise;
    assert(record.code === 0, `record exited ${record.code}: ${record.stderr}`);
    assert(fs.existsSync(path.join(OUT, 'session.jsonl')), 'session.jsonl exists');
    assert(fs.existsSync(path.join(OUT, 'run.json')), 'run.json exists');
    assert(fs.existsSync(path.join(OUT, 'ready.json')), 'ready.json exists');
    assert(fs.existsSync(path.join(OUT, '.gitignore')), 'run .gitignore exists');
    assert(fs.readFileSync(path.join(OUT, '.gitignore'), 'utf8').includes('*'), 'run .gitignore ignores contents');

    const analyze = await run(process.execPath, ['scripts/browse2script.js', 'analyze', '--in', OUT]);
    assert(analyze.code === 0, `analyze exited ${analyze.code}: ${analyze.stderr}`);
    assert(fs.existsSync(path.join(OUT, 'analysis', 'report.md')), 'report exists');
    assert(fs.existsSync(path.join(OUT, 'analysis', 'plan.md')), 'plan exists');
    const inventory = JSON.parse(fs.readFileSync(path.join(OUT, 'analysis', 'inventory.json'), 'utf8'));
    assert(inventory.stats.domSnapshots >= 1, 'DOM snapshot captured');

    const stacks = await run(process.execPath, ['scripts/browse2script.js', 'approaches', '--in', path.join(OUT, 'analysis')]);
    assert(stacks.code === 0, `approaches exited ${stacks.code}`);
    assert(/Recommended for this capture/.test(stacks.stdout), 'approaches recommends an option');

    const setup = await run(process.execPath, ['scripts/browse2script.js', 'setup']);
    assert(setup.code === 0, `setup exited ${setup.code}`);
    assert(/Requirements:/.test(setup.stdout), 'setup prints requirements');

    console.log('CLI PASS');
  } finally {
    await fixture.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
