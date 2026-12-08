#!/usr/bin/env node
// Confere o site no ar: todas as URLs do sitemap respondem 200 e as páginas de exame, a home e o
// blog estão inteiras (título, botão de WhatsApp, nome do exame, rodapé com o CRM, nenhum {{marcador}}
// sobrando) e com as imagens carregando. Roda no GitHub Actions (.github/workflows/monitor.yml).
// O que falha é conferido de novo depois de 60 s, para um soluço da rede não virar alarme.
// Uso: node scripts/monitor-site.js <saida.json>   (sai com 0 mesmo quando acha problema;
// quem decide o alerta é o workflow, lendo "ok" no JSON)

var fs = require('fs');
var path = require('path');

var SITE = (process.env.SITE_URL || 'https://unodiagnostico.com/').replace(/\/?$/, '/');
var ROOT = path.join(__dirname, '..');
var UA = 'UnoSiteMonitor/1.0 (+github-actions)';

function landingPages() {
  var dir = path.join(ROOT, 'data', 'landing-pages');
  return fs.readdirSync(dir).filter(function (f) { return f.endsWith('.json'); }).map(function (f) {
    var lp = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { url: SITE + lp.slug + '/', nome: lp.exam_name };
  });
}

async function get(url, wantBody) {
  var t0 = Date.now();
  try {
    var res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
    var body = wantBody ? await res.text() : (await res.arrayBuffer(), '');
    return { status: res.status, body: body, ms: Date.now() - t0 };
  } catch (e) {
    return { status: 0, erro: (e.cause && e.cause.code) || e.name || e.message, body: '', ms: Date.now() - t0 };
  }
}

// Problemas de conteúdo de uma página (lista vazia = página inteira).
function conteudo(html, nome) {
  var p = [];
  if (html.length < 15000) p.push('página com só ' + Math.round(html.length / 1024) + ' KB');
  if (!/<\/html>\s*$/i.test(html)) p.push('HTML cortado (sem </html>)');
  if (!/<h1[\s>]/i.test(html)) p.push('sem título <h1>');
  if (html.indexOf('api.whatsapp.com/send') < 0) p.push('sem botão de WhatsApp');
  if (html.indexOf('CRM-CE') < 0) p.push('rodapé sem o CRM');
  var m = html.match(/\{\{[A-Z_]+\}\}/);
  if (m) p.push('marcador sem preencher: ' + m[0]);
  if (nome && html.indexOf(nome) < 0) p.push('não cita "' + nome + '"');
  return p;
}

function imagens(html, base) {
  var out = [];
  var re = /<(?:img|source)\b[^>]*?\s(?:src|srcset)="([^"]+)"/gi, m;
  while ((m = re.exec(html))) {
    m[1].split(',').forEach(function (part) {
      var u = part.trim().split(/\s+/)[0];
      if (!u || u.indexOf('data:') === 0 || u.indexOf("'") >= 0) return;
      var abs = new URL(u, base).href;
      if (abs.indexOf(SITE) === 0) out.push(abs.split('?')[0]);
    });
  }
  return out;
}

async function pool(items, n, fn) {
  var i = 0, out = [];
  async function worker() { while (i < items.length) { var k = i++; out[k] = await fn(items[k]); } }
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}

async function rodada(alvos) {
  // alvos: [{ url, nome?, inteira? (confere conteúdo), imagem? }]
  return pool(alvos, 6, async function (a) {
    var r = await get(a.url, !a.imagem);
    var problemas = [];
    if (r.status !== 200) problemas.push(r.status ? 'HTTP ' + r.status : 'sem resposta (' + r.erro + ')');
    else if (a.inteira) problemas = conteudo(r.body, a.nome);
    if (r.status === 200 && r.ms > 10000) problemas.push('lenta: ' + (r.ms / 1000).toFixed(1) + ' s');
    return { url: a.url, problemas: problemas, ms: r.ms, body: a.inteira && r.status === 200 ? r.body : '' };
  });
}

(async function () {
  var out = process.argv[2] || 'monitor.json';
  var exames = landingPages();
  var alvos = [{ url: SITE, nome: 'Uno', inteira: true }, { url: SITE + 'blog/', inteira: true }]
    .concat(exames.map(function (e) { return { url: e.url, nome: e.nome, inteira: true }; }));

  var sitemap = await get(SITE + 'sitemap.xml', true);
  var doSitemap = [];
  if (sitemap.status === 200) {
    doSitemap = (sitemap.body.match(/<loc>([^<]+)<\/loc>/g) || []).map(function (l) { return l.replace(/<\/?loc>/g, '').replace('https://unodiagnostico.com/', SITE); });
  }
  var vistos = {};
  alvos.forEach(function (a) { vistos[a.url] = 1; });
  doSitemap.forEach(function (u) { if (!vistos[u]) { vistos[u] = 1; alvos.push({ url: u }); } });

  var r1 = await rodada(alvos);
  // Imagens das páginas inteiras (home, blog e exames), sem repetir.
  var imgs = {};
  r1.forEach(function (r) { if (r.body) imagens(r.body, r.url).forEach(function (u) { imgs[u] = 1; }); });
  var alvosImg = Object.keys(imgs).map(function (u) { return { url: u, imagem: true }; });
  var r1img = await rodada(alvosImg);
  var todos = alvos.concat(alvosImg), res = r1.concat(r1img);

  var falhou = todos.filter(function (a, i) { return res[i].problemas.length; });
  var finais = [];
  if (falhou.length) {
    console.log(falhou.length + ' com problema na 1ª rodada; conferindo de novo em 60 s');
    await new Promise(function (ok) { setTimeout(ok, 60000); });
    finais = (await rodada(falhou)).filter(function (r) { return r.problemas.length; });
  }
  var problemasSitemap = [];
  if (sitemap.status !== 200) problemasSitemap.push('sitemap.xml: HTTP ' + (sitemap.status || sitemap.erro));
  else if (doSitemap.length < 20) problemasSitemap.push('sitemap.xml com só ' + doSitemap.length + ' URLs');

  var result = {
    verificado_em: new Date().toISOString(),
    ok: !finais.length && !problemasSitemap.length,
    paginas: alvos.length,
    imagens: alvosImg.length,
    sitemap_urls: doSitemap.length,
    tempo_home_ms: res[0].ms,
    problemas: problemasSitemap.map(function (p) { return { url: SITE + 'sitemap.xml', problemas: [p] }; })
      .concat(finais.map(function (r) { return { url: r.url, problemas: r.problemas }; }))
  };
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  console.log((result.ok ? 'OK' : 'PROBLEMA') + ': ' + alvos.length + ' páginas, ' + alvosImg.length + ' imagens, home em ' + res[0].ms + ' ms');
  result.problemas.forEach(function (p) { console.log('  ' + p.url + ': ' + p.problemas.join('; ')); });
})().catch(function (e) { console.error(e); process.exit(1); });
