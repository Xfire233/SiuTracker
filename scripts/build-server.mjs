import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const webDistDir = join(rootDir, 'apps', 'web', 'dist');
const serverDir = join(rootDir, 'apps', 'server');
const embedStaticDir = join(serverDir, 'webassets', 'static');
const defaultDistDir = join(serverDir, 'dist');

function parseArgs(argv) {
  let goos = process.env.GOOS || '';
  let goarch = process.env.GOARCH || '';
  let outPath = '';
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--os' && argv[i + 1]) {
      goos = argv[++i];
    } else if (arg === '--arch' && argv[i + 1]) {
      goarch = argv[++i];
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/build-server.mjs [--os linux|darwin|windows] [--arch amd64|arm64] [--out <path>]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { goos, goarch, outPath };
}

function resolveGoBinary() {
  const candidates = [];
  if (process.env.GOROOT) {
    candidates.push(join(process.env.GOROOT, 'bin', process.platform === 'win32' ? 'go.exe' : 'go'));
  }
  candidates.push('go');
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      candidates.push(join(process.env.LOCALAPPDATA, 'Programs', 'Go', 'bin', 'go.exe'));
    }
    candidates.push('C:\\Program Files\\Go\\bin\\go.exe');
  }
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // Try next location.
    }
  }
  throw new Error('Go toolchain not found. Install Go 1.24+ or set GOROOT / PATH.');
}

function main() {
  const { goos, goarch, outPath } = parseArgs(process.argv.slice(2));
  if (!existsSync(join(webDistDir, 'index.html'))) {
    throw new Error('apps/web/dist/index.html is missing. Run "pnpm --filter @siutracker/web build" first.');
  }

  const goBin = resolveGoBinary();

  // Mirror apps/web/dist into embed.FS package subtree (embed forbids '..').
  rmSync(embedStaticDir, { recursive: true, force: true });
  mkdirSync(embedStaticDir, { recursive: true });
  cpSync(webDistDir, embedStaticDir, { recursive: true });
  writeFileSync(join(embedStaticDir, '.gitkeep'), '', 'utf8');

  const effectiveOs = goos || (process.platform === 'win32' ? 'windows' : process.platform);
  const ext = effectiveOs === 'windows' ? '.exe' : '';
  const suffix = goos || goarch ? `-${effectiveOs}-${goarch || process.arch}` : '';
  const targetOut = outPath
    ? resolve(rootDir, outPath)
    : join(defaultDistDir, `siutracker-server${suffix}${extname(suffix) ? '' : ext}`);

  mkdirSync(dirname(targetOut), { recursive: true });

  const buildEnv = {
    ...process.env,
    CGO_ENABLED: '0',
    ...(goos ? { GOOS: goos } : {}),
    ...(goarch ? { GOARCH: goarch } : {}),
  };

  execFileSync(
    goBin,
    ['build', '-trimpath', '-ldflags=-s -w', '-o', targetOut, './cmd/siutracker-server'],
    { cwd: serverDir, env: buildEnv, stdio: 'inherit' },
  );
  console.log(`Built server: ${targetOut}`);
}

main();
