// Сборка в один файл без зависимостей (для Telegram Serverless, где нет npm и, возможно, нет импорта модулей).
//   dist/threadraid-engine.mjs  — ES-модуль с теми же экспортами, что src/index.js
//   dist/threadraid-engine.js   — обычный скрипт, кладёт API в globalThis.ThreadRaid
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORDER = ['rng', 'acts', 'content', 'items', 'hero', 'arcs', 'combat', 'protocol', 'engine', 'view', 'render-text'];
const { ENGINE_VERSION } = await import(join(root, 'src/content.js'));

let body = '';
const contentExports = [];
for (const name of ORDER) {
  let src = readFileSync(join(root, 'src', `${name}.js`), 'utf8');
  src = src.replace(/^import[\s\S]*?from\s+'[^']+';\n/gm, '');
  if (name === 'content') for (const m of src.matchAll(/^export const (\w+)/gm)) contentExports.push(m[1]);
  src = src.replace(/^export (const|function|async function|class) /gm, '$1 ');
  if (/^export /m.test(src)) throw new Error(`unhandled export in ${name}.js`);
  body += `\n// ---- src/${name}.js\n${src}`;
}
const indexSrc = readFileSync(join(root, 'src/index.js'), 'utf8');
const names = [...indexSrc.matchAll(/^export \{([^}]+)\}/gm)].flatMap((m) => m[1].split(',').map((x) => x.trim()).filter(Boolean));
const header = `// ThreadRaid engine v${ENGINE_VERSION}. Собрано tools/build.js из engine/src, не редактировать руками.\n'use strict';\n`;
const api = `const content = Object.freeze({ ${contentExports.join(', ')} });\n`;

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist/threadraid-engine.mjs'), `${header}${body}\n${api}export { ${[...names, 'content'].join(', ')} };\n`);
writeFileSync(join(root, 'dist/threadraid-engine.js'), `${header}(function (g) {\n${body}\n${api}g.ThreadRaid = Object.freeze({ ${[...names, 'content'].join(', ')} });\n})(typeof globalThis !== 'undefined' ? globalThis : this);\n`);
console.log(`built ${names.length + 1} exports → dist/threadraid-engine.{mjs,js}`);
