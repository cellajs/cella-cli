// review:unreviewed

import { describe, expect, it } from 'vitest';
import { requireOwnPage } from './plugin';

describe('requireOwnPage', () => {
  const ownPage = { host: 'localhost:3000', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

  it.each([
    ['another site', { ...ownPage, 'sec-fetch-site': 'cross-site' }, '127.0.0.1', 'from the app itself'],
    ['a plain form post', { ...ownPage, 'content-type': 'text/plain' }, '127.0.0.1', 'from the app itself'],
    ['a script on the network that sends the headers of the page', ownPage, '192.168.1.20', 'on the machine that runs'],
    ['a tunnel that passes the headers of the page on', { ...ownPage, host: 'abc.trycloudflare.com' }, '127.0.0.1', 'not through a tunnel'],
    ['a proxy on this machine', { ...ownPage, 'x-forwarded-for': '203.0.113.9' }, '127.0.0.1', 'not through a tunnel'],
  ])('rejects %s', (_name, headers, remoteAddress, message) => {
    expect(() => requireOwnPage({ headers, socket: { remoteAddress } })).toThrow(message);
  });

  it.each(['127.0.0.1', '::1', '::ffff:127.0.0.1'])('takes the page at %s', (remoteAddress) => {
    expect(() => requireOwnPage({ headers: ownPage, socket: { remoteAddress } })).not.toThrow();
  });

  it.each(['127.0.0.1:3000', '[::1]:3000', 'app.localhost:3000'])('takes the page open at %s', (host) => {
    expect(() => requireOwnPage({ headers: { ...ownPage, host }, socket: { remoteAddress: '127.0.0.1' } })).not.toThrow();
  });
});
