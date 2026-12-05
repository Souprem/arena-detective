/**
 * Bundles the archive server into one file and gathers the deploy files:
 *
 *   dist/server/
 *     arena-archive.mjs          the whole server (cheerio included); needs only Node 22.13+
 *     arena-archive-sync.service / .timer, arena-archive-web.service
 *     install.sh, README.md
 *
 * Copy that folder to the server and run install.sh (see server/README.md).
 */
import { build } from 'esbuild';
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'dist', 'server');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(root, 'src/server/archiveServer.ts')],
  outfile: join(out, 'arena-archive.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false,
  legalComments: 'none',
  // Some bundled CommonJS dependencies call require() for Node built-ins.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
  logLevel: 'warning',
});

for (const f of readdirSync(join(root, 'server'))) cpSync(join(root, 'server', f), join(out, f));
console.log(`built ${out}: ${readdirSync(out).join(', ')}`);
