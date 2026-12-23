#!/usr/bin/env node
// Lê os números do site no GA4 e no Search Console (APIs oficiais do Google), a indexação de cada URL
// do sitemap e as notas do Lighthouse (LIGHTHOUSE_TSV, opcional), e grava um JSON.
// Roda no GitHub Actions (.github/workflows/metricas.yml), com a chave da conta de serviço
// uno-site-leitura no segredo GOOGLE_SA_KEY (só leitura: Leitor no GA4, Restrita no Search Console).
// Uso: GOOGLE_SA_KEY='<json>' node scripts/metricas.js <arquivo-de-saida.json>
// Sem dependências: o token de acesso sai de um JWT assinado com o crypto do Node.

var crypto = require('crypto');
var fs = require('fs');

var GA4_PROPERTY = '268055963';
var GSC_SITE = 'https://unodiagnostico.com/';
var BRAND = /\buno\b|unodiagn/i; // consulta com o nome da clínica = busca de marca

function b64url(s) {
  return Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function token(key) {
  var now = Math.floor(Date.now() / 1000);
  var head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  var claim = b64url(JSON.stringify({
    iss: key.client_email,
    scope: 'https://www.googleapis.com/auth/analytics.readonly https://www.googleapis.com/auth/webmasters.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  var sig = crypto.createSign('RSA-SHA256').update(head + '.' + claim).sign(key.private_key, 'base64')
    .replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  var res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + head + '.' + claim + '.' + sig
  });
  var j = await res.json();
  if (!j.access_token) throw new Error('Token recusado: ' + (j.error_description || j.error || res.status));
  return j.access_token;
}

async function post(url, tok, body) {
  var res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  var j = await res.json();
  if (!res.ok) throw new Error(url + ' -> ' + res.status + ': ' + JSON.stringify(j.error || j).slice(0, 300));
  return j;
}

function day(d) { return d.toISOString().slice(0, 10); }
function ago(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d; }
function num(v) { return Number(v || 0); }

async function ga4(tok) {
  var url = 'https://analyticsdata.googleapis.com/v1beta/properties/' + GA4_PROPERTY + ':runReport';
  var range = [{ startDate: '28daysAgo', endDate: 'yesterday' }];
  var total = await post(url, tok, {
    dateRanges: range,
    metrics: [{ name: 'sessions' }, { name: 'totalUsers' }, { name: 'keyEvents' }]
  });
  var t = (total.rows && total.rows[0] && total.rows[0].metricValues) || [];
  var canais = await post(url, tok, {
    dateRanges: range,
    dimensions: [{ name: 'sessionDefaultChannelGroup' }],
    metrics: [{ name: 'sessions' }, { name: 'keyEvents' }]
  });
  var eventos = await post(url, tok, {
    dateRanges: range,
    dimensions: [{ name: 'eventName' }],
    metrics: [{ name: 'eventCount' }],
    dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: ['whatsapp_click', 'phone_click'] } } }
  });
  var paginas = await post(url, tok, {
    dateRanges: range,
    dimensions: [{ name: 'landingPage' }],
    metrics: [{ name: 'sessions' }, { name: 'keyEvents' }],
    orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
    limit: 25
  });
  function rows(r, keys) {
    return (r.rows || []).map(function (row) {
      var o = { nome: row.dimensionValues[0].value };
      keys.forEach(function (k, i) { o[k] = num(row.metricValues[i].value); });
      return o;
    });
  }
  var canaisRows = rows(canais, ['sessoes', 'eventos_principais']);
  var ia = canaisRows.find(function (c) { return c.nome === 'AI Assistant'; });
  return {
    periodo: { inicio: day(ago(28)), fim: day(ago(1)) },
    sessoes: num(t[0] && t[0].value),
    usuarios: num(t[1] && t[1].value),
    eventos_principais: num(t[2] && t[2].value),
    sessoes_ia: ia ? ia.sessoes : 0,
    canais: canaisRows,
    eventos: rows(eventos, ['quantidade']),
    paginas_de_entrada: rows(paginas, ['sessoes', 'eventos_principais'])
  };
}

async function gsc(tok) {
  // O Search Console fecha os dados com ~3 dias de atraso: 28 dias terminando 3 dias atrás.
  var fim = ago(3), inicio = ago(30);
  var url = 'https://searchconsole.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(GSC_SITE) + '/searchAnalytics/query';
  var base = { startDate: day(inicio), endDate: day(fim) };
  var total = await post(url, tok, base);
  var t = (total.rows && total.rows[0]) || {};
  var consultas = await post(url, tok, Object.assign({ dimensions: ['query'], rowLimit: 1000 }, base));
  var q = consultas.rows || [];
  var semMarca = q.filter(function (r) { return !BRAND.test(r.keys[0]); });
  function soma(list, k) { return list.reduce(function (s, r) { return s + (r[k] || 0); }, 0); }
  var paginas = await post(url, tok, Object.assign({ dimensions: ['page'], rowLimit: 100 }, base));
  function fmt(r) {
    return { chave: r.keys[0], cliques: r.clicks, impressoes: r.impressions,
      ctr: Math.round(r.ctr * 1000) / 10, posicao: Math.round(r.position * 10) / 10 };
  }
  return {
    periodo: { inicio: day(inicio), fim: day(fim) },
    cliques: t.clicks || 0,
    impressoes: t.impressions || 0,
    posicao: Math.round((t.position || 0) * 10) / 10,
    top1000: {
      cliques: soma(q, 'clicks'),
      cliques_sem_marca: soma(semMarca, 'clicks'),
      impressoes_sem_marca: soma(semMarca, 'impressions'),
      impressoes: soma(q, 'impressions')
    },
    consultas_sem_marca: semMarca.sort(function (a, b) { return b.impressions - a.impressions; }).slice(0, 50).map(fmt),
    paginas: (paginas.rows || []).map(fmt)
  };
}

