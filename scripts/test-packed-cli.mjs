import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run with npm run test:packed');
const work = mkdtempSync(join(tmpdir(), 'packed cli '));

function run(cwd, ...args) {
  return execFileSync(process.execPath, [npm, '--silent', ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

try {
  const repository = join(work, 'example repo');
  execFileSync('git', ['init', '--quiet', repository]);
  const archive = run(process.cwd(), 'pack', '--ignore-scripts', '--pack-destination', work);
  const prior = join(work, 'prior');
  mkdirSync(prior);
  const stub = '0.0.0-upgrade-fixture';
  writeFileSync(join(prior, 'package.json'), JSON.stringify({
    name: manifest.name, version: stub, bin: { [manifest.name]: 'old.js' },
  }));
  writeFileSync(join(prior, 'old.js'), `#!/usr/bin/env node\nconsole.log('${stub}');\n`, { mode: 0o755 });
  const oldArchive = run(prior, 'pack', '--ignore-scripts', '--pack-destination', work);
  for (const scenario of ['fresh', 'upgrade']) {
    const target = join(work, scenario);
    mkdirSync(target);
    writeFileSync(join(target, 'package.json'), JSON.stringify({
      private: true, scripts: { installed: manifest.name },
    }));
    function install(file, expected) {
      run(target, 'install', '--no-audit', '--no-fund', '--ignore-scripts', join(work, file));
      assert.equal(run(target, 'run', 'installed', '--', '--version'), expected);
    }
    if (scenario === 'upgrade') install(oldArchive, stub);
    install(archive, manifest.version);
    assert.equal(existsSync(join(target, 'node_modules', manifest.name, 'old.js')), false);
    assert.match(run(target, 'run', 'installed', '--', '--help'), /Usage:/);
    run(target, 'run', 'installed', '--', '--ndjson', 'review', 'worktrees', '--root', repository);
    console.log(`${scenario}: installed CLI ${manifest.version} passed`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
