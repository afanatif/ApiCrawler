import yaml from 'js-yaml';
import SwaggerParser from '@apidevtools/swagger-parser';
import logger from './logger.mjs';

/**
 * Extract server URLs from either OAS 2.x or OAS 3.x spec objects.
 */
export function extractServers(spec) {
  if (!spec || typeof spec !== 'object') return [];
  // OAS 3.x
  if (Array.isArray(spec.servers)) {
    return spec.servers.map((s) => s?.url).filter(Boolean);
  }
  // OAS 2.x (Swagger)
  if (spec.host) {
    const scheme = (Array.isArray(spec.schemes) && spec.schemes[0]) || 'https';
    return [`${scheme}://${spec.host}${spec.basePath || ''}`];
  }
  return [];
}

function detectFormat(sourceUrl) {
  if (!sourceUrl) return 'json';
  const lower = sourceUrl.toLowerCase().split('?')[0];
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  return 'json';
}

/**
 * Parse the raw content of a spec and extract summary fields.
 * Returns null on parse failure (and logs the failure).
 */
export async function parseSpec(rawContent, sourceUrl) {
  let spec;
  try {
    const fmt = detectFormat(sourceUrl);
    if (fmt === 'yaml') {
      spec = yaml.load(rawContent);
    } else {
      try {
        spec = JSON.parse(rawContent);
      } catch {
        // Fall back to YAML — some "json"-named files are actually YAML
        spec = yaml.load(rawContent);
      }
    }
    if (!spec || typeof spec !== 'object') {
      throw new Error('Parsed spec is not an object');
    }
  } catch (err) {
    logger.warn({ event: 'spec_parse_failed', source_url: sourceUrl, error: err.message });
    return null;
  }

  // Validate (best-effort). Don't discard the spec on validation errors.
  // Avoid stalls on very large specs and bound validation time.
  const VALIDATION_TIMEOUT_MS = 8000;
  const VALIDATION_MAX_BYTES = 1_500_000;
  if (rawContent && rawContent.length <= VALIDATION_MAX_BYTES) {
    try {
      const clone = JSON.parse(JSON.stringify(spec));
      await Promise.race([
        SwaggerParser.validate(clone),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('validation_timeout')), VALIDATION_TIMEOUT_MS)
        ),
      ]);
    } catch (err) {
      logger.warn({
        event: 'spec_parse_validation_warning',
        source_url: sourceUrl,
        error: err.message,
      });
      // Continue: we still extract fields below.
    }
  } else {
    logger.debug({
      event: 'spec_parse_validation_skipped',
      source_url: sourceUrl,
      bytes: rawContent?.length ?? 0,
      reason: 'too_large',
    });
  }

  try {
    const pathsObj = spec.paths && typeof spec.paths === 'object' ? spec.paths : {};
    const paths = Object.keys(pathsObj);
    const out = {
      title: (spec.info && spec.info.title) || 'Unknown',
      description: (spec.info && spec.info.description) || '',
      oas_version: spec.openapi || spec.swagger || 'unknown',
      spec_version: (spec.info && spec.info.version) || 'unknown',
      paths_count: paths.length,
      paths,
      tags: Array.isArray(spec.tags) ? spec.tags.map((t) => t?.name).filter(Boolean) : [],
      servers: extractServers(spec),
    };
    logger.debug({
      event: 'spec_parse_success',
      source_url: sourceUrl,
      title: out.title,
      oas_version: out.oas_version,
      paths_count: out.paths_count,
    });
    return out;
  } catch (err) {
    logger.warn({ event: 'spec_parse_failed', source_url: sourceUrl, error: err.message });
    return null;
  }
}
