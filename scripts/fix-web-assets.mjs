// Vercel never uploads folders named node_modules, so fonts and images that
// `expo export` places under dist/assets/node_modules (Ionicons, etc.) 404 on
// the live site. Move them to dist/assets/vendor and point the bundle there.
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dist = 'dist';
const from = join(dist, 'assets', 'node_modules');
if (!existsSync(from)) {
  console.log('fix-web-assets: nothing to move');
  process.exit(0);
}
renameSync(from, join(dist, 'assets', 'vendor'));

let files = 0;
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(js|html|json|css)$/.test(name)) {
      const src = readFileSync(p, 'utf8');
      const out = src.split('/assets/node_modules/').join('/assets/vendor/');
      if (out !== src) { writeFileSync(p, out); files++; }
    }
  }
};
walk(dist);
console.log(`fix-web-assets: moved assets/node_modules -> assets/vendor, updated ${files} file(s)`);
