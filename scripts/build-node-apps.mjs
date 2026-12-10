import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

async function loadRolldown() {
  const anchorFiles = [
    path.join(root, 'package.json'),
    path.join(root, 'apps/web/package.json'),
  ];
  for (const anchor of anchorFiles) {
    const req = createRequire(anchor);
    try {
      const resolved = req.resolve('rolldown');
      return await import(pathToFileURL(resolved).href);
    } catch {
      try {
        const vitePkg = req.resolve('vite/package.json');
        const viteReq = createRequire(vitePkg);
        const resolved = viteReq.resolve('rolldown');
        return await import(pathToFileURL(resolved).href);
      } catch {
        // try next anchor
      }
    }
  }
  throw new Error('Unable to resolve rolldown from workspace root or apps/web.');
}

async function main() {
  const { build } = await loadRolldown();
  const coreEntry = path.resolve(root, 'packages/core/src/index.ts');

  const targets = [
    {
      name: 'cli',
      input: path.resolve(root, 'apps/cli/src/index.ts'),
      outfile: path.resolve(root, 'apps/cli/dist/cli.mjs'),
    },
    {
      name: 'mcp',
      input: path.resolve(root, 'apps/mcp/src/index.ts'),
      outfile: path.resolve(root, 'apps/mcp/dist/mcp.mjs'),
    },
  ];

  for (const target of targets) {
    await mkdir(path.dirname(target.outfile), { recursive: true });
    await build({
      input: target.input,
      platform: 'node',
      resolve: {
        alias: {
          '@siutracker/core': coreEntry,
        },
      },
      output: {
        file: target.outfile,
        format: 'esm',
        banner: '#!/usr/bin/env node',
      },
    });
    console.log(`Built ${target.name}: ${path.relative(root, target.outfile)}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
