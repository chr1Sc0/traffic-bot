// Scope: the fleet's own bucket: the signed policy, heartbeats and reports.
// A minimal S3 client for Linode Object Storage (path-style URLs, AWS Signature Version 4),
// with Node built-ins only, so a machine needs no SDK.
const crypto = require('node:crypto');

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
// RFC 3986 encoding, as Signature Version 4 requires.
const encode = value =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );

/**
 * Sign a request with AWS Signature Version 4 and return its Authorization header.
 * `headers` must hold lowercase names and already include host, x-amz-date and
 * x-amz-content-sha256; all of them are signed.
 */
function authorization({
  method,
  path,
  query = '',
  headers,
  accessKeyId,
  secretAccessKey,
  region,
  service = 's3'
}) {
  const amzDate = headers['x-amz-date'];
  const day = amzDate.slice(0, 8);
  const names = Object.keys(headers).sort();
  const canonical = [
    method,
    path.split('/').map(encode).join('/'),
    query,
    names.map(name => `${name}:${String(headers[name]).trim()}\n`).join(''),
    names.join(';'),
    headers['x-amz-content-sha256']
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  let key = hmac(`AWS4${secretAccessKey}`, day);
  for (const part of [region, service, 'aws4_request']) key = hmac(key, part);
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

/**
 * A client for one bucket. `endpoint` is the cluster URL, such as
 * https://es-mad-1.linodeobjects.com; `region` defaults to its first label.
 */
function createStorage({
  endpoint,
  bucket,
  accessKeyId,
  secretAccessKey,
  region = new URL(endpoint).hostname.split('.')[0],
  fetch: fetchImpl = fetch,
  now = () => new Date(),
  timeoutMs = 20000
}) {
  const base = new URL(endpoint);
  async function request(method, key, body) {
    const path = `/${bucket}/${key}`;
    const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
    const headers = {
      host: base.host,
      'x-amz-date': now()
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, ''),
      'x-amz-content-sha256': sha256(payload)
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    headers.authorization = authorization({
      method,
      path,
      headers: { ...headers },
      accessKeyId,
      secretAccessKey,
      region
    });
    const url = new URL(path.split('/').map(encode).join('/'), base);
    return fetchImpl(url, {
      method,
      headers,
      body: body === undefined ? undefined : payload,
      signal: AbortSignal.timeout(timeoutMs)
    });
  }
  return {
    /** The object's bytes, or null if it does not exist. */
    async get(key) {
      const response = await request('GET', key);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`GET ${key} failed with HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    },
    async put(key, body) {
      const response = await request('PUT', key, body);
      if (!response.ok) throw new Error(`PUT ${key} failed with HTTP ${response.status}`);
    }
  };
}

module.exports = { authorization, createStorage };
