#!/usr/bin/env node
// Relatório mensal do digital da Uno: site (GA4 + Search Console), ficha do Google (visitas que
// chegam pelo link da ficha), Google Ads (custo e cliques pelo vínculo com o GA4), indexação,
// PageSpeed, avisos do build e quedas do site, comparados com as metas de jun/2027 (scripts/metas.json).
// Roda no GitHub Actions (.github/workflows/relatorio-mensal.yml) no primeiro dia útil do mês.
// Uso: GOOGLE_SA_KEY='<json>' node scripts/relatorio-mensal.js <pasta-de-saida> [AAAA-MM]
//   gera <pasta>/relatorio.md e <pasta>/relatorio.json. Sem AAAA-MM, o mês é o anterior ao de hoje.
//   Variáveis opcionais: BUILD_WARNINGS (nº de avisos do build), GITHUB_TOKEN e GITHUB_REPOSITORY
//   (para contar os avisos de site fora do ar), PSI_KEY (chave da API do PageSpeed, se houver).
// Cada fonte que falha vira uma linha "não medido" no relatório, sem derrubar o resto.

var fs = require('fs');
var path = require('path');
var m = require('./metricas.js');

var METAS = JSON.parse(fs.readFileSync(path.join(__dirname, 'metas.json'), 'utf8'));
var SITE = m.GSC_SITE;
var GA4 = 'https://analyticsdata.googleapis.com/v1beta/properties/' + m.GA4_PROPERTY + ':runReport';
var GSC = 'https://searchconsole.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(SITE) + '/searchAnalytics/query';
var MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

function day(d) { return d.toISOString().slice(0, 10); }
function ago(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d; }
function num(v) { return Number(v || 0); }
function sem(s) { return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
function fmt(n, casas) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  return Number(n).toLocaleString('pt-BR', { minimumFractionDigits: casas || 0, maximumFractionDigits: casas || 0 });
}
function variacao(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return '';
  if (!b) return a ? ' (antes: 0)' : '';
  var p = Math.round((a - b) / b * 100);
  return ' (' + (p > 0 ? '+' : '') + p + '%)';
}

// Período: mês AAAA-MM inteiro, e o mês anterior a ele.
function meses(arg) {
  var ano, mes;
  if (arg) { ano = +arg.slice(0, 4); mes = +arg.slice(5, 7) - 1; }
  else { var h = new Date(); ano = h.getUTCFullYear(); mes = h.getUTCMonth() - 1; if (mes < 0) { mes = 11; ano--; } }
  function periodo(a, mm) {
    var ini = new Date(Date.UTC(a, mm, 1)), fim = new Date(Date.UTC(a, mm + 1, 0));
    return { inicio: day(ini), fim: day(fim), nome: MESES[mm] + ' de ' + a, chave: day(ini).slice(0, 7) };
  }
  var atual = periodo(ano, mes);
  var antes = periodo(mes ? ano : ano - 1, mes ? mes - 1 : 11);
  return { atual: atual, antes: antes };
}

