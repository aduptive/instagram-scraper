const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { createRequire } = require('node:module');

const project = resolve(__dirname, '..');
const temporary = mkdtempSync(join(tmpdir(), 'instagram-scraper-package-'));
const consumer = join(temporary, 'consumer');
const cache = join(temporary, 'cache');

function npm(args, cwd) {
  const options = { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
  // npm supplies its own CLI path when running this package script.
  if (process.env.npm_execpath) {
    return execFileSync(
      process.execPath,
      [process.env.npm_execpath, ...args],
      options
    );
  }
  return execFileSync('npm', args, options);
}

async function main() {
  try {
    mkdirSync(consumer);
    const packed = JSON.parse(
      npm(
        [
          'pack',
          '--ignore-scripts',
          '--json',
          '--pack-destination',
          temporary,
          '--cache',
          cache,
        ],
        project
      )
    );
    npm(
      [
        'install',
        join(temporary, packed[0].filename),
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--offline',
        '--cache',
        cache,
      ],
      consumer
    );

    const consumerRequire = createRequire(join(consumer, 'consumer.cjs'));
    const { InstagramScraper, VERSION } = consumerRequire(
      '@aduptive/instagram-scraper'
    );
    const installed = consumerRequire(
      '@aduptive/instagram-scraper/package.json'
    );
    assert.equal(VERSION, installed.version);
    assert.equal(VERSION, require('../package.json').version);

    let requests = 0;
    const scraper = new InstagramScraper({
      minDelay: 0,
      maxDelay: 0,
      fetch: async () => {
        requests += 1;
        return new Response(
          JSON.stringify({
            data: {
              user: {
                id: '1',
                username: 'sample',
                edge_followed_by: { count: 2 },
                edge_follow: { count: 1 },
                edge_owner_to_timeline_media: { count: 0, edges: [] },
              },
            },
          })
        );
      },
    });
    const profile = await scraper.getProfile('sample');
    assert.equal(profile.success, true);
    assert.equal(profile.profile.username, 'sample');
    assert.equal(requests, 1);

    const source = join(consumer, 'consumer.ts');
    writeFileSync(
      source,
      `
import { InstagramScraper, VERSION, FetchFunction, ScrapeWarning, ErrorCode } from '@aduptive/instagram-scraper';
const transport: FetchFunction = (input, init) => fetch(input, init);
const scraper = new InstagramScraper({ fetch: transport });
async function consume() {
  const result = await scraper.getPosts('sample', 1, { includeMediaDetails: false });
  const warnings: ScrapeWarning[] = result.warnings ?? [];
  const code: ErrorCode = 'AUTH_REQUIRED';
  return { warnings, code, version: VERSION };
}
void consume;
`
    );
    execFileSync(
      process.execPath,
      [
        require.resolve('typescript/bin/tsc'),
        source,
        '--noEmit',
        '--strict',
        '--skipLibCheck',
        '--target',
        'es2020',
        '--module',
        'commonjs',
        '--types',
        'node',
        '--typeRoots',
        join(project, 'node_modules', '@types'),
      ],
      { cwd: consumer, stdio: 'inherit' }
    );
    console.log(
      'Installed package import, version, transport and TypeScript declarations passed.'
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.stderr?.toString() || error);
  process.exitCode = 1;
});
