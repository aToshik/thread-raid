// Собирает widget.min.js из widget.src.js и widget.src.css (минификация нужна, чтобы влезть в 4096 Б после zlib).
// Запуск: npm i --no-save esbuild && node bot/widget/build.mjs
import fs from 'node:fs';
import { transform } from 'esbuild';
const dir = new URL('.', import.meta.url);
const js = fs.readFileSync(new URL('widget.src.js', dir), 'utf8');
const css = fs.readFileSync(new URL('widget.src.css', dir), 'utf8');
const mj = (await transform(js, { minify: true, target: 'es2020', charset: 'utf8' })).code.trim();
const mc = (await transform(css, { loader: 'css', minify: true, charset: 'utf8' })).code.trim();
fs.writeFileSync(new URL('widget.min.js', dir), `// Сгенерировано build.mjs, не править руками.\nexport const SCRIPT = ${JSON.stringify(mj)};\nexport const CSS = ${JSON.stringify(mc)};\n`);
console.log('ok', mj.length, mc.length);