async function ga4Resumo(tok, p) {
  var range = { startDate: p.inicio, endDate: p.fim };
  var t = await m.post(GA4, tok, { dateRanges: [range], metrics: [{ name: 'sessions' }, { name: 'totalUsers' }, { name: 'keyEvents' }] });
  var v = (t.rows && t.rows[0] && t.rows[0].metricValues) || [];
  var canais = await m.post(GA4, tok, { dateRanges: [range], dimensions: [{ name: 'sessionDefaultChannelGroup' }],
    metrics: [{ name: 'sessions' }, { name: 'keyEvents' }] });
  var ev = await m.post(GA4, tok, { dateRanges: [range], dimensions: [{ name: 'eventName' }], metrics: [{ name: 'eventCount' }],
    dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: ['whatsapp_click', 'phone_click'] } } } });
  var ficha = await m.post(GA4, tok, { dateRanges: [range], metrics: [{ name: 'sessions' }, { name: 'keyEvents' }],
    dimensionFilter: { filter: { fieldName: 'sessionCampaignName', stringFilter: { value: 'gbp' } } } });
  var paginas = await m.post(GA4, tok, { dateRanges: [range], dimensions: [{ name: 'landingPage' }],
    metrics: [{ name: 'sessions' }, { name: 'keyEvents' }], orderBys: [{ metric: { metricName: 'keyEvents' }, desc: true }], limit: 8 });
  var c = {};
  (canais.rows || []).forEach(function (r) { c[r.dimensionValues[0].value] = { sessoes: num(r.metricValues[0].value), eventos: num(r.metricValues[1].value) }; });
  var e = {};
  (ev.rows || []).forEach(function (r) { e[r.dimensionValues[0].value] = num(r.metricValues[0].value); });
  var f = (ficha.rows && ficha.rows[0] && ficha.rows[0].metricValues) || [];
  return {
    sessoes: num(v[0] && v[0].value), usuarios: num(v[1] && v[1].value), eventos_principais: num(v[2] && v[2].value),
    whatsapp: e.whatsapp_click || 0, telefone: e.phone_click || 0,
    ia: (c['AI Assistant'] || {}).sessoes || 0,
    busca_paga: c['Paid Search'] || { sessoes: 0, eventos: 0 },
    busca_organica: c['Organic Search'] || { sessoes: 0, eventos: 0 },
    ficha: { sessoes: num(f[0] && f[0].value), eventos: num(f[1] && f[1].value) },
    canais: c,
    paginas: (paginas.rows || []).map(function (r) {
      return { pagina: r.dimensionValues[0].value, sessoes: num(r.metricValues[0].value), eventos: num(r.metricValues[1].value) };
    })
  };
}

// Custo e cliques do Google Ads chegam ao GA4 quando as contas estão vinculadas.
async function ads(tok, p) {
  var r = await m.post(GA4, tok, { dateRanges: [{ startDate: p.inicio, endDate: p.fim }],
    dimensions: [{ name: 'sessionGoogleAdsCampaignName' }],
    metrics: [{ name: 'advertiserAdCost' }, { name: 'advertiserAdClicks' }, { name: 'advertiserAdImpressions' }, { name: 'keyEvents' }] });
  var campanhas = (r.rows || []).map(function (row) {
    return { campanha: row.dimensionValues[0].value, custo: num(row.metricValues[0].value), cliques: num(row.metricValues[1].value),
      impressoes: num(row.metricValues[2].value), eventos: num(row.metricValues[3].value) };
  }).filter(function (c) { return c.custo || c.cliques || c.impressoes; });
  function soma(k) { return campanhas.reduce(function (s, c) { return s + c[k]; }, 0); }
  return { campanhas: campanhas, custo: soma('custo'), cliques: soma('cliques'), impressoes: soma('impressoes'), eventos: soma('eventos') };
}

async function gscResumo(tok, inicio, fim) {
  var base = { startDate: inicio, endDate: fim };
  var t = await m.post(GSC, tok, base);
  var tt = (t.rows && t.rows[0]) || {};
  var q = (await m.post(GSC, tok, Object.assign({ dimensions: ['query'], rowLimit: 1000 }, base))).rows || [];
  var semMarca = q.filter(function (r) { return !m.BRAND.test(r.keys[0]); });
  return {
    periodo: base, cliques: tt.clicks || 0, impressoes: tt.impressions || 0, posicao: Math.round((tt.position || 0) * 10) / 10,
    cliques_sem_marca: semMarca.reduce(function (s, r) { return s + r.clicks; }, 0), consultas: q
  };
}

// Para cada exame, a consulta com "maracanau" que mais aparece e a posição média dela.
function posicaoExames(consultas) {
  var out = [];
  Object.keys(METAS.exames).forEach(function (exame) {
    var termos = METAS.exames[exame];
    var achadas = consultas.filter(function (r) {
      var k = sem(r.keys[0]);
      return k.indexOf('maracana') >= 0 && !m.BRAND.test(k) && termos.some(function (t) { return k.indexOf(t) >= 0; });
    }).sort(function (a, b) { return b.impressions - a.impressions; });
    var top = achadas[0];
    out.push(top ? { exame: exame, consulta: top.keys[0], posicao: Math.round(top.position * 10) / 10,
      impressoes: top.impressions, cliques: top.clicks } : { exame: exame, consulta: null });
  });
  return out;
}

