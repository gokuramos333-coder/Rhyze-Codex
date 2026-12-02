import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function reviewedHistory() {
  const root = mkdtempSync(join(tmpdir(), 'rhyze-hosted-source-'));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  function commit(message: string) {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
      '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  git('init', '--quiet');
  git('remote', 'add', 'origin', 'https://github.com/gokuramos333-coder/Rhyze-Codex.git');
  const original = commit('Before cutover');
  mkdirSync(join(root, 'scripts/release'), { recursive: true });
  writeFileSync(join(root, 'scripts/release/closed-cutover.json'), JSON.stringify({
    version: 1, phase: 'FINAL', base: original, runtimeFiles: { 'lib/fixture.ts': 'a'.repeat(64) },
  }));
  const base = commit('Reviewed cutover');
  mkdirSync(join(root, 'prisma'), { recursive: true });
  writeFileSync(join(root, 'prisma/schema.prisma'), '// fixture');
  const candidate = commit('New release with schema changes');
  return { root, original, base, candidate, git };
}

function hosted(root: string, args: string[], cwd = root) {
  // Exercise the project's tsx CLI. The app process can only invoke read-only Git
  // operations. Record any attempt to reach the network, launch a build or load
  // a credential from the deliberately absent CLI cache.
  const guard = join(root, '.git', 'offline.cjs');
  writeFileSync(guard, `
    const cp = require('node:child_process');
    const fs = require('node:fs');
    const readDir = fs.readdirSync;
    const exec = cp.execFileSync;
    let attempts = 0;
    function deny() { attempts++; throw Error('SENSITIVE_FIXTURE_VALUE'); }
    cp.execFileSync = function(file, args, options) {
      if (file !== 'git' || !['rev-parse','status','merge-base','remote','diff','ls-tree','show'].includes(args[0])
          || (args[0] === 'remote' && args[1] !== 'get-url')) return deny();
      return exec.call(this, file, args, options);
    };
    cp.spawn = cp.spawnSync = cp.exec = cp.execFile = deny;
    fs.readdirSync = function(path, ...options) {
      if (String(path).endsWith('/.npm/_npx')) return deny();
      return readDir.call(this, path, ...options);
    };
    globalThis.fetch = deny;
    for (const net of ['node:http', 'node:https']) {
      const mod = require(net); mod.request = mod.get = deny;
    }
    require('node:module').syncBuiltinESMExports();
    process.on('exit', () => console.log('SIDE_EFFECT_ATTEMPTS=' + attempts));
  `);
  const result = spawnSync(process.execPath, [
    resolve('node_modules/tsx/dist/cli.mjs'), '--require', guard, resolve('scripts/release/hosted.ts'), ...args,
  ], { cwd, encoding: 'utf8', timeout: 10_000, env: { PATH: process.env.PATH, HOME: root, NODE_ENV: 'test' } });
  expect(result.error).toBeUndefined();
  expect(result.stdout).toContain('SIDE_EFFECT_ATTEMPTS=0');
  expect(result.stderr).not.toContain('SENSITIVE_FIXTURE_VALUE');
  return result;
}

it('reports the inherited FINAL hold and schema scope even from a separate dirty checkout', () => {
  const { root, base, candidate } = reviewedHistory();
  writeFileSync(join(root, 'uncommitted'), 'ignored by source comparison');
  const result = hosted(root, ['--inspect-source', base, candidate], join(root, 'scripts'));
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('inherited FINAL');
  expect(result.stderr).toContain('schema or migration changes');
});

it('reports the same hold in hosted publication before credential discovery', () => {
  const { root, base } = reviewedHistory();
  const result = hosted(root, ['--expected-deploy', 'fixture', '--base-ref', base]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('inherited FINAL');
  expect(result.stderr).not.toContain('release inputs');
});

it('distinguishes the first cutover from a later inherited manifest without running either', () => {
  const { root, original, base } = reviewedHistory();
  const result = hosted(root, ['--inspect-source', original, base]);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Source comparison only');
});

it('rejects invalid source-only arguments without exposing the input', () => {
  const { root, base } = reviewedHistory();
  const result = hosted(root, ['--inspect-source', base, 'SENSITIVE_FIXTURE_VALUE']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('--inspect-source');
});

it('rejects reversed ancestry and annotated tag objects without treating them as a release comparison', () => {
  const { root, base, candidate, git } = reviewedHistory();
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'tag.gpgSign=false', 'tag', '-a', 'release', '-m', 'fixture');
  for (const [from, to] of [[candidate, base], [base, git('rev-parse', 'release')]]) {
    const result = hosted(root, ['--inspect-source', from, to]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Source comparison failed');
  }
});
