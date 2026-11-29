import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOTS = ['src', 'public', 'test', 'scripts'];

function collectJsFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectJsFiles(full, out);
    else if (extname(entry) === '.js') out.push(full);
  }
  return out;
}

const files = ROOTS.flatMap(r => collectJsFiles(join(ROOT, r))).sort();

// 1. Syntax check every JS file using Node's native parser
for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

// 2. Verify every relative ES module import resolves and references an exported symbol
const exportsByFile = new Map();
for (const file of files) {
  const src = readFileSync(file, 'utf8');
  const exported = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g)) {
    exported.add(m[1]);
  }
  for (const m of src.matchAll(/export\s*\{([^}]+)\}/g)) {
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
  for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const target = resolve(dirname(file), m[2]);
    if (!existsSync(target)) {
      throw new Error(`Broken import "${m[2]}" in ${relative(ROOT, file)}`);
    }
    const targetExports = exportsByFile.get(target);
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/)[0].trim();
      if (!name) continue;
      if (!targetExports?.has(name)) {
        throw new Error(`Missing export "${name}" in ${relative(ROOT, target)} (imported by ${relative(ROOT, file)})`);
      }
    }
  }
}

console.log(`Checked ${files.length} JS modules: syntax and ES imports OK.`);