async function indexacao(tok) {
  var res = await fetch(SITE + 'sitemap.xml');
  var xml = await res.text();
  var urls = (xml.match(/<loc>([^<]+)<\/loc>/g) || []).map(function (l) { return l.replace(/<\/?loc>/g, ''); });
  var fora = [], erros = 0;
  for (var i = 0; i < urls.length; i++) {
    try {
      var r = await m.post('https://searchconsole.googleapis.com/v1/urlInspection/index:inspect', tok, { inspectionUrl: urls[i], siteUrl: SITE });
      var st = r.inspectionResult && r.inspectionResult.indexStatusResult;
      if (!st || st.verdict !== 'PASS') fora.push({ url: urls[i], situacao: st ? st.coverageState : '?' });
    } catch (e) {
      erros++;
      if (erros > 3 && erros > i / 2) throw e; // a API não responde para esta conta: desiste
    }
  }
  return { total: urls.length, indexadas: urls.length - fora.length - erros, sem_resposta: erros, fora: fora };
}

// PageSpeed: com PSI_KEY, a API do PageSpeed Insights; sem chave (a cota pública costuma estar
// esgotada para o GitHub), as notas do Lighthouse que o workflow roda antes (LIGHTHOUSE_SCORES="93,95,94").
async function pagespeed(url) {
  if (!process.env.PSI_KEY) {
    var notas = (process.env.LIGHTHOUSE_SCORES || '').split(',').map(Number).filter(function (n) { return n > 0; }).sort(function (a, b) { return a - b; });
    if (!notas.length) throw new Error('Lighthouse não rodou');
    return { nota: notas[Math.floor(notas.length / 2)], fonte: 'Lighthouse, celular simulado, mediana de ' + notas.length };
  }
  var u = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed?category=performance&strategy=mobile&url=' + encodeURIComponent(url) + '&key=' + process.env.PSI_KEY;
  var r = await fetch(u, { signal: AbortSignal.timeout(90000) });
  var j = await r.json();
  if (!r.ok) throw new Error('PageSpeed ' + r.status + ': ' + ((j.error && j.error.message) || '').slice(0, 120));
  return { nota: Math.round(j.lighthouseResult.categories.performance.score * 100), fonte: 'PageSpeed Insights' };
}

