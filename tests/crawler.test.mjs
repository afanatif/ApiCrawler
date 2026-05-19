import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  buildRawUrl,
  buildIdFromRawUrl,
  isLikelySpecPath,
  retryWithBackoff,
  fetchRawSpec,
  searchGitHub,
} from '../src/crawler.mjs';

describe('buildRawUrl', () => {
  it('converts a github.com blob URL to a raw.githubusercontent.com URL', () => {
    const blob = 'https://github.com/foo/bar/blob/main/openapi.yaml';
    expect(buildRawUrl(blob)).toBe('https://raw.githubusercontent.com/foo/bar/main/openapi.yaml');
  });

  it('preserves nested paths and arbitrary branches', () => {
    const blob = 'https://github.com/foo/bar/blob/release/v2/spec/v1/openapi.yaml';
    expect(buildRawUrl(blob)).toBe(
      'https://raw.githubusercontent.com/foo/bar/release/v2/spec/v1/openapi.yaml'
    );
  });

  it('returns raw URLs unchanged', () => {
    const raw = 'https://raw.githubusercontent.com/foo/bar/main/openapi.yaml';
    expect(buildRawUrl(raw)).toBe(raw);
  });
});

describe('isLikelySpecPath', () => {
  it('accepts only .yaml/.yml/.json', () => {
    expect(isLikelySpecPath('openapi.yaml')).toBe(true);
    expect(isLikelySpecPath('openapi.yml')).toBe(true);
    expect(isLikelySpecPath('swagger.json')).toBe(true);
    expect(isLikelySpecPath('openapi.yaml.tpl')).toBe(false);
    expect(isLikelySpecPath('openapi.yaml.bak')).toBe(false);
    expect(isLikelySpecPath('openapi.yaml.mdx')).toBe(false);
  });
});

describe('buildIdFromRawUrl', () => {
  it('produces deterministic github: ids', () => {
    expect(
      buildIdFromRawUrl('https://raw.githubusercontent.com/foo/bar/main/spec/openapi.yaml')
    ).toBe('github:foo/bar/openapi.yaml');
  });
});

describe('retryWithBackoff', () => {
  it('retries the correct number of times and resolves', async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls += 1;
      if (calls < 3) throw new Error('boom');
      return 'ok';
    });
    const result = await retryWithBackoff(fn, 3, 1);
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('throws after max retries', async () => {
    const fn = vi.fn(async () => {
      throw new Error('always-fails');
    });
    await expect(retryWithBackoff(fn, 2, 1)).rejects.toThrow('always-fails');
    // retries=2 -> attempts: 0,1,2 => 3 total
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('fetchRawSpec', () => {
  const origFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("returns 'not_modified' when server returns 304", async () => {
    globalThis.fetch = vi.fn(async () => ({
      status: 304,
      ok: false,
      headers: { get: () => null },
      text: async () => '',
    }));
    const res = await fetchRawSpec('https://example.com/spec.yaml', {
      'https://example.com/spec.yaml': { etag: 'W/"abc"' },
    });
    expect(res.status).toBe('not_modified');
  });

  it('returns ok payload with content and headers on 200', async () => {
    globalThis.fetch = vi.fn(async () => ({
      status: 200,
      ok: true,
      headers: {
        get: (k) =>
          ({
            etag: 'W/"xyz"',
            'last-modified': 'Wed, 21 Oct 2025 07:28:00 GMT',
          }[k.toLowerCase()] || null),
      },
      text: async () => 'openapi: 3.0.0',
    }));
    const res = await fetchRawSpec('https://example.com/spec.yaml', {});
    expect(res.status).toBe('ok');
    expect(res.content).toContain('openapi');
    expect(res.etag).toBe('W/"xyz"');
    expect(res.lastModified).toBeTruthy();
  });

  it('throws with status on error responses', async () => {
    globalThis.fetch = vi.fn(async () => ({
      status: 500,
      ok: false,
      headers: { get: () => null },
      text: async () => '',
    }));
    await expect(fetchRawSpec('https://example.com/x', {})).rejects.toThrow(/500/);
  });
});

describe('searchGitHub', () => {
  const origFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        total_count: 1,
        items: [
          {
            path: 'openapi.yaml',
            html_url: 'https://github.com/foo/bar/blob/main/openapi.yaml',
            repository: { full_name: 'foo/bar', default_branch: 'main' },
          },
        ],
      }),
    }));
  });
  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('returns correctly shaped { id, source_url, repo } objects', async () => {
    const results = await searchGitHub('filename:openapi.yaml', 1, { maxResults: 5 });
    expect(results.length).toBe(1);
    expect(results[0]).toMatchObject({
      id: 'github:foo/bar/openapi.yaml',
      source_url: 'https://raw.githubusercontent.com/foo/bar/main/openapi.yaml',
      repo: 'foo/bar',
    });
  });

  it('filters out non-spec extensions from GitHub results', async () => {
    globalThis.fetch = vi.fn(async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      json: async () => ({
        total_count: 2,
        items: [
          {
            path: 'openapi.yaml.tpl',
            html_url: 'https://github.com/foo/bar/blob/main/openapi.yaml.tpl',
            repository: { full_name: 'foo/bar', default_branch: 'main' },
          },
          {
            path: 'openapi.yaml',
            html_url: 'https://github.com/foo/bar/blob/main/openapi.yaml',
            repository: { full_name: 'foo/bar', default_branch: 'main' },
          },
        ],
      }),
    }));

    const results = await searchGitHub('filename:openapi.yaml', 1, { maxResults: 5 });
    expect(results).toHaveLength(1);
    expect(results[0].source_url).toBe('https://raw.githubusercontent.com/foo/bar/main/openapi.yaml');
  });
});
