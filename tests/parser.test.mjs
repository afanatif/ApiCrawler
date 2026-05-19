import { describe, it, expect } from 'vitest';
import { parseSpec, extractServers } from '../src/parser.mjs';

const oas3Yaml = `
openapi: 3.0.0
info:
  title: Test API
  version: 1.2.3
  description: hello
servers:
  - url: https://api.example.com/v1
  - url: https://staging.example.com/v1
tags:
  - name: pets
  - name: store
paths:
  /pets:
    get: { summary: list }
  /pets/{id}:
    get: { summary: get }
`;

const oas2Json = JSON.stringify({
  swagger: '2.0',
  info: { title: 'Legacy', version: '0.9.0' },
  host: 'legacy.example.com',
  basePath: '/api',
  schemes: ['https'],
  paths: { '/a': {}, '/b': {}, '/c': {} },
});

describe('parseSpec', () => {
  it('extracts fields from OAS 3.x YAML', async () => {
    const parsed = await parseSpec(oas3Yaml, 'https://example.com/openapi.yaml');
    expect(parsed).not.toBeNull();
    expect(parsed.title).toBe('Test API');
    expect(parsed.oas_version).toBe('3.0.0');
    expect(parsed.spec_version).toBe('1.2.3');
    expect(parsed.paths_count).toBe(2);
    expect(parsed.paths).toEqual(['/pets', '/pets/{id}']);
    expect(parsed.tags).toEqual(['pets', 'store']);
    expect(parsed.servers).toEqual([
      'https://api.example.com/v1',
      'https://staging.example.com/v1',
    ]);
  });

  it('handles OAS 2.x (swagger) JSON', async () => {
    const parsed = await parseSpec(oas2Json, 'https://example.com/swagger.json');
    expect(parsed).not.toBeNull();
    expect(parsed.oas_version).toBe('2.0');
    expect(parsed.title).toBe('Legacy');
    expect(parsed.paths_count).toBe(3);
    expect(parsed.servers).toEqual(['https://legacy.example.com/api']);
  });

  it('returns null and does not throw on invalid YAML', async () => {
    const bad = 'openapi: 3.0.0\ninfo:\n  title: [unclosed';
    const parsed = await parseSpec(bad, 'https://example.com/bad.yaml');
    expect(parsed).toBeNull();
  });

  it('paths_count is 0 when spec has no paths key', async () => {
    const yaml = 'openapi: 3.0.0\ninfo:\n  title: Empty\n  version: 1.0.0\n';
    const parsed = await parseSpec(yaml, 'https://example.com/empty.yaml');
    expect(parsed).not.toBeNull();
    expect(parsed.paths_count).toBe(0);
    expect(parsed.paths).toEqual([]);
  });
});

describe('extractServers', () => {
  it('returns server URLs for OAS 3.x', () => {
    expect(
      extractServers({ servers: [{ url: 'https://a' }, { url: 'https://b' }] })
    ).toEqual(['https://a', 'https://b']);
  });

  it('returns combined host/basePath for OAS 2.x', () => {
    expect(
      extractServers({ host: 'api.example.com', basePath: '/v1', schemes: ['https'] })
    ).toEqual(['https://api.example.com/v1']);
  });

  it('falls back to https when schemes missing for OAS 2.x', () => {
    expect(extractServers({ host: 'h.example.com' })).toEqual(['https://h.example.com']);
  });

  it('returns [] when neither servers nor host present', () => {
    expect(extractServers({})).toEqual([]);
  });
});
