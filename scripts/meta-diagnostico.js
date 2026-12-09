const T=process.env.META_TOKEN;const B='https://graph.facebook.com/v26.0/';
async function g(p,f,x=''){const u=B+p+'?fields='+encodeURIComponent(f)+x+'&access_token='+T;const r=await fetch(u);return r.json();}
(async()=>{
const a=await g('120249376491660570/ads','name,effective_status,ad_review_feedback,issues_info');console.log('ADS',JSON.stringify(a.data||a));
const s=await g('120249376491660570','effective_status,issues_info');console.log('ADSET',JSON.stringify(s));
for(const p of ['today','yesterday','maximum']){const i=await g('120249376491650570/insights','spend,impressions,reach,clicks,actions,cost_per_action_type','&date_preset='+p);console.log('INS_'+p,JSON.stringify(i.data||i));}
const ac=await g('act_1052812647719579','amount_spent,spend_cap,balance,account_status,disable_reason');console.log('ACCT',JSON.stringify(ac));
})();
