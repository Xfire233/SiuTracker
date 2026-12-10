import type { RemoteFileMeta } from './types';

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (full, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default: {
        const code = entity.startsWith('#x')
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
      }
    }
  });
}

function matchAllTagBodies(xml: string, localName: string): string[] {
  const re = new RegExp(
    `<(?:[A-Za-z_][\\w.-]*:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${localName}\\s*>`,
    'gi',
  );
  const results: string[] = [];
  let match = re.exec(xml);
  while (match !== null) {
    results.push(match[1]!);
    match = re.exec(xml);
  }
  return results;
}

function matchFirstTagText(xml: string, localName: string): string | null {
  const bodies = matchAllTagBodies(xml, localName);
  if (bodies.length === 0) return null;
  const text = decodeXmlEntities(bodies[0]!.trim());
  return text.length > 0 ? text : null;
}

const COLLECTION_RE = /<(?:[A-Za-z_][\w.-]*:)?collection(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/(?:[A-Za-z_][\w.-]*:)?collection\s*>)/i;
const OK_STATUS_RE = /\b200\b/;

function extractPathname(rawUrlOrHref: string): string {
  const noScheme = rawUrlOrHref.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/]*/, '');
  const pathOnly = noScheme.split(/[?#]/, 1)[0] ?? '/';
  const collapsed = pathOnly.replace(/\/{2,}/g, '/');
  try {
    return decodeURIComponent(collapsed);
  } catch {
    return collapsed;
  }
}

function trimTrailingSlash(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/**
 * Parses an RFC 4918 `207 Multi-Status` XML document and returns direct child entries
 * excluding the requested collection itself. Namespace-prefix agnostic.
 */
export function parsePropfindXml(xml: string, requestUrl: string): RemoteFileMeta[] {
  const basePath = trimTrailingSlash(extractPathname(requestUrl));
  const responses = matchAllTagBodies(xml, 'response');
  const entries: RemoteFileMeta[] = [];

  for (const resp of responses) {
    const rawHref = matchFirstTagText(resp, 'href');
    if (!rawHref) continue;

    const entryPathRaw = extractPathname(rawHref);
    const entryPath = trimTrailingSlash(entryPathRaw);
    if (entryPath === basePath) continue;

    const segments = entryPath.split('/').filter(Boolean);
    const name = segments[segments.length - 1] ?? '';
    if (!name) continue;

    let isCollection = entryPathRaw.endsWith('/');
    let etag: string | null = null;
    let lastModified: string | null = null;
    let contentLength: number | null = null;

    const propstats = matchAllTagBodies(resp, 'propstat');
    for (const ps of propstats) {
      const status = matchFirstTagText(ps, 'status') ?? 'HTTP/1.1 200 OK';
      if (!OK_STATUS_RE.test(status)) continue;
      const props = matchAllTagBodies(ps, 'prop');
      for (const prop of props) {
        const resourceType = matchAllTagBodies(prop, 'resourcetype')[0];
        if (resourceType && COLLECTION_RE.test(resourceType)) {
          isCollection = true;
        }
        const rawEtag = matchFirstTagText(prop, 'getetag');
        if (rawEtag !== null) etag = rawEtag;
        const rawMod = matchFirstTagText(prop, 'getlastmodified');
        if (rawMod !== null) lastModified = rawMod;
        const rawLen = matchFirstTagText(prop, 'getcontentlength');
        if (rawLen !== null) {
          const parsed = Number(rawLen);
          if (Number.isFinite(parsed) && parsed >= 0) contentLength = parsed;
        }
      }
    }

    entries.push({
      href: rawHref,
      name,
      isCollection,
      etag,
      lastModified,
      contentLength,
    });
  }

  return entries;
}
