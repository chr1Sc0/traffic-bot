// Scope: creates its own temporary containers/files and an isolated loopback fixture.
// Requires a local Docker daemon and a prebuilt runtime image; never targets external sites.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

const image = process.env.CONTAINER_IMAGE || 'traffic-bot:local';
function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 60000 }).trim();
}

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'traffic-bot-container-'));
  const fixture = `traffic-bot-fixture-${randomUUID()}`;
  const runner = `traffic-bot-run-${randomUUID()}`;
  const created = [];
  try {
    const inputs = path.join(directory, 'inputs');
    const reports = path.join(directory, 'reports');
    await fs.mkdir(inputs);
    await fs.mkdir(reports);
    await fs.writeFile(
      path.join(inputs, 'config.json'),
      JSON.stringify({
        iterations: 0,
        intervalMs: 60000,
        waitTime: 0,
        sessionMode: 'isolated'
      })
    );
    await fs.writeFile(
      path.join(inputs, 'data.json'),
      JSON.stringify({
        urls: [
          {
            url: 'http://127.0.0.1:8080/ready?token=fixture-secret',
            expect: { status: 200, selector: '#ready' }
          }
        ]
      })
    );
    const server = `require('node:http').createServer((request, response) => {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><p id="ready">Container fixture</p>');
    }).listen(8080, '127.0.0.1');`;
    docker(
      'run',
      '-d',
      '--name',
      fixture,
      '--network',
      'none',
      '--read-only',
      '--entrypoint',
      'node',
      image,
      '-e',
      server
    );
    created.push(fixture);
    docker(
      'exec',
      fixture,
      'node',
      '-e',
      "fetch('http://127.0.0.1:8080/ready').then(response => { if (!response.ok) process.exitCode = 1; })"
    );
    // Share only the fixture's network namespace; neither container has external networking.
    // Match the host UID so a bind-mounted owner-only report remains readable by the test.
    const uid = process.getuid?.() ?? 1000;
    const gid = process.getgid?.() ?? 1000;
    docker(
      'run',
      '-d',
      '--name',
      runner,
      '--network',
      `container:${fixture}`,
      '--user',
      `${uid}:${gid}`,
      '--cap-add',
      'SYS_ADMIN',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,size=1g',
      '--shm-size',
      '1g',
      '--mount',
      `type=bind,source=${inputs},target=/config,readonly`,
      '--mount',
      `type=bind,source=${reports},target=/reports`,
      image,
      '--config',
      '/config/config.json',
      '--urls-file',
      '/config/data.json',
      '--report',
      '/reports/run.json'
    );
    created.push(runner);
    let checkpoint;
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      try {
        checkpoint = JSON.parse(await fs.readFile(path.join(reports, 'run.json'), 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (checkpoint?.summary.succeeded >= 1) break;
      if (docker('inspect', '--format', '{{.State.Running}}', runner) !== 'true') {
        throw new Error(`Container exited before its checkpoint: ${docker('logs', runner)}`);
      }
      await sleep(100);
    }
    assert.equal(checkpoint?.summary.succeeded, 1, docker('logs', runner));
    assert.equal(checkpoint.status, 'running');
    docker('stop', '--time', '45', runner);
    assert.equal(docker('inspect', '--format', '{{.State.ExitCode}}', runner), '143');
    const report = JSON.parse(await fs.readFile(path.join(reports, 'run.json'), 'utf8'));
    assert.equal(report.status, 'interrupted');
    assert.equal(report.summary.criteriaSatisfied, 1);
    assert.equal(report.settings.sandbox, true);
    assert.equal(report.settings.sessionMode, 'isolated');
    assert.ok(!JSON.stringify(report).includes('fixture-secret'));
    assert.deepEqual(await fs.readdir(reports), ['run.json']);
    const user = docker('image', 'inspect', '--format', '{{.Config.User}}', image);
    assert.equal(user, '1000:1000');
    const expected = `v${(await fs.readFile(path.join(__dirname, '..', '.node-version'), 'utf8')).trim()}`;
    assert.equal(
      docker('run', '--rm', '--network', 'none', '--entrypoint', 'node', image, '--version'),
      expected
    );
    console.log(
      'PASS: non-root runtime, mounted inputs, persisted/redacted report, isolated Chrome, and Docker-stop shutdown.'
    );
  } finally {
    for (const name of created.reverse()) {
      try {
        docker('stop', '--time', '5', name);
      } catch {
        /* It may already be stopped. */
      }
      docker('rm', name);
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
