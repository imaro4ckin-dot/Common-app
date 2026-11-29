import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['src', 'public', 'test', 'scripts', 'e2e'];

function collectFiles(dir, extFilter, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectFiles(full, extFilter, out);
    else if (!extFilter || extFilter.has(extname(entry))) out.push(full);
  }
  return out;
}

const files = ROOTS.flatMap(r => collectFiles(join(ROOT, r), new Set(['.js']))).sort();

// 1. Syntax check every JS file using Node's native parser
for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

// 2. Collect exports & verify every relative ES module import resolves cleanly
const exportsByFile = new Map();
const importsGraph = new Map();

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const exported = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
    exported.add(m[1]);
  }
  for (const m of src.matchAll(/export\s*\{([^}]+)\}(?:\s*from\s*['"][^'"]+['"])?/g)) {
    for (const part of m[1].split(',')) {
      const tokens = part.trim().split(/\s+as\s+/);
      const name = (tokens[1] || tokens[0] || '').trim();
      if (name) exported.add(name);
    }
  }
  exportsByFile.set(file, exported);
}

for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const deps = new Set();

  // Check all relative import & re-export specifiers resolve to files
  for (const m of src.matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/g)) {
    const target = resolve(dirname(file), m[1]);
    if (!existsSync(target)) {
      throw new Error(`Broken relative import "${m[1]}" in ${relative(ROOT, file)}`);
    }
    deps.add(target);
  }

  // Check named imports exist on target module
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const target = resolve(dirname(file), m[2]);
    const targetExports = exportsByFile.get(target);
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/)[0].trim();
      if (!name) continue;
      if (!targetExports?.has(name)) {
        throw new Error(`Missing export "${name}" in ${relative(ROOT, target)} (imported by ${relative(ROOT, file)})`);
      }
    }
  }
  importsGraph.set(file, deps);
}

// 3. Detect circular ES module dependencies in src/ and public/
const visited = new Set();
const visiting = new Set();

function checkCycles(node, stack) {
  if (visiting.has(node)) {
    const cycleStart = stack.indexOf(node);
    const cycle = [...stack.slice(cycleStart), node].map(f => relative(ROOT, f)).join(' -> ');
    throw new Error(`Circular ES module dependency detected: ${cycle}`);
  }
  if (visited.has(node)) return;
  visiting.add(node);
  stack.push(node);
  for (const dep of importsGraph.get(node) || []) {
    checkCycles(dep, stack);
  }
  stack.pop();
  visiting.delete(node);
  visited.add(node);
}

for (const file of files) {
  const rel = relative(ROOT, file);
  if (rel.startsWith('src/') || rel.startsWith('public/')) {
    checkCycles(file, []);
  }
}

// 4. Validate package.json (valid JSON, pinned dependency versions, lockfile present)
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
for (const section of ['dependencies', 'devDependencies']) {
  for (const [dep, ver] of Object.entries(pkg[section] || {})) {
    if (/^[~^><*]/.test(String(ver))) {
      throw new Error(`Unpinned version "${ver}" for "${dep}" in package.json (${section}); pin exact versions.`);
    }
  }
}
if (!existsSync(join(ROOT, 'package-lock.json'))) {
  throw new Error('Missing package-lock.json; commit lockfile for reproducible builds.');
}

// 4b. Verify Supabase migration files exist
const migrationsDir = join(ROOT, 'supabase', 'migrations');
const migrationFiles = collectFiles(migrationsDir, new Set(['.sql']));
if (migrationFiles.length === 0) {
  throw new Error('Expected at least one SQL migration in supabase/migrations/');
}

// 5. Validate public/index.html local asset references & public/manifest.webmanifest
const publicDir = join(ROOT, 'public');
const indexHtml = readFileSync(join(publicDir, 'index.html'), 'utf8');
for (const m of indexHtml.matchAll(/(?:src|href)=["'](\/[^"'#?]+)["']/g)) {
  const assetPath = resolve(publicDir, '.' + m[1]);
  if (!assetPath.startsWith(publicDir) || !existsSync(assetPath)) {
    throw new Error(`Missing public asset "${m[1]}" referenced in public/index.html`);
  }
}

const manifestPath = join(publicDir, 'manifest.webmanifest');
if (!existsSync(manifestPath)) {
  throw new Error('Missing public/manifest.webmanifest');
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
for (const field of ['name', 'short_name', 'start_url', 'display']) {
  if (!manifest[field]) throw new Error(`manifest.webmanifest missing required field "${field}"`);
}
if (!Array.isArray(manifest.icons) || manifest.icons.length === 0) {
  throw new Error('manifest.webmanifest must declare at least one icon');
}
for (const icon of manifest.icons) {
  const iconPath = resolve(publicDir, '.' + String(icon.src || ''));
  if (!existsSync(iconPath)) {
    throw new Error(`Missing manifest icon "${icon.src}"`);
  }
}

// 6. Secret & Auth0 config hygiene scan on tracked source files
const hygieneFiles = [
  ...collectFiles(join(ROOT, 'src'), new Set(['.js'])),
  ...collectFiles(join(ROOT, 'public'), new Set(['.js', '.html', '.css', '.webmanifest'])),
  ...collectFiles(join(ROOT, '.github'), new Set(['.yml', '.yaml']))
];
const allowedAuth0Hosts = new Set([
  'cdn.auth0.com',
  'your-tenant.auth0.com',
  'your-tenant.us.auth0.com',
  'your-domain.auth0.com',
  'example.auth0.com'
]);

for (const file of hygieneFiles) {
  const src = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);
  for (const m of src.matchAll(/\b([a-z0-9-]+\.(?:[a-z]{2}\.)?auth0\.com)\b/gi)) {
    const host = m[1].toLowerCase();
    if (!allowedAuth0Hosts.has(host)) {
      throw new Error(`Hardcoded Auth0 tenant domain "${host}" found in ${rel}`);
    }
  }
  if (/client_secret/i.test(src)) {
    throw new Error(`Forbidden "client_secret" reference found in ${rel}`);
  }
}

console.log(`Checked ${files.length} JS modules, assets, manifest, and config hygiene: all OK.`);
