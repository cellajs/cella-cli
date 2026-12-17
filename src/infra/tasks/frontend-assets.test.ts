// review:unreviewed

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keptPublishes, publishEntryFiles, uploadFrontendAssets } from './frontend-assets';

/** Objects the bucket already holds (key + ETag), served by the mocked listing. */
let remoteObjects: Array<{ Key: string; ETag?: string }>;
/** PutObject inputs captured per key. */
let puts: Record<string, { CacheControl?: string; ContentType?: string; Metadata?: Record<string, string> }>;

vi.mock('@aws-sdk/client-s3', () => {
  class ListObjectsV2Command {
    constructor(public input: { ContinuationToken?: string }) {}
  }
  class PutObjectCommand {
    constructor(public input: { Key: string; CacheControl?: string; ContentType?: string; Metadata?: Record<string, string> }) {}
  }
  class S3Client {
    async send(cmd: ListObjectsV2Command | PutObjectCommand) {
      if (cmd instanceof ListObjectsV2Command) return { Contents: remoteObjects, IsTruncated: false };
      puts[cmd.input.Key] = { CacheControl: cmd.input.CacheControl, ContentType: cmd.input.ContentType, Metadata: cmd.input.Metadata };
      return {};
    }
  }
  return { S3Client, ListObjectsV2Command, PutObjectCommand };
});

const md5 = (content: string) => createHash('md5').update(Buffer.from(content)).digest('hex');

describe('uploadFrontendAssets', () => {
  let distDir: string;

  const files: Record<string, string> = {
    'assets/app-abc123.js': 'hashed existing',
    'assets/app-def456.js': 'hashed new',
    'static/docs.gen/operations.gen.json': '[{"id":"getMe"}]',
    'static/openapi.json': '{"info":{"version":"v2"}}',
    'favicon.ico': 'icon',
    'index.html': '<html>entry, waits under the release prefix</html>',
    'sw.js': '// entry, waits under the release prefix',
  };

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    distDir = mkdtempSync(join(tmpdir(), 'frontend-assets-'));
    for (const [key, content] of Object.entries(files)) {
      mkdirSync(dirname(join(distDir, key)), { recursive: true });
      writeFileSync(join(distDir, key), content);
    }
    puts = {};
    remoteObjects = [
      { Key: 'assets/app-abc123.js', ETag: `"${md5('hashed existing')}"` },
      // Same key, same content on the remote: ETag matches the local MD5
      { Key: 'static/docs.gen/operations.gen.json', ETag: `"${md5('[{"id":"getMe"}]')}"` },
      // Same key, but the remote holds a previous release's content
      { Key: 'static/openapi.json', ETag: `"${md5('{"info":{"version":"v1"}}')}"` },
      // Entry file published by a previous deploy: irrelevant to the bundle upload
      { Key: 'index.html', ETag: `"${md5('<html>previous</html>')}"` },
    ];
  });

  afterEach(() => {
    rmSync(distDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('skips keys whose ETag is the local MD5, re-uploads changed ones, and puts the entry files under the release prefix', async () => {
    const result = await uploadFrontendAssets({ distDir, bucket: 'b', region: 'r', sha: 'c'.repeat(40) });

    expect(result).toEqual({ uploaded: 3, skipped: 2 });
    const entries = [`releases/${'c'.repeat(40)}/assets.json`, `releases/${'c'.repeat(40)}/index.html`, `releases/${'c'.repeat(40)}/sw.js`];
    expect(Object.keys(puts).sort()).toEqual(['assets/app-def456.js', 'favicon.ico', ...entries, 'static/openapi.json']);
    expect(puts['assets/app-def456.js']?.CacheControl).toBe('public, max-age=31536000, immutable');
    expect(puts['static/openapi.json']?.CacheControl).toBe('public, max-age=3600');
    expect(puts['favicon.ico']?.CacheControl).toBe('public, max-age=3600');
  });

  it("stores index.html's import map hash with it, under the release prefix and once published: the frontend's Caddy adds it to the policy", async () => {
    const map = '{"imports":{"/assets/app-abc123.js":"/assets/app-def456.js"}}';
    writeFileSync(join(distDir, 'index.html'), `<html><head><script type="importmap">${map}</script></head></html>`);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await uploadFrontendAssets({ distDir, bucket: 'b', region: 'r', sha: 'c'.repeat(40) });
    await publishEntryFiles({ distDir, bucket: 'b', region: 'r', sha: 'c'.repeat(40), retentionDays: 14 });

    const metadata = { 'import-map-hash': `'sha256-${createHash('sha256').update(map).digest('base64')}'` };
    expect(puts[`releases/${'c'.repeat(40)}/index.html`]?.Metadata).toEqual(metadata);
    expect(puts['index.html']?.Metadata).toEqual(metadata);
    expect(puts['sw.js']?.Metadata).toEqual({});
  });

  it('re-uploads a hashed asset the bucket holds under other content: its name proves no content', async () => {
    remoteObjects[0] = { Key: 'assets/app-abc123.js', ETag: `"${md5('overwritten with the deploy key')}"` };
    await uploadFrontendAssets({ distDir, bucket: 'b', region: 'r', sha: 'c'.repeat(40) });

    expect(puts['assets/app-abc123.js']?.CacheControl).toBe('public, max-age=31536000, immutable');
  });
});

describe('keptPublishes', () => {
  it('keeps the live release however old, and each release replaced within the retention: a release that served long is never pruned', () => {
    const now = new Date('2026-11-17T12:00:00Z');
    const publishes = [
      { commit: 'live', at: '2026-09-01T00:00:00Z' },
      { commit: 'before', at: '2026-08-01T00:00:00Z' },
    ];
    expect(keptPublishes(publishes, now, 14).map(({ commit }) => commit)).toEqual(['live']);
    const recent = [{ commit: 'new', at: '2026-11-10T00:00:00Z' }, ...publishes];
    expect(keptPublishes(recent, now, 14).map(({ commit }) => commit)).toEqual(['new', 'live']);
  });
});
