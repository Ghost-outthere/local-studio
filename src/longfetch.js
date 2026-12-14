// fetch() gives up if a server sends nothing for 5 minutes. A big model running on the CPU can easily take longer than
// that before its first word, so chat requests go through Node's http instead, which waits until the user presses Stop.
const http = require('http');
const https = require('https');
const { Readable } = require('stream');

module.exports = function longFetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.request(url, { method, headers: { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) }, signal }, (res) => {
      resolve(new Response(Readable.toWeb(res), { status: res.statusCode }));
    });
    // same shape as a fetch() failure, so callers report it the same way
    req.on('error', (e) => reject(signal?.aborted ? e : Object.assign(new TypeError('fetch failed'), { cause: e })));
    req.end(body);
  });
};