// Situação de cada URL do sitemap no Google (API de inspeção de URL, só leitura).
async function indexacao(tok) {
  var res = await fetch(GSC_SITE + 'sitemap.xml');
  var xml = await res.text();
  var urls = (xml.match(/<loc>([^<]+)<\/loc>/g) || []).map(function (l) { return l.replace(/<\/?loc>/g, ''); });
  var fora = [], erros = 0;
  for (var i = 0; i < urls.length; i++) {
    try {
      var r = await post('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', tok, { inspectionUrl: urls[i], siteUrl: GSC_SITE });
      var st = r.inspectionResult && r.inspectionResult.indexStatusResult;
      if (!st || st.verdict !== 'PASS') fora.push({ url: urls[i], situacao: st ? st.coverageState : '?' });
    } catch (e) {
      erros++;
      if (erros > 3 && erros > i / 2) throw e; // a API não responde para esta conta: desiste
    }
  }
  return { total: urls.length, indexadas: urls.length - fora.length - erros, sem_resposta: erros, fora: fora };
}

// O que o Search Console registra do sitemap: última leitura, erros e avisos.
async function sitemaps(tok) {
  var res = await fetch('https://searchconsole.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(GSC_SITE) + '/sitemaps',
    { headers: { Authorization: 'Bearer ' + tok } });
  var j = await res.json();
  if (!res.ok) throw new Error('sitemaps -> ' + res.status + ': ' + JSON.stringify(j.error || j).slice(0, 300));
  return (j.sitemap || []).map(function (s) {
    return { url: s.path, enviado: s.lastSubmitted, lido: s.lastDownloaded, pendente: !!s.isPending, erros: num(s.errors), avisos: num(s.warnings),
      paginas: (s.contents || []).reduce(function (n, c) { return n + num(c.submitted); }, 0) };
  });
}

// Notas do Lighthouse que o workflow roda antes: uma linha por medição, "url<TAB>nota<TAB>LCP ms<TAB>CLS".
// Fica a medição de nota mediana de cada página.
function pagespeed(arquivo) {
  var porUrl = {};
  fs.readFileSync(arquivo, 'utf8').split('\n').filter(Boolean).forEach(function (l) {
    var c = l.split('\t');
    (porUrl[c[0]] = porUrl[c[0]] || []).push({ nota: num(c[1]), lcp_ms: num(c[2]), cls: num(c[3]) });
  });
  var urls = Object.keys(porUrl);
  if (!urls.length) throw new Error('Lighthouse não rodou');
  return urls.map(function (u) {
    var l = porUrl[u].sort(function (a, b) { return a.nota - b.nota; });
    return Object.assign({ url: u, medicoes: l.length }, l[Math.floor(l.length / 2)]);
  });
}

module.exports = { token: token, post: post, indexacao: indexacao, BRAND: BRAND, GA4_PROPERTY: GA4_PROPERTY, GSC_SITE: GSC_SITE };
if (require.main !== module) return;

(async function () {
  var out = process.argv[2] || 'metricas.json';
  if (!process.env.GOOGLE_SA_KEY) throw new Error('Falta o segredo GOOGLE_SA_KEY');
  var key = JSON.parse(process.env.GOOGLE_SA_KEY);
  var tok = await token(key);
  var result = { gerado_em: new Date().toISOString() };
  try { result.ga4 = await ga4(tok); } catch (e) { result.ga4_erro = e.message; }
  try { result.search_console = await gsc(tok); } catch (e) { result.search_console_erro = e.message; }
  // Extras da avaliação semanal: falha em um deles fica registrada e não derruba o resto.
  try { result.indexacao = await indexacao(tok); } catch (e) { result.indexacao_erro = e.message; }
  try { result.sitemaps = await sitemaps(tok); } catch (e) { result.sitemaps_erro = e.message; }
  if (process.env.LIGHTHOUSE_TSV) {
    try { result.pagespeed_celular = pagespeed(process.env.LIGHTHOUSE_TSV); } catch (e) { result.pagespeed_erro = e.message; }
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  console.log('GA4: ' + (result.ga4 ? result.ga4.sessoes + ' sessões, ' + result.ga4.eventos_principais + ' eventos principais, ' + result.ga4.sessoes_ia + ' sessões de IA' : 'ERRO ' + result.ga4_erro));
  var s = result.search_console;
  console.log('Search Console: ' + (s ? s.cliques + ' cliques, ' + s.impressoes + ' impressões, pos. ' + s.posicao + ', ' + s.top1000.cliques_sem_marca + ' cliques sem marca' : 'ERRO ' + result.search_console_erro));
  var ix = result.indexacao;
  console.log('Indexação: ' + (ix ? ix.indexadas + ' de ' + ix.total : 'ERRO ' + result.indexacao_erro));
  console.log('Sitemap: ' + JSON.stringify(result.sitemaps || result.sitemaps_erro));
  console.log('PageSpeed: ' + JSON.stringify(result.pagespeed_celular || result.pagespeed_erro || 'não pedido'));
  if (result.ga4_erro || result.search_console_erro) process.exit(1);
})().catch(function (e) { console.error(e.message); process.exit(1); });
