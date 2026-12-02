// Precompiles views/index.ejs into an ES module: Workers forbid eval/new Function, so EJS can't compile at runtime.
const ejs = require('ejs');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'views', 'index.ejs'), 'utf8');
const fn = ejs.compile(src, {
  client: true,
  _with: false,
  destructuredLocals: ['name', 'slogan', 'version', 'link', 'videoFormat', 'pageContent', 'commitHash'],
});
fs.writeFileSync(path.join(__dirname, 'template.js'), `export default ${fn.toString()};\n`);
console.log('worker/template.js built');
