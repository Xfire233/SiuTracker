import type { MdBlock, MdInline, MdListItem } from './types';

const SAFE_PROTOCOL_RE = /^(?:https?:|mailto:)/i;

/** Strips ASCII control characters (0x00-0x1f, 0x7f) without a control-char regex. */
function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) out += raw[i]!;
  }
  return out;
}

/** Allows only http:, https:, and mailto: URLs; rejects javascript:, data:, vbscript:, etc. */
export function sanitizeHref(raw: string): string | null {
  const trimmed = stripControlChars(raw.trim());
  if (!trimmed || !SAFE_PROTOCOL_RE.test(trimmed)) return null;
  return trimmed;
}

function findMatchingParen(line: string, startAfterOpen: number): number {
  let depth = 1;
  for (let i = startAfterOpen; i < line.length; i += 1) {
    const ch = line[i]!;
    if (/\s/.test(ch)) return -1;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const INLINE_TOKEN_RE = /`([^`]+)`|\[([^\]]+)\]\(|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*/g;

function parseInlines(line: string): MdInline[] {
  const out: MdInline[] = [];
  INLINE_TOKEN_RE.lastIndex = 0;
  let cursor = 0;
  let match = INLINE_TOKEN_RE.exec(line);

  while (match !== null) {
    if (match[2] !== undefined) {
      const urlStart = match.index + match[0].length;
      const closeIdx = findMatchingParen(line, urlStart);
      if (closeIdx === -1) {
        match = INLINE_TOKEN_RE.exec(line);
        continue;
      }
      if (match.index > cursor) {
        out.push({ type: 'text', text: line.slice(cursor, match.index) });
      }
      const safe = sanitizeHref(line.slice(urlStart, closeIdx));
      if (safe) {
        out.push({ type: 'link', label: match[2], href: safe });
      } else {
        out.push({ type: 'text', text: match[2] });
      }
      cursor = closeIdx + 1;
      INLINE_TOKEN_RE.lastIndex = cursor;
      match = INLINE_TOKEN_RE.exec(line);
      continue;
    }
    if (match.index > cursor) {
      out.push({ type: 'text', text: line.slice(cursor, match.index) });
    }
    if (match[1] !== undefined) {
      out.push({ type: 'code', text: match[1] });
    } else if (match[3] !== undefined) {
      out.push({ type: 'strong', text: match[3] });
    } else if (match[4] !== undefined) {
      out.push({ type: 'del', text: match[4] });
    } else if (match[5] !== undefined) {
      out.push({ type: 'em', text: match[5] });
    }
    cursor = match.index + match[0].length;
    match = INLINE_TOKEN_RE.exec(line);
  }

  if (cursor < line.length) {
    out.push({ type: 'text', text: line.slice(cursor) });
  }
  return out;
}

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const UNORDERED_RE = /^[-*+]\s+(.*)$/;
const ORDERED_RE = /^\d+[.)]\s+(.*)$/;
const CHECK_RE = /^\[([ xX])\]\s+(.*)$/;
const HR_RE = /^(?:---+|\*\*\*+|___+)\s*$/;

/** Parses concise Markdown into a plain safe AST (no raw HTML nodes are ever emitted). */
export function parseMarkdown(source: string): MdBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, text: codeLines.join('\n') });
      continue;
    }

    if (HR_RE.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    const heading = HEADING_RE.exec(trimmed);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading[1]!.length as 1 | 2 | 3,
        inlines: parseInlines(heading[2]!.trim()),
      });
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'blockquote', inlines: parseInlines(quoteLines.join(' ')) });
      continue;
    }

    const isUnordered = UNORDERED_RE.test(trimmed);
    const isOrdered = !isUnordered && ORDERED_RE.test(trimmed);
    if (isUnordered || isOrdered) {
      const items: MdListItem[] = [];
      const re = isUnordered ? UNORDERED_RE : ORDERED_RE;
      while (i < lines.length) {
        const m = re.exec(lines[i]!.trim());
        if (!m) break;
        let body = m[1]!;
        let checked: boolean | null = null;
        const chk = CHECK_RE.exec(body);
        if (chk) {
          checked = chk[1]!.toLowerCase() === 'x';
          body = chk[2]!;
        }
        items.push({ checked, inlines: parseInlines(body) });
        i += 1;
      }
      blocks.push({ type: 'list', ordered: isOrdered, items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const t = lines[i]!.trim();
      if (
        !t ||
        t.startsWith('```') ||
        t.startsWith('>') ||
        HR_RE.test(t) ||
        HEADING_RE.test(t) ||
        UNORDERED_RE.test(t) ||
        ORDERED_RE.test(t)
      ) {
        break;
      }
      paraLines.push(t);
      i += 1;
    }
    blocks.push({ type: 'paragraph', inlines: parseInlines(paraLines.join(' ')) });
  }

  return blocks;
}

export function stripMarkdownSummary(source: string, maxLen = 64): string {
  if (maxLen <= 0) return '';
  const firstLine = /^[^\S\r\n]*(?!```)(\S[^\r\n]*)/m.exec(source)?.[1]?.trim();
  if (!firstLine) return '';
  const stripped = firstLine
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '');
  const plain = parseInlines(stripped)
    .map((node) => (node.type === 'link' ? node.label : node.text))
    .join('')
    .trim();
  if (plain.length <= maxLen) return plain;
  let count = 0;
  let end = 0;
  for (const ch of plain) {
    if (++count > maxLen) return `${plain.slice(0, end)}…`;
    if (count < maxLen) end += ch.length;
  }
  return plain;
}
