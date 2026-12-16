// Scope: request signing against the published AWS example; a fake fetch only.
const test = require('node:test');
const assert = require('node:assert/strict');
const { authorization, createStorage } = require('../storage');

test('signatures match the AWS Signature Version 4 example for GET Object', () => {
  const header = authorization({
    method: 'GET',
    path: '/test.txt',
    headers: {
      host: 'examplebucket.s3.amazonaws.com',
      range: 'bytes=0-9',
      'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      'x-amz-date': '20130524T000000Z'
    },
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1'
  });
  assert.equal(
    header,
    'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, ' +
      'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, ' +
      'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
  );
});

test('the client uses path-style URLs, signs requests, and maps 404 to null', async () => {
  const calls = [];
  const responses = [
    new Response(null, { status: 404 }),
    new Response('{"a":1}'),
    new Response(null, { status: 200 }),
    new Response(null, { status: 403 })
  ];
  const storage = createStorage({
    endpoint: 'https://es-mad-1.linodeobjects.com',
    bucket: 'fleet',
    accessKeyId: 'id',
    secretAccessKey: 'secret',
    now: () => new Date('2027-01-15T12:00:00Z'),
    fetch: async (url, options) => {
      calls.push({ url: String(url), ...options });
      return responses.shift();
    }
  });
  assert.equal(await storage.get('policy/policy.signed.json'), null);
  assert.equal((await storage.get('policy/policy.signed.json')).toString(), '{"a":1}');
  await storage.put('heartbeats/es-mad.json', '{}');
  await assert.rejects(storage.put('policy/x', '{}'), /HTTP 403/);
  assert.equal(calls[0].url, 'https://es-mad-1.linodeobjects.com/fleet/policy/policy.signed.json');
  assert.match(
    calls[0].headers.authorization,
    /Credential=id\/20270115\/es-mad-1\/s3\/aws4_request/
  );
  assert.equal(calls[0].headers['x-amz-date'], '20270115T120000Z');
  assert.equal(calls[2].method, 'PUT');
  assert.equal(calls[2].headers['content-type'], 'application/json');
});
