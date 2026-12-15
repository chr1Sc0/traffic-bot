// Scope: static checks of the Dockerfile and .dockerignore; no image is built.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');

const root = path.join(__dirname, '..');
const posix = file => path.relative(root, file).split(path.sep).join('/');
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');

/** Every repository file index.js loads through relative require() calls, transitively. */
function runtimeModules() {
  const found = new Set();
  const pending = [path.join(root, 'index.js')];
  while (pending.length) {
    const file = pending.pop();
    if (found.has(file)) continue;
    found.add(file);
    if (!file.endsWith('.js')) continue;
    const resolve = createRequire(file).resolve;
    for (const [, specifier] of fs
      .readFileSync(file, 'utf8')
      .matchAll(/require\(\s*['"](\.{1,2}\/[^'"]*)['"]\s*\)/g))
      pending.push(resolve(specifier));
  }
  return [...found].map(posix).sort();
}

function globRegExp(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith('**/', i)) {
      source += '(?:.*/)?';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      source += '.*';
      i += 1;
    } else if (pattern[i] === '*') source += '[^/]*';
    else if (pattern[i] === '?') source += '[^/]';
    else source += pattern[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** .dockerignore semantics: the last pattern matching the path or a parent decides. */
function inBuildContext(file) {
  let included = true;
  for (let line of read('.dockerignore').split('\n')) {
    line = line.trim();
    if (!line || line.startsWith('#')) continue;
    const negated = line.startsWith('!');
    const pattern = globRegExp(line.slice(negated ? 1 : 0).replace(/\/+$/, ''));
    const parts = file.split('/');
    if (parts.some((part, i) => pattern.test(parts.slice(0, i + 1).join('/')))) included = negated;
  }
  return included;
}

function filesUnder(directory) {
  return fs
    .readdirSync(path.join(root, directory), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => posix(path.join(entry.parentPath, entry.name)));
}

/** Image paths (relative to WORKDIR) that the runtime stage's COPY instructions create. */
function imageFiles() {
  const dockerfile = read('Dockerfile').replace(/\\\n/g, ' ');
  const base = dockerfile.slice(0, dockerfile.indexOf('\nFROM base AS'));
  const files = new Set();
  for (const line of base.split('\n')) {
    const words = line.trim().split(/\s+/);
    if (words[0] !== 'COPY' || words.some(word => word.startsWith('--from'))) continue;
    const sources = words.slice(1).filter(word => !word.startsWith('--'));
    const target = sources.pop().replace(/^\.\/?/, '');
    for (const source of sources) {
      const directory = source.endsWith('/');
      const copied = directory ? filesUnder(source) : [source];
      for (const file of copied.filter(inBuildContext)) {
        const name = directory ? file.slice(source.length) : path.posix.basename(file);
        files.add(path.posix.join(target, name));
      }
    }
  }
  return files;
}

test('every module index.js loads is in the build context and copied into the image', () => {
  const modules = runtimeModules();
  assert.ok(modules.includes('core/runner.js'));
  assert.ok(modules.includes('adapters/browser.js'));
  const image = imageFiles();
  const missing = modules.filter(file => !image.has(file));
  assert.deepEqual(missing, [], `not copied by the Dockerfile runtime stage: ${missing}`);
});

test('the build context excludes customer files, secrets, reports, and host modules', () => {
  for (const file of [
    'config.json',
    'data.json',
    'config.local.json',
    '.env',
    'reports/run.json',
    'node_modules/puppeteer/package.json',
    'config/customer.json',
    'core/notes.txt'
  ])
    assert.equal(inBuildContext(file), false, file);
  const image = imageFiles();
  assert.ok(![...image].some(file => file.startsWith('test/') || file.startsWith('integration/')));
});
