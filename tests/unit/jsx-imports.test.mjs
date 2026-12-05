import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');

function jsxFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) jsxFiles(full, out);
    else if (/\.jsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

// Nama yang terikat di satu berkas: default import, named import (termasuk
// `X as Y`), namespace import, serta deklarasi lokal (function/const/class).
function boundNames(source) {
  const names = new Set();
  for (const match of source.matchAll(/import\s+([^'"]+?)\s+from\s+['"]/g)) {
    const clause = match[1];
    for (const named of clause.matchAll(/\{([^}]*)\}/g)) {
      for (const part of named[1].split(',')) {
        const alias = part.split(/\bas\b/).pop().trim();
        if (alias) names.add(alias);
      }
    }
    const defaults = clause.replace(/\{[^}]*\}/g, '').split(',').map(part => part.trim());
    for (const name of defaults) {
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  for (const match of source.matchAll(/(?:function|const|let|var|class)\s+([A-Z][\w$]*)/g)) names.add(match[1]);
  return names;
}

test('every JSX component used in src is imported or declared in the same file', () => {
  const problems = [];
  for (const file of jsxFiles(path.join(root, 'src'))) {
    const source = fs.readFileSync(file, 'utf8');
    const bound = boundNames(source);
    const used = new Set([...source.matchAll(/<([A-Z][\w$]*)/g)].map(match => match[1]));
    for (const name of used) {
      if (bound.has(name)) continue;
      // Lambang XML di dalam string/regex (mis. '<MPD', '<BaseURL') bukan komponen.
      if (['MPD', 'BaseURL', 'SegmentTemplate', 'SVG'].includes(name)) continue;
      problems.push(`${path.relative(root, file)}: <${name}> tidak diimpor`);
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});
