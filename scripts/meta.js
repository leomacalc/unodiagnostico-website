#!/usr/bin/env node
// Lê os números da Meta (anúncios do Meta Ads, Instagram e página do Facebook) pela API oficial
// (Graph API / Marketing API) e grava um JSON. Só leitura: não altera campanha nem publica nada.
// Roda no GitHub Actions (.github/workflows/metricas.yml), com o token de um usuário do sistema
// do Gerenciador de Negócios da Uno no segredo META_TOKEN (permissões de leitura: ads_read,
// read_insights, pages_show_list, pages_read_engagement, instagram_basic,
// instagram_manage_insights, business_management).
// As contas de anúncio, páginas e perfis do Instagram são achados sozinhos: valem os ativos
// atribuídos ao usuário do sistema no Gerenciador de Negócios.
// Uso: META_TOKEN='<token>' node scripts/meta.js <arquivo-de-saida.json>
// Sem dependências.

var fs = require('fs');

var API = process.env.META_API || 'https://graph.facebook.com/v26.0/'; // META_API só para teste local
var TOKEN = process.env.META_TOKEN;

async function get(path, params) {
  var qs = new URLSearchParams(Object.assign({ access_token: TOKEN }, params || {}));
  var res = await fetch(API + path + '?' + qs.toString());
  var j = await res.json();
  if (!res.ok || j.error) {
    var e = j.error || {};
    throw new Error(path + ' -> ' + res.status + ': ' + (e.message || JSON.stringify(j).slice(0, 300)));
  }
  return j;
}

// Percorre a paginação da Graph API (no máximo 10 páginas, por segurança).
async function all(path, params) {
  var out = [], j = await get(path, params), n = 0;
  out = out.concat(j.data || []);
  while (j.paging && j.paging.next && ++n < 10) {
    var res = await fetch(j.paging.next);
    j = await res.json();
    if (j.error) throw new Error(path + ' (página ' + n + '): ' + j.error.message);
    out = out.concat(j.data || []);
  }
  return out;
}

function day(d) { return d.toISOString().slice(0, 10); }
function ago(n) { var d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d; }
function num(v) { return Math.round(Number(v || 0) * 100) / 100; }
function periodo() { return { inicio: day(ago(28)), fim: day(ago(1)) }; }
function timeRange() { var p = periodo(); return JSON.stringify({ since: p.inicio, until: p.fim }); }

// Ações que interessam para a clínica (conversas no WhatsApp/Messenger, cliques no link, leads).
var ACOES = {
  'onsite_conversion.messaging_conversation_started_7d': 'conversas_iniciadas',
  'onsite_conversion.total_messaging_connection': 'conexoes_mensagem',
  'link_click': 'cliques_no_link',
  'lead': 'leads',
  'onsite_conversion.lead_grouped': 'leads_formulario',
  'landing_page_view': 'visualizacoes_pagina',
  'post_engagement': 'engajamento',
  'video_view': 'visualizacoes_video'
};

function resumoInsight(r) {
  var o = {
    gasto: num(r.spend),
    impressoes: num(r.impressions),
    alcance: num(r.reach),
    frequencia: num(r.frequency),
    cliques: num(r.clicks),
    ctr: num(r.ctr),
    cpm: num(r.cpm)
  };
  (r.actions || []).forEach(function (a) {
    if (ACOES[a.action_type]) o[ACOES[a.action_type]] = num(a.value);
  });
  if (o.conversas_iniciadas) o.custo_por_conversa = num(o.gasto / o.conversas_iniciadas);
  return o;
}

var CAMPOS = 'spend,impressions,reach,frequency,clicks,ctr,cpm,actions';

async function anuncios() {
  var contas = await all('me/adaccounts', { fields: 'id,name,account_status,currency,amount_spent', limit: 50 });
  var out = [];
  for (var i = 0; i < contas.length; i++) {
    var c = contas[i];
    var conta = { id: c.id, nome: c.name, status: c.account_status, moeda: c.currency,
      gasto_total_historico: num(Number(c.amount_spent || 0) / 100) };
    try {
      var total = await get(c.id + '/insights', { fields: CAMPOS, time_range: timeRange() });
      conta.periodo = periodo();
      conta.total = total.data && total.data[0] ? resumoInsight(total.data[0]) : null;
      var camp = await all(c.id + '/insights', {
        level: 'campaign', fields: 'campaign_id,campaign_name,objective,' + CAMPOS,
        time_range: timeRange(), limit: 100
      });
      conta.campanhas = camp.map(function (r) {
        return Object.assign({ id: r.campaign_id, nome: r.campaign_name, objetivo: r.objective }, resumoInsight(r));
      }).sort(function (a, b) { return b.gasto - a.gasto; });
      var ads = await all(c.id + '/insights', {
        level: 'ad', fields: 'ad_id,ad_name,campaign_name,' + CAMPOS,
        time_range: timeRange(), limit: 100
      });
      conta.anuncios = ads.map(function (r) {
        return Object.assign({ id: r.ad_id, nome: r.ad_name, campanha: r.campaign_name }, resumoInsight(r));
      }).sort(function (a, b) { return b.gasto - a.gasto; }).slice(0, 30);
      // Ativos agora (status, orçamento): só leitura, para a avaliação saber o que está rodando.
      var ativas = await all(c.id + '/campaigns', {
        fields: 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,start_time,stop_time',
        limit: 100
      });
      conta.campanhas_cadastradas = ativas.map(function (k) {
        return { id: k.id, nome: k.name, status: k.effective_status, objetivo: k.objective,
          orcamento_diario: k.daily_budget ? num(Number(k.daily_budget) / 100) : null,
          orcamento_total: k.lifetime_budget ? num(Number(k.lifetime_budget) / 100) : null,
          inicio: k.start_time, fim: k.stop_time };
      });
    } catch (e) { conta.erro = e.message; }
    out.push(conta);
  }
  return out;
}

