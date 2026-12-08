const T=process.env.META_TOKEN;const B='https://graph.facebook.com/v26.0/';
async function g(p,f){const u=B+p+'?fields='+encodeURIComponent(f)+'&access_token='+T;const r=await fetch(u);return r.json();}
(async()=>{
const c=await g('120249376491650570','name,status,effective_status,objective,spend_cap,daily_budget,issues_info');console.log('CAMP',JSON.stringify(c));
const s=await g('120249376491660570','name,status,effective_status,daily_budget,optimization_goal,destination_type,promoted_object,targeting,issues_info');console.log('ADSET',JSON.stringify(s));
const a=await g('120249376491660570/ads','name,status,effective_status,ad_review_feedback,issues_info');console.log('ADS',JSON.stringify(a));
const o=await g('act_1052812647719579/campaigns','name,effective_status');console.log('ALL',JSON.stringify(o));
})();
