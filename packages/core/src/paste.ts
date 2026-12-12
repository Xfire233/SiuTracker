import type { OutlineNode } from './types';

const LIST_PREFIX_RE = /^(?:[-*+•]|\d+[.)])(?:\s+|$)/;
const CHECKBOX_RE = /^\[([ xX])\](?:\s+|$)/;

function measureIndent(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 2;
    else break;
  }
  return width;
}

export function countOutlineNodes(nodes: readonly OutlineNode[]): number {
  let total = 0;
  const stack = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    total += 1;
    for (const child of node.children) stack.push(child);
  }
  return total;
}

export function parseOutlineText(raw: string): OutlineNode[] | null {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const roots: OutlineNode[] = [];
  const stack: Array<{ indent: number; node: OutlineNode }> = [];
  let count = 0;

  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = measureIndent(line);
    let body = line.trim().replace(LIST_PREFIX_RE, '').trim();
    let done = false;
    const checkMatch = CHECKBOX_RE.exec(body);
    if (checkMatch) {
      done = checkMatch[1]?.toLowerCase() === 'x';
      body = body.slice(checkMatch[0].length).trim();
    }
    if (!body) continue;

    const node: OutlineNode = { title: body, done, children: [] };
    count += 1;

    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }

    const parent = stack[stack.length - 1];
    if (parent) {
      parent.node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ indent, node });
  }

  return count >= 2 ? roots : null;
}
