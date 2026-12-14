// review status:unreviewed

import { describe, expect, it } from 'vitest';
import { machineRoles } from '../lib/machine-roles';
import { fakeConfig, fakePathPrefixes } from '../tests/helpers/fake-config';
import { type IngressRoute, ingressCaddyfile, ingressRoutes } from './ingress';

describe('ingressRoutes', () => {
  // Under singleVM the host process carries yjs, mcp and oauth, so their prefixes reach the backend container on their own ports.
  it.each([
    [true, ['(default) frontend:80', '/api backend:4000', '/mcp backend:4003', '/oauth backend:4004', '/yjs backend:4002']],
    [false, ['(default) frontend:80', '/api backend:4000', '/mcp mcp:4003', '/oauth oauth:4004', '/yjs yjs:4002']],
  ])('with singleVM %s sends each prefix to its service', (singleVM, expected) => {
    const routes = ingressRoutes(machineRoles(fakeConfig({ singleVM, services: {} })), fakePathPrefixes);
    expect(routes.map((route) => `${route.prefix ?? '(default)'} ${route.upstream}`).sort()).toEqual(expected);
  });
});

describe('ingressCaddyfile', () => {
  it('writes the longest prefix first and the default route last', () => {
    const routes: IngressRoute[] = [
      { upstream: 'frontend:80' },
      { prefix: '/api', upstream: 'backend:4000' },
      { prefix: '/api/admin', upstream: 'admin:4010' },
    ];
    expect(ingressCaddyfile(['www.example.com', 'example.com'], routes)).toMatchInlineSnapshot(`
      "{
      	admin off
      	servers {
      		protocols h1 h2
      	}
      }

      www.example.com, example.com {
      	@api_admin path /api/admin*
      	handle @api_admin {
      		reverse_proxy admin:4010
      	}

      	@api path /api*
      	handle @api {
      		reverse_proxy backend:4000
      	}

      	handle {
      		reverse_proxy frontend:80
      	}
      }
      "
    `);
  });

  it.each<[string, IngressRoute[], RegExp]>([
    [
      'share a prefix',
      [
        { prefix: '/api', upstream: 'a:1' },
        { prefix: '/api', upstream: 'b:2' },
      ],
      /share the prefix \/api/,
    ],
    ['are both the default', [{ upstream: 'a:1' }, { upstream: 'b:2' }], /two routes are the default/],
  ])('refuses two routes that %s', (_, routes, refusal) => {
    expect(() => ingressCaddyfile(['example.com'], routes)).toThrow(refusal);
  });
});
