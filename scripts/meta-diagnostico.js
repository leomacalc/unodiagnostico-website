#!/usr/bin/env node
// Diagnóstico pontual (só leitura) de entrega da campanha da Meta. Não altera nada.
var API = 'https://graph.facebook.com/v26.0/';
var TOKEN = process.env.META_TOKEN;
async function get(path, params) {
  var qs = new URLSearchParams(Object.assign({ access_token: TOKEN }, params || {}));
  var res = await fetch(API + path + '?' + qs.toString());
  var j = await res.json();
  return j;
}
function show(t, j) { console.log('\n===== ' + t + ' =====\n' + JSON.stringify(j, null, 2)); }
(async function () {
  if (!TOKEN) { console.log('sem META_TOKEN'); return; }
  var ACT = 'act_1052812647719579';
  show('conta', await get(ACT, { fields: 'name,account_status,disable_reason,currency,timezone_name,amount_spent,balance,spend_cap,is_prepay_account,funding_source,funding_source_details,business,min_daily_budget,has_page_authorized_adaccount,user_tasks,capabilities' }));
  show('conta (problemas)', await get(ACT, { fields: 'failed_delivery_checks,is_notifications_enabled,offsite_pixels_tos_accepted,tos_accepted,user_tos_accepted,agency_client_declaration,can_create_brand_lift_study' }));
  var camps = await get(ACT + '/campaigns', { fields: 'id,name,status,configured_status,effective_status,objective,daily_budget,lifetime_budget,budget_remaining,bid_strategy,special_ad_categories,special_ad_category_country,issues_info,recommendations,start_time,stop_time,created_time,updated_time,spend_cap,smart_promotion_type,buying_type', limit: 50 });
  show('campanhas', camps);
  var adsets = await get(ACT + '/adsets', { fields: 'id,name,campaign_id,status,configured_status,effective_status,daily_budget,lifetime_budget,budget_remaining,optimization_goal,billing_event,bid_amount,bid_strategy,destination_type,promoted_object,targeting,issues_info,recommendations,learning_stage_info,start_time,end_time,created_time,updated_time,is_dynamic_creative', limit: 50 });
  show('conjuntos', adsets);
  show('anuncios', await get(ACT + '/ads', { fields: 'id,name,adset_id,status,configured_status,effective_status,issues_info,ad_review_feedback,recommendations,created_time,updated_time,creative{id,name,status,object_type,object_story_spec,effective_object_story_id,call_to_action_type,body,title,image_url,thumbnail_url}', limit: 50 }));
  for (var s of (adsets.data || [])) {
    if (!/ACTIVE/.test(s.effective_status || '') && s.effective_status !== 'ACTIVE') continue;
    show('estimativa de entrega ' + s.id, await get(s.id + '/delivery_estimate', { optimization_goal: s.optimization_goal }));
  }
  show('insights por dia desde ago', await get(ACT + '/insights', { level: 'campaign', time_increment: 1, fields: 'campaign_name,spend,impressions,reach,clicks,actions', time_range: JSON.stringify({ since: '2026-07-01', until: '2026-12-07' }), limit: 500 }));
  show('insights total por campanha', await get(ACT + '/insights', { level: 'campaign', date_preset: 'maximum', fields: 'campaign_name,spend,impressions,reach,clicks,actions,date_start,date_stop', limit: 50 }));
  show('atividades', await get(ACT + '/activities', { fields: 'event_time,event_type,translated_event_type,object_name,object_type,extra_data,actor_name', since: '2026-06-01', limit: 100 }));
  show('paginas do usuario', await get('me/accounts', { fields: 'id,name,is_published,whatsapp_number,can_post,verification_status', limit: 20 }));
})().catch(function (e) { console.log('ERRO', e.message); });