async function quedas(p) {
  if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPOSITORY) return null;
  var r = await fetch('https://api.github.com/repos/' + process.env.GITHUB_REPOSITORY + '/issues?labels=site-fora-do-ar&state=all&per_page=100&since=' + p.inicio + 'T00:00:00Z',
    { headers: { Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error('GitHub ' + r.status);
  var lista = (await r.json()).filter(function (i) { var d = i.created_at.slice(0, 10); return d >= p.inicio && d <= p.fim; });
  return lista.map(function (i) {
    var horas = i.closed_at ? (new Date(i.closed_at) - new Date(i.created_at)) / 36e5 : null;
    return { titulo: i.title, aberto_em: i.created_at, duracao_h: horas === null ? null : Math.round(horas * 10) / 10, url: i.html_url };
  });
}

async function tenta(nome, fn, erros) {
  try { return await fn(); } catch (e) { erros[nome] = e.message.slice(0, 300); return null; }
}

var SITUACOES = {
  'URL is unknown to Google': 'o Google ainda não conhece',
  'Discovered - currently not indexed': 'descoberta, ainda não indexada',
  'Crawled - currently not indexed': 'rastreada, não indexada',
  'Duplicate without user-selected canonical': 'tida como duplicada',
  'Page with redirect': 'redireciona',
  'Not found (404)': 'não encontrada (404)'
};
function situacao(s) { return SITUACOES[s] || s; }

function status(ok) { return ok === null ? '⚪' : ok ? '🟢' : '🟡'; }

function markdown(d) {
  var L = [], A = d.ga4, B = d.ga4_antes, G = d.gsc, H = d.gsc_antes, M28 = d.metas_agora;
  L.push('# Relatório mensal da Uno Diagnóstico: ' + d.mes.nome);
  L.push('');
  L.push('Comparação com ' + d.mes_antes.nome + ' entre parênteses. Gerado em ' + new Date(d.gerado_em).toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' }) + ' (Brasília).');
  L.push('');
  L.push('## Metas de junho de 2027');
  L.push('');
  L.push('| | Meta | Agora | Base 7/dez | Situação |');
  L.push('|---|---|---|---|---|');
  var cm = M28.gsc ? M28.gsc.cliques_sem_marca : null;
  L.push('| Cliques do Google sem o nome "Uno" (28 dias) | ' + METAS.cliques_sem_marca_28d.meta + ' | ' + fmt(cm) + ' | ' + METAS.cliques_sem_marca_28d.base + ' | ' + status(cm === null ? null : cm >= METAS.cliques_sem_marca_28d.meta) + ' |');
  var ep = M28.ga4 ? M28.ga4.eventos_principais : null;
  L.push('| Eventos principais do GA4: contatos pelo site (28 dias) | ' + METAS.eventos_principais_28d.meta + ' | ' + fmt(ep) + ' | ' + METAS.eventos_principais_28d.base + ' | ' + status(ep === null ? null : ep >= METAS.eventos_principais_28d.meta) + ' |');
  var ix = d.indexacao, pct = ix ? Math.round(ix.indexadas / ix.total * 100) : null;
  L.push('| Páginas do sitemap no Google | 100% | ' + (ix ? pct + '% (' + ix.indexadas + ' de ' + ix.total + ')' : 'não medido') + ' | ' + METAS.sitemap_indexado_pct.base + '% | ' + status(ix ? pct >= 100 : null) + ' |');
  var px = d.posicoes || [], noTop = px.filter(function (p) { return p.consulta && p.posicao <= METAS.posicao_exame_maracanau.meta; }).length;
  L.push('| Exames no top 3 na busca "exame + Maracanaú" | ' + px.length + ' de ' + px.length + ' | ' + (d.posicoes ? noTop + ' de ' + px.length : 'não medido') + ' | | ' + status(d.posicoes ? noTop === px.length : null) + ' |');
  L.push('| Visitas vindas de IA (ChatGPT, Gemini...) no mês | crescer todo mês | ' + (A ? fmt(A.ia) + variacao(A.ia, B && B.ia) : 'não medido') + ' | ' + METAS.sessoes_ia_mes.base + ' (28d) | ' + status(A && B ? A.ia > B.ia : null) + ' |');
  var ps = d.pagespeed;
  L.push('| PageSpeed no celular (home) | acima de ' + METAS.pagespeed_celular.meta + ' | ' + (ps ? ps.nota + ' (' + ps.fonte + ')' : 'não medido') + ' | ' + METAS.pagespeed_celular.base + ' | ' + status(ps ? ps.nota > METAS.pagespeed_celular.meta : null) + ' |');
  var bw = d.avisos_build;
  L.push('| Avisos do build | 0 | ' + (bw === null ? 'não medido' : bw) + ' | 0 | ' + status(bw === null ? null : bw === 0) + ' |');
  L.push('');
  L.push('"Agora" = últimos 28 dias' + (M28.gsc ? ' (Search Console: ' + M28.gsc.periodo.startDate + ' a ' + M28.gsc.periodo.endDate + ')' : '') + '. 🟢 meta batida · 🟡 ainda não · ⚪ sem dado.');
  L.push('');

  L.push('## Site');
  L.push('');
  if (A) {
    L.push('- Visitas (sessões): **' + fmt(A.sessoes) + '**' + variacao(A.sessoes, B && B.sessoes) + ', de ' + fmt(A.usuarios) + ' pessoas');
    L.push('- Cliques no WhatsApp: **' + fmt(A.whatsapp) + '**' + variacao(A.whatsapp, B && B.whatsapp) + ' · no telefone: ' + fmt(A.telefone) + variacao(A.telefone, B && B.telefone));
    L.push('- Eventos principais do GA4 (a medida da meta): **' + fmt(A.eventos_principais) + '**' + variacao(A.eventos_principais, B && B.eventos_principais));
    L.push('- Vindas da busca do Google: ' + fmt(A.busca_organica.sessoes) + ' visitas, ' + fmt(A.busca_organica.eventos) + ' contatos');
    L.push('- Vindas de IA: ' + fmt(A.ia) + variacao(A.ia, B && B.ia));
    if (A.paginas.length) {
      L.push('- Páginas de entrada que mais geraram contato: ' + A.paginas.filter(function (p) { return p.eventos; }).slice(0, 5)
        .map(function (p) { return '`' + p.pagina + '` (' + fmt(p.eventos) + ')'; }).join(', '));
    }
  } else L.push('- GA4 não respondeu: ' + (d.erros.ga4 || '?'));
  if (G) {
    L.push('- Google (Search Console): **' + fmt(G.cliques) + ' cliques**' + variacao(G.cliques, H && H.cliques) + ', ' + fmt(G.impressoes) + ' aparições' + variacao(G.impressoes, H && H.impressoes) + ', posição média ' + fmt(G.posicao, 1));
    L.push('- Cliques de quem buscou sem o nome "Uno": **' + fmt(G.cliques_sem_marca) + '**' + variacao(G.cliques_sem_marca, H && H.cliques_sem_marca));
  } else L.push('- Search Console não respondeu: ' + (d.erros.gsc || '?'));
  if (d.posicoes) {
    L.push('');
    L.push('| Exame | Busca com Maracanaú que mais aparece | Posição | Aparições | Cliques |');
    L.push('|---|---|---|---|---|');
    d.posicoes.forEach(function (p) {
      L.push('| ' + p.exame + ' | ' + (p.consulta || 'nenhuma busca no período') + ' | ' + (p.consulta ? fmt(p.posicao, 1) : '—') + ' | ' + (p.consulta ? fmt(p.impressoes) : '—') + ' | ' + (p.consulta ? fmt(p.cliques) : '—') + ' |');
    });
    L.push('');
    L.push('Posição 2 a 3 com quase nenhum clique costuma ser o bloco do mapa: quem clica ali vai para a ficha, não para o site.');
  }
  if (ix && ix.fora.length) {
    L.push('');
    L.push('Fora do Google: ' + ix.fora.map(function (f) { return '`' + f.url.replace(SITE, '/') + '` (' + situacao(f.situacao) + ')'; }).join(', '));
  }
  L.push('');

  L.push('## Ficha do Google');
  L.push('');
  if (A) {
    L.push('- Visitas ao site pelo link da ficha: **' + fmt(A.ficha.sessoes) + '**' + variacao(A.ficha.sessoes, B && B.ficha.sessoes) + ', ' + fmt(A.ficha.eventos) + ' contatos (link marcado desde 7/12/2026)');
  }
  L.push('- Ligações, rotas e visualizações da ficha: ainda não entram no relatório automático (a API do Perfil da Empresa exige liberação do Google).');
  L.push('');

  L.push('## Google Ads');
  L.push('');
  var ad = d.ads;
  if (ad && ad.campanhas.length) {
    L.push('- Investimento: **R$ ' + fmt(ad.custo, 2) + '**' + variacao(ad.custo, d.ads_antes && d.ads_antes.custo) + ' · ' + fmt(ad.cliques) + ' cliques · ' + fmt(ad.impressoes) + ' impressões');
    L.push('- Contatos pelo site vindos dos anúncios: ' + fmt(ad.eventos) + (ad.eventos ? ' (R$ ' + fmt(ad.custo / ad.eventos, 2) + ' por contato)' : ''));
    L.push('');
    L.push('| Campanha | Custo | Cliques | Contatos |');
    L.push('|---|---|---|---|');
    ad.campanhas.sort(function (a, b) { return b.custo - a.custo; }).forEach(function (c) {
      L.push('| ' + c.campanha + ' | R$ ' + fmt(c.custo, 2) + ' | ' + fmt(c.cliques) + ' | ' + fmt(c.eventos) + ' |');
    });
  } else if (ad) {
    L.push('- O GA4 não recebeu custo do Google Ads no mês. Visitas de anúncio vistas pelo site: ' + (A ? fmt(A.busca_paga.sessoes) + ', com ' + fmt(A.busca_paga.eventos) + ' contatos' : '—') + '.');
  } else {
    L.push('- Sem dados: ' + (d.erros.ads || '?'));
  }
  L.push('');

  L.push('## Meta (Instagram e Facebook)');
  L.push('');
  L.push('- Ainda não conectado.');
  L.push('');

  L.push('## Site no ar');
  L.push('');
  if (d.quedas === null) L.push('- Não medido.');
  else if (!d.quedas.length) L.push('- Nenhum aviso de site fora do ar no mês (o monitor confere a cada 15 minutos).');
  else d.quedas.forEach(function (q) {
    L.push('- [' + q.titulo + '](' + q.url + '), em ' + new Date(q.aberto_em).toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' }) + (q.duracao_h === null ? ', ainda aberto' : ', resolvido em ' + fmt(q.duracao_h, 1) + ' h'));
  });
  var errs = Object.keys(d.erros);
  if (errs.length) {
    L.push('');
    L.push('<details><summary>Fontes que não responderam</summary>');
    L.push('');
    errs.forEach(function (k) { L.push('- ' + k + ': ' + d.erros[k]); });
    L.push('');
    L.push('</details>');
  }
  return L.join('\n') + '\n';
}

(async function () {
  var dir = process.argv[2] || '.';
  var p = meses(process.argv[3]);
  if (!process.env.GOOGLE_SA_KEY) throw new Error('Falta o segredo GOOGLE_SA_KEY');
  var tok = await m.token(JSON.parse(process.env.GOOGLE_SA_KEY));
  var erros = {};
  var d = { gerado_em: new Date().toISOString(), mes: p.atual, mes_antes: p.antes, erros: erros };
  d.ga4 = await tenta('ga4', function () { return ga4Resumo(tok, p.atual); }, erros);
  d.ga4_antes = await tenta('ga4_antes', function () { return ga4Resumo(tok, p.antes); }, erros);
  d.ads = await tenta('ads', function () { return ads(tok, p.atual); }, erros);
  d.ads_antes = await tenta('ads_antes', function () { return ads(tok, p.antes); }, erros);
  // O Search Console fecha os dados com ~3 dias de atraso: o mês recém-terminado pode vir incompleto nos últimos dias.
  d.gsc = await tenta('gsc', function () { return gscResumo(tok, p.atual.inicio, p.atual.fim); }, erros);
  d.gsc_antes = await tenta('gsc_antes', function () { return gscResumo(tok, p.antes.inicio, p.antes.fim); }, erros);
  var g28 = await tenta('gsc_28d', function () { return gscResumo(tok, day(ago(30)), day(ago(3))); }, erros);
  var a28 = await tenta('ga4_28d', function () {
    return m.post(GA4, tok, { dateRanges: [{ startDate: '28daysAgo', endDate: 'yesterday' }], metrics: [{ name: 'keyEvents' }] })
      .then(function (r) { return { eventos_principais: num(r.rows && r.rows[0] && r.rows[0].metricValues[0].value) }; });
  }, erros);
  d.metas_agora = { gsc: g28 && { periodo: g28.periodo, cliques_sem_marca: g28.cliques_sem_marca }, ga4: a28 };
  d.posicoes = g28 ? posicaoExames(g28.consultas) : null;
  if (d.gsc) delete d.gsc.consultas;
  if (d.gsc_antes) delete d.gsc_antes.consultas;
  d.indexacao = await tenta('indexacao', function () { return indexacao(tok); }, erros);
  d.pagespeed = await tenta('pagespeed', function () { return pagespeed(SITE); }, erros);
  d.avisos_build = process.env.BUILD_WARNINGS === undefined || process.env.BUILD_WARNINGS === '' ? null : num(process.env.BUILD_WARNINGS);
  d.quedas = await tenta('quedas', function () { return quedas(p.atual); }, erros);
  if (d.quedas === undefined) d.quedas = null;

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'relatorio.json'), JSON.stringify(d, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'relatorio.md'), markdown(d));
  console.log(markdown(d));
  if (erros.ga4 && erros.gsc) process.exit(1);
})().catch(function (e) { console.error(e.message); process.exit(1); });
