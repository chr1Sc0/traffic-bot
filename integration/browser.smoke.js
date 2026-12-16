// Scope: real-browser checks against a localhost fixture only. No customer traffic.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const Bot = require('../core/runner');

test(
  'real Chrome: criteria, session isolation, redacted reports, and CLI shutdown',
  { timeout: 90000 },
  async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'traffic-bot-browser-'));
    let onHang;
    const journeyCredential = randomUUID();
    let receivedCredential;
    let loginCookie;
    // Headers seen per path, to check which requests carry the synthetic-traffic marker.
    const seen = [];
    const server = http.createServer((request, response) => {
      const url = new URL(request.url, 'http://localhost');
      if (url.pathname === '/login' && request.method === 'POST') {
        let body = '';
        request.on('data', chunk => {
          body += chunk;
        });
        request.on('end', () => {
          receivedCredential = new URLSearchParams(body).get('password');
          response.writeHead(303, {
            'set-cookie': 'journey=authenticated; Path=/; SameSite=Lax',
            location: '/account'
          });
          response.end();
        });
        return;
      }
      if (url.pathname === '/account') {
        loginCookie = request.headers.cookie;
        response.setHeader('content-type', 'text/html');
        response.end(
          '<!doctype html><p id="account">Signed in</p><a id="details" href="/details">Details</a>'
        );
        return;
      }
      if (url.pathname === '/login') {
        response.setHeader('content-type', 'text/html');
        response.end(
          '<!doctype html><form method="POST" action="/login"><input id="password" name="password" type="password"><button id="submit">Sign in</button></form>'
        );
        return;
      }
      if (url.pathname === '/hang') {
        onHang?.();
        return;
      }
      // Long-held requests: the page never reaches network idle.
      if (url.pathname === '/hold') return;
      if (url.pathname === '/busy') {
        response.setHeader('content-type', 'text/html');
        response.end(`<!doctype html><body><p id="ready">Busy</p><script>
          for (let i = 0; i < 3; i++) fetch('/hold?n=' + i);
        </script></body>`);
        return;
      }
      seen.push({
        path: url.pathname,
        marker: request.headers['x-synthetic-traffic'],
        userAgent: request.headers['user-agent']
      });
      if (url.pathname === '/marked') {
        response.setHeader('content-type', 'text/html');
        response.end(`<!doctype html><body><p id="ready">Marked</p><script>
          fetch('/beacon?marked=1', { method: 'POST' });
        </script></body>`);
        return;
      }
      if (url.pathname === '/offsite') {
        response.writeHead(302, { location: `http://localhost:${server.address().port}/ready` });
        response.end();
        return;
      }
      if (url.pathname === '/beacon') {
        response.writeHead(204);
        response.end();
        return;
      }
      if (url.pathname === '/redirect') {
        response.writeHead(302, { location: '/ready?custom=redirect-secret#fragment-secret' });
        response.end();
        return;
      }
      response.setHeader('content-type', 'text/html');
      if (url.pathname === '/seed') {
        response.setHeader('set-cookie', 'visitor=lab; Path=/; SameSite=Lax');
        response.end(`<!doctype html><body><p id="ready">Ready</p><script>
        localStorage.setItem('visitor', 'lab'); fetch('/beacon?token=beacon-secret');
      </script></body>`);
      } else if (url.pathname === '/inspect') {
        response.end(`<!doctype html><body><p>Visitor state</p><script>
        const returning = document.cookie.includes('visitor=lab') || localStorage.getItem('visitor') === 'lab';
        document.body.id = returning ? 'returning' : 'new';
      </script></body>`);
      } else if (url.pathname === '/lazy') {
        // Infinite-scroll style page: a new block arrives 150 ms after the reader hits the bottom.
        response.end(`<!doctype html><body style="margin:0"><script>
        let count = 0, pending = false;
        const add = () => { const block = document.createElement('div'); block.id = 'block-' + (++count);
          block.style.height = '2000px'; block.textContent = 'Block ' + count; document.body.appendChild(block); };
        add();
        addEventListener('scroll', () => {
          if (pending || count >= 6 || innerHeight + scrollY < document.documentElement.scrollHeight - 10) return;
          pending = true; setTimeout(() => { add(); pending = false; }, 150);
        });
      </script></body>`);
      } else response.end('<!doctype html><body><p id="ready">Ready</p></body>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const config = {
      waitTime: 0,
      criteriaTimeoutMs: 200,
      navigationTimeoutMs: 10000,
      stealth: true
    };
    const seed = {
      url: `${origin}/seed?password=target-secret`,
      expect: {
        status: 200,
        selector: '#ready',
        response: { urlIncludes: '/beacon', status: 204 }
      }
    };
    try {
      await t.test(
        'startup tabs are removed and later visits work with no pages left open',
        async () => {
          for (const sessionMode of ['shared', 'isolated']) {
            const bot = new Bot({
              config: { ...config, sessionMode },
              urls: [`${origin}/ready`, `${origin}/ready`]
            });
            const visit = bot.visit.bind(bot);
            bot.visit = async (...args) => {
              const result = await visit(...args);
              assert.equal(
                (await args[0].pages()).length,
                0,
                `${sessionMode}: unused startup page remained open`
              );
              return result;
            };
            const report = await bot.run();
            assert.equal(report.summary.succeeded, 2);
          }
        }
      );
      await t.test(
        'shared sessions preserve cookies/storage and capture early beacons and redirects',
        async () => {
          const report = await new Bot({
            config,
            urls: [
              seed,
              { url: `${origin}/inspect`, expect: { selector: '#returning' } },
              `${origin}/redirect`
            ]
          }).run();
          assert.equal(report.summary.criteriaSatisfied, 2);
          assert.equal(report.visits[2].outcome, 'navigation_completed');
          assert.equal(report.visits[2].httpStatus, 200);
          assert.match(report.visits[2].finalUrl, /custom=REDACTED#REDACTED/);
          assert.ok(report.runtime.browserVersion.startsWith('Chrome/'));
          for (const secret of [
            'target-secret',
            'beacon-secret',
            'redirect-secret',
            'fragment-secret'
          ]) {
            assert.ok(!JSON.stringify(report).includes(secret));
          }
        }
      );
      await t.test(
        'isolated visits do not inherit cookies or local storage, with stealth enabled',
        async () => {
          const report = await new Bot({
            config: { ...config, sessionMode: 'isolated' },
            urls: [seed, { url: `${origin}/inspect`, expect: { selector: '#new' } }]
          }).run();
          assert.equal(report.summary.criteriaSatisfied, 2);
          assert.equal(report.summary.failed, 0);
        }
      );
      await t.test('a page that never goes idle still completes after load', async () => {
        const report = await new Bot({
          config: { ...config, networkIdleTimeoutMs: 300 },
          urls: [{ url: `${origin}/busy`, expect: { selector: '#ready' } }]
        }).run();
        assert.equal(
          report.visits[0].outcome,
          'criteria_satisfied',
          JSON.stringify(report.visits[0])
        );
        assert.equal(report.visits[0].networkIdle, false);
      });
      await t.test(
        'stepped scrolling waits for lazy content until the page stops growing',
        async () => {
          const report = await new Bot({
            config: { ...config, scrollPauseMs: 400 },
            urls: [{ url: `${origin}/lazy`, expect: { selector: '#block-6' } }]
          }).run();
          assert.equal(
            report.visits[0].outcome,
            'criteria_satisfied',
            JSON.stringify(report.visits[0])
          );
          assert.equal(report.visits[0].scroll.reachedEnd, true);
          assert.ok(report.visits[0].scroll.steps > 6);
        }
      );
      await t.test(
        'visible selector and response timeouts are recorded while later visits continue',
        async () => {
          const report = await new Bot({
            config: { ...config, continueOnError: true },
            urls: [
              {
                url: `${origin}/ready`,
                expect: { selector: '#missing', response: { urlIncludes: '/never' } }
              },
              `${origin}/ready`
            ]
          }).run();
          assert.equal(report.summary.failed, 1);
          assert.equal(report.summary.succeeded, 1);
          assert.equal(report.visits[0].outcome, 'criteria_timeout');
          assert.ok(report.visits[0].criteria.every(check => check.outcome === 'timed_out'));
        }
      );
      await t.test(
        'guardrails mark page navigations, leave subresources alone, and block other hosts',
        async () => {
          seen.length = 0;
          const guarded = {
            ...config,
            sessionMode: 'isolated',
            continueOnError: true,
            allowedHosts: ['127.0.0.1'],
            markerHeader: 'X-Synthetic-Traffic: traffic-bot; region=test',
            userAgentSuffix: 'TrafficBot/test'
          };
          const report = await new Bot({
            config: guarded,
            urls: [
              {
                url: `${origin}/marked`,
                expect: { response: { urlIncludes: '/beacon', status: 204 } }
              },
              `${origin}/offsite`
            ]
          }).run();
          const page = seen.find(entry => entry.path === '/marked');
          assert.equal(page.marker, `traffic-bot; region=test; run=${report.runId}`);
          assert.match(page.userAgent, / TrafficBot\/test$/);
          assert.doesNotMatch(page.userAgent, /HeadlessChrome/);
          const beacon = seen.find(entry => entry.path === '/beacon');
          assert.equal(beacon.marker, undefined);
          assert.doesNotMatch(beacon.userAgent, /TrafficBot/);
          assert.equal(report.visits[0].outcome, 'criteria_satisfied');
          assert.equal(report.visits[1].error.category, 'host_not_allowed');
          // The redirect target on another host was never requested.
          assert.equal(seen.filter(entry => entry.path === '/ready').length, 0);
        }
      );
      await t.test(
        'multi-page login journey uses environment inputs, retains authentication, and redacts step evidence',
        async () => {
          const report = await new Bot({
            config: { ...config, sessionMode: 'isolated' },
            env: { LAB_JOURNEY_PASSWORD: journeyCredential },
            urls: [
              {
                name: 'Login and browse',
                url: `${origin}/login`,
                steps: [
                  { action: 'fill', selector: '#password', value: { env: 'LAB_JOURNEY_PASSWORD' } },
                  { action: 'click', selector: '#submit', waitForNavigation: true },
                  { action: 'wait', selector: '#account' },
                  { action: 'click', selector: '#details', waitForNavigation: true },
                  { action: 'navigate', url: '/ready' },
                  { action: 'scroll', delayMs: 10, maxScrolls: 2 }
                ],
                expect: { status: 200, selector: '#ready' }
              }
            ]
          }).run();
          assert.equal(receivedCredential, journeyCredential);
          assert.ok(loginCookie.includes('journey=authenticated'));
          assert.equal(report.summary.criteriaSatisfied, 1);
          assert.equal(report.summary.navigationCompleted, 4);
          assert.equal(report.visits[0].steps.length, 6);
          assert.ok(report.visits[0].steps.every(step => step.outcome === 'passed'));
          assert.ok(!JSON.stringify(report).includes(journeyCredential));
        }
      );

      const configFile = path.join(directory, 'config.json');
      const urlsFile = path.join(directory, 'urls.json');
      const reportFile = path.join(directory, 'report.json');
      await fs.writeFile(configFile, JSON.stringify({ ...config, urlsFile, reportFile }));
      async function cli(urls, signal) {
        await fs.writeFile(urlsFile, JSON.stringify({ urls }));
        const child = spawn(
          process.execPath,
          [path.join(__dirname, '..', 'index.js'), '--config', configFile],
          { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }
        );
        let output = '';
        child.stdout.on('data', chunk => {
          output += chunk;
        });
        child.stderr.on('data', chunk => {
          output += chunk;
        });
        onHang = () => {
          if (signal) child.kill(signal);
        };
        const deadline = setTimeout(() => child.kill('SIGTERM'), 20000);
        try {
          const code = await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('exit', resolve);
          });
          return { code, output, report: JSON.parse(await fs.readFile(reportFile, 'utf8')) };
        } finally {
          clearTimeout(deadline);
          onHang = undefined;
        }
      }
      await t.test(
        'CLI duration limit stops a partial journey with exit 0 and a persisted report',
        async () => {
          await fs.writeFile(
            configFile,
            JSON.stringify({ ...config, urlsFile, reportFile, durationMs: 5000 })
          );
          const result = await cli([
            { url: `${origin}/ready`, steps: [{ action: 'wait', ms: 60000 }] }
          ]);
          assert.equal(result.code, 0, result.output);
          assert.equal(result.report.status, 'completed');
          assert.equal(result.report.summary.durationReached, true);
          assert.equal(result.report.schedule.stopReason, 'duration_elapsed');
          assert.equal(result.report.visits[0].outcome, 'duration_limit');
          assert.equal(result.report.visits[0].steps[0].outcome, 'stopped');
          await fs.writeFile(configFile, JSON.stringify({ ...config, urlsFile, reportFile }));
        }
      );
      await t.test('CLI status mismatch exits 1 and saves final partial evidence', async () => {
        const result = await cli([
          { url: `${origin}/ready?token=cli-secret`, expect: { status: 403 } }
        ]);
        assert.equal(result.code, 1, result.output);
        assert.equal(result.report.status, 'failed');
        assert.equal(result.report.visits[0].outcome, 'criteria_failed');
        assert.ok(!result.output.includes('cli-secret'));
      });
      await t.test(
        'SIGTERM during navigation exits 143 and saves an interrupted visit',
        async () => {
          const result = await cli([`${origin}/hang`], 'SIGTERM');
          assert.equal(result.code, 143, result.output);
          assert.equal(result.report.status, 'interrupted', JSON.stringify(result.report.errors));
          assert.equal(result.report.visits[0].outcome, 'interrupted');
        }
      );
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
);