// Métricas de conta do Instagram (total do período). Cada uma é pedida separada: se a Meta
// aposentar uma, as outras continuam vindo.
var IG_METRICAS = ['reach', 'views', 'accounts_engaged', 'total_interactions', 'likes', 'comments',
  'shares', 'saves', 'profile_links_taps', 'follows_and_unfollows'];

async function instagram(igId) {
  var perfil = await get(igId, { fields: 'id,username,name,followers_count,follows_count,media_count' });
  var p = periodo();
  var since = Math.floor(new Date(p.inicio + 'T03:00:00Z').getTime() / 1000);
  var until = Math.floor(new Date(p.fim + 'T03:00:00Z').getTime() / 1000) + 86400;
  var metricas = {}, erros = {};
  for (var i = 0; i < IG_METRICAS.length; i++) {
    var m = IG_METRICAS[i];
    try {
      var r = await get(igId + '/insights', { metric: m, period: 'day', metric_type: 'total_value', since: since, until: until });
      var d = r.data && r.data[0];
      if (d && d.total_value) {
        metricas[m] = d.total_value.breakdowns
          ? d.total_value.breakdowns.map(function (b) { return b.results; })
          : d.total_value.value;
      }
    } catch (e) { erros[m] = e.message; }
  }
  var posts = [];
  try {
    var midia = await get(igId + '/media', {
      fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count', limit: 30
    });
    for (var j = 0; j < (midia.data || []).length; j++) {
      var md = midia.data[j];
      var post = { id: md.id, data: md.timestamp, tipo: md.media_product_type || md.media_type,
        link: md.permalink, legenda: (md.caption || '').slice(0, 120),
        curtidas: md.like_count || 0, comentarios: md.comments_count || 0 };
      try {
        var ins = await get(md.id + '/insights', { metric: 'reach,views,saved,shares,total_interactions' });
        (ins.data || []).forEach(function (x) { post[x.name] = x.values && x.values[0] ? x.values[0].value : null; });
      } catch (e) { post.insights_erro = e.message; }
      posts.push(post);
    }
  } catch (e) { erros.media = e.message; }
  return {
    usuario: perfil.username, nome: perfil.name, seguidores: perfil.followers_count,
    seguindo: perfil.follows_count, publicacoes: perfil.media_count,
    periodo: p, metricas: metricas, posts_recentes: posts,
    erros: Object.keys(erros).length ? erros : undefined
  };
}

async function paginas() {
  var pgs = await all('me/accounts', {
    fields: 'id,name,fan_count,followers_count,instagram_business_account{id,username}', limit: 50
  });
  return pgs.map(function (pg) {
    return { id: pg.id, nome: pg.name, curtidas: pg.fan_count, seguidores: pg.followers_count,
      instagram_id: pg.instagram_business_account && pg.instagram_business_account.id,
      instagram_usuario: pg.instagram_business_account && pg.instagram_business_account.username };
  });
}

(async function () {
  var out = process.argv[2] || 'meta.json';
  if (!TOKEN) {
    console.log('Sem o segredo META_TOKEN: leitura da Meta pulada.');
    return;
  }
  var result = { gerado_em: new Date().toISOString() };
  try {
    var me = await get('me', { fields: 'id,name' });
    result.usuario_do_sistema = me.name;
  } catch (e) { result.token_erro = e.message; }
  if (!result.token_erro) {
    try { result.paginas = await paginas(); } catch (e) { result.paginas_erro = e.message; }
    try { result.meta_ads = await anuncios(); } catch (e) { result.meta_ads_erro = e.message; }
    var igs = (result.paginas || []).filter(function (p) { return p.instagram_id; });
    result.instagram = [];
    for (var i = 0; i < igs.length; i++) {
      try { result.instagram.push(await instagram(igs[i].instagram_id)); }
      catch (e) { result.instagram.push({ id: igs[i].instagram_id, erro: e.message }); }
    }
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n');
  if (result.token_erro) { console.error('Token recusado: ' + result.token_erro); process.exit(1); }
  (result.meta_ads || []).forEach(function (c) {
    var t = c.total || {};
    console.log('Meta Ads ' + c.nome + ': ' + (c.erro ? 'ERRO ' + c.erro :
      'R$ ' + (t.gasto || 0) + ', ' + (t.impressoes || 0) + ' impressões, ' + (t.conversas_iniciadas || 0) + ' conversas'));
  });
  result.instagram.forEach(function (ig) {
    console.log('Instagram @' + (ig.usuario || ig.id) + ': ' + (ig.erro ? 'ERRO ' + ig.erro :
      ig.seguidores + ' seguidores, alcance ' + (ig.metricas.reach || 0) + ', ' + ig.posts_recentes.length + ' posts lidos'));
  });
  if (result.meta_ads_erro) console.log('Meta Ads: ERRO ' + result.meta_ads_erro);
  if (result.paginas_erro) console.log('Páginas: ERRO ' + result.paginas_erro);
  if (result.meta_ads_erro || result.paginas_erro) process.exit(1);
})().catch(function (e) { console.error(e.message); process.exit(1); });
