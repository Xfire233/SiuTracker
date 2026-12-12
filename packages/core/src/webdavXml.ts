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
        if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          throw new Error('无效 XML 字符');
        }
        return String.fromCodePoint(code);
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
const OK_STATUS_RE = /^HTTP\/\d+(?:\.\d+)?\s+200(?:\s|$)/i;

// A partial 207 is not evidence of an empty directory. Check the document before
// extracting properties; an unmatched response could otherwise hide a peer.
function checkedMultistatus(xml: string): string {
  const body = xml.trim().replace(/^<\?xml\s[^?]*\?>/i, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  const stack: string[] = [];
  let end = 0;
  for (const match of body.matchAll(/<(\/?)([\w.:-]+)(?:\s[^<>]*?)?\s*(\/?)>/g)) {
    if (body.slice(end, match.index).includes('<')) throw new Error('无效 XML');
    if (!stack.length && (match.index !== 0 || !/^(?:[\w.-]+:)?multistatus$/i.test(match[2]!))) {
      throw new Error('缺少 multistatus');
    }
    if (match[1]) {
      if (stack.pop() !== match[2]) throw new Error('不匹配的 XML 标签');
    } else if (!match[3]) {
      stack.push(match[2]!);
    }
    end = match.index! + match[0].length;
  }
  if (stack.length || end !== body.length) throw new Error('不完整的 multistatus');
  return body;
}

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
  const responses = matchAllTagBodies(checkedMultistatus(xml), 'response');
  const seen = new Set<string>();
  const entries: RemoteFileMeta[] = [];

  for (const resp of responses) {
    const rawHref = matchFirstTagText(resp, 'href');
    if (!rawHref) throw new Error('无效的 href');

    const entryPathRaw = extractPathname(rawHref);
    const entryPath = trimTrailingSlash(entryPathRaw);
    const isSelf = entryPath === basePath;
    const prefix = basePath === '/' ? '/' : `${basePath}/`;
    const name = entryPath.slice(prefix.length);
    if (!isSelf && (!entryPath.startsWith(prefix) || !name || name.includes('/') || name === '.' || name === '..')) {
      throw new Error('目录响应路径与请求不一致');
    }
    if (seen.has(entryPath)) throw new Error('重复的 href');
    seen.add(entryPath);

    let isCollection = entryPathRaw.endsWith('/');
    let etag: string | null = null;
    let lastModified: string | null = null;
    let contentLength: number | null = null;

    const propstats = matchAllTagBodies(resp, 'propstat');
    let success = false;
    for (const ps of propstats) {
      const status = matchFirstTagText(ps, 'status') ?? '';
      if (!OK_STATUS_RE.test(status)) continue;
      success = true;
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

    if (!success) throw new Error('无法读取目录资源属性');
    if (isSelf) continue;
    entries.push({
      href: rawHref,
      name,
      isCollection,
      etag,
      lastModified,
      contentLength,
    });
  }

  if (!seen.has(basePath)) throw new Error('未返回请求目录');
  return entries;
}
