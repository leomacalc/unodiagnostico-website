// Avisa o Bing (IndexNow) das páginas que mudaram num envio ao main.
// Uso no GitHub Actions: node scripts/indexnow.js <pasta-antes> <pasta-depois>
// Compara o HTML gerado pelo build antes e depois (ignorando o número do cache-buster)
// e envia só as URLs que mudaram. Sem pasta "antes", envia todas as URLs do sitemap.
var fs = require('fs');
var path = require('path');
var https = require('https');

var HOST = 'unodiagnostico.com';
var before = process.argv[2], after = process.argv[3] || 'dist';
var key = fs.readdirSync('public').filter(function (f) { return /^[0-9a-f]{32}\.txt$/.test(f); })[0];
if (!key) { console.log('Sem arquivo de chave IndexNow em public/.'); process.exit(0); }
key = key.replace('.txt', '');

function pages(dir) {
  var out = {};
  (function walk(d) {
    fs.readdirSync(d).forEach(function (f) {
      var p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) return walk(p);
      if (f !== 'index.html') return;
      var rel = path.relative(dir, path.dirname(p)).split(path.sep).join('/');
      out[rel] = fs.readFileSync(p, 'utf8').replace(/\d{13}/g, '');
    });
  })(dir);
  return out;
}

var now = pages(after);
var old = before && fs.existsSync(before) ? pages(before) : {};
var urls = Object.keys(now).filter(function (k) { return now[k] !== old[k]; })
  .map(function (k) { return 'https://' + HOST + '/' + (k ? k + '/' : ''); });
if (!urls.length) { console.log('Nenhuma página mudou.'); process.exit(0); }
console.log('Enviando ' + urls.length + ' URL(s) ao IndexNow:\n' + urls.join('\n'));

var body = JSON.stringify({ host: HOST, key: key, keyLocation: 'https://' + HOST + '/' + key + '.txt', urlList: urls.slice(0, 10000) });
var req = https.request({ hostname: 'api.indexnow.org', path: '/indexnow', method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) } }, function (res) {
  respondeu = true;
  res.resume(); // lê a resposta até o fim; sem isso o servidor às vezes corta a conexão depois do 200
  console.log('IndexNow respondeu ' + res.statusCode);
  if (res.statusCode >= 400 && res.statusCode !== 429) process.exitCode = 1;
});
var respondeu = false;
req.on('error', function (e) {
  if (respondeu) return console.log('Conexão fechada depois da resposta (' + e.message + '); envio já confirmado.');
  console.log('Falha ao enviar: ' + e.message); process.exitCode = 1;
});
req.end(body);
