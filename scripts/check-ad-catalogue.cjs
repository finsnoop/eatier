// Run after a browser build with playwright-core and @electric-sql/pglite available.
// Only an ephemeral database is used. Payment and subscription providers are fixtures.
const { PGlite } = require('@electric-sql/pglite');
const { chromium } = require('playwright-core');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict');
const registry = require('../backend/services/adSpaceRegistry');
const { randomUUID } = require('node:crypto');
const db = new PGlite();
const user = { id: randomUUID(), role: 'business_owner', firstName: 'Sample', lastName: 'Owner', email: 'owner@example.invalid', account_status: 'active' };
user.userId = user.id;
const charges = [];
const routes = {};
function register(file) {
  const router = {};
  for (const method of ['get','post','put','patch','delete','use']) {
    router[method] = (route,...args) => { routes[method+' '+file+route] = args.at(-1); };
  }
  const dependencies = {
    express: { Router: () => router },
    '../config/database': db, '../middleware/auth': {},
    '../services/adSpaceRegistry': registry, '../services/adTrackingService': {},
    '../services/subscriptionService': { getUserPlanLimits: async () => ({advertising_credits: 10000}) },
    '../services/zapperService': { uuid: randomUUID, createSession: async data => {
      charges.push(data.amountZAR);
      return { sessionId: randomUUID(), redirectUrl: 'https://example.invalid/checkout' };
    }}
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../backend/routes/'+file),'utf8'), {
    require: id => dependencies[id], module: {}, process: {env:{}}, Date, URL,
    console: {log(){}, warn:console.warn, error:console.error}
  });
}
async function invoke(route, fields={}, status=200) {
  const res = { statusCode:200, set(){}, status(n){this.statusCode=n;return this;}, json(data){this.data=data;} };
  await routes[route]({user, body:{}, params:{}, query:{}, ...fields},res);
  assert.equal(res.statusCode,status,route+' '+JSON.stringify(res.data).slice(0,150));
  return res.data;
}
async function setup(){
  await db.exec(`
    CREATE TABLE ad_space_tiers(id uuid primary key default gen_random_uuid(), name text, display_name text, description text, currency text default 'ZAR', is_active boolean default true, sort_order int, base_price_daily numeric, base_price_weekly numeric, base_price_monthly numeric, cost_per_click numeric, cost_per_impression numeric, priority_weight int, rotation_speed_seconds int, supports_video boolean, supports_animation boolean, features jsonb, max_ads_per_rotation int, max_width int, max_height int);
    CREATE TABLE ad_placements(id uuid primary key default gen_random_uuid(), name text unique, display_name text, tier_id uuid, description text, position text, page_location text, width int, height int, aspect_ratio text, max_concurrent_ads int, rotation_interval_ms int, sort_order int, is_active boolean, custom_price_daily numeric, custom_price_weekly numeric, custom_price_monthly numeric);
    CREATE TABLE users(id uuid, email text, tenant_id uuid, first_name text,last_name text);
    CREATE TABLE businesses(id uuid, owner_id uuid, tenant_id uuid, business_name text, logo_url text, phone text, website text);
    CREATE TABLE ad_campaigns(id uuid default gen_random_uuid(), tenant_id uuid,user_id uuid,business_id uuid,tier_id uuid,placement_id uuid,title text, description text, headline text,body_text text,call_to_action text,cta_type text,cta_url text,cta_phone text,media_urls text[],video_urls text[],target_regions text[],target_locations text[],target_cities text[],currency text,total_budget numeric,daily_budget numeric,remaining_amount numeric,cpc numeric,cpm numeric,start_date timestamptz,end_date timestamptz,priority_score int,payment_required boolean,status text,is_active boolean,created_at timestamptz default now(),updated_at timestamptz,impressions int,clicks int,conversions int);
    CREATE TABLE payment_transactions(tenant_id uuid,user_id uuid,reference text,email text,amount numeric,currency text,status text,ad_campaign_id uuid,metadata jsonb);
    INSERT INTO ad_space_tiers(name,display_name,base_price_daily,base_price_weekly,base_price_monthly,sort_order,priority_weight,rotation_speed_seconds) VALUES
      ('basic','Basic',5,30,100,1,25,15),('standard','Standard',15,90,300,2,50,10),('premium','Premium',35,210,700,3,75,7),('featured','Featured',75,450,1500,4,100,5);
  `);
  await db.query('INSERT INTO users VALUES ($1,$2,gen_random_uuid())',[user.id,user.email]);
  for (const [key,s] of Object.entries(registry.AD_SPACES)){
    if(key==='grow_page') continue;
    const blog=key==='blog_list';
    await db.query(`INSERT INTO ad_placements(name,tier_id,position,page_location,width,height,rotation_interval_ms,is_active)
      SELECT $1 || name,id,$2,$3,$4,$5,$6,true FROM ad_space_tiers`,
      [key,s.positions[0],s.pageLocation==='any'?'all_pages':s.pageLocation,blog?728:s.width,blog?90:s.height,s.rotationIntervalMs]);
  }
  for (const file of ['059_full_width_header_rates','060_align_listing_placements','060_align_listing_placements']){
    await db.exec(fs.readFileSync(path.join(__dirname,'../backend/scripts/migrations/'+file+'.sql'),'utf8'));
  }
  for(const file of ['ads','business-ads','ads-public'])register(file);
}
async function check(){
  const tiers=await invoke('get ads/tiers');
  const inventory=await invoke('get ads/placements');
  assert.equal(tiers.count,4);
  assert.equal(inventory.count,44);
  for(const tier of tiers.tiers){
    const selection=await invoke('get ads/placements',{query:{tierId:tier.id}});
    const legacy=await invoke('get business-ads/placements/:tierId',{params:{tierId:tier.id}});
    assert.equal(selection.count,11);
    assert.equal(legacy.count,11);
    for(const slot of selection.placements){
      const match=legacy.placements.find(item=>item.id===slot.id);
      for(const k of ['price_daily','price_weekly','price_monthly','width','height'])assert.equal(match[k],slot[k]);
      if(slot.position==='header')for(const k of ['daily','weekly','monthly'])assert.equal(+slot['price_'+k],1.5*tier['base_price_'+k]);
      const body={tierId:tier.id,placementId:slot.id,title:'Sample restaurant',dailyBudget:+slot.price_daily,totalBudget:+slot.price_weekly,currency:'ZAR'};
      await invoke('post business-ads/my-ads',{body:{...body,dailyBudget:body.dailyBudget-1}},400);
      const result=await invoke('post business-ads/my-ads',{body},201);
      assert.equal(result.ad.placement_id,slot.id);
      assert.equal(charges.at(-1),body.totalBudget);
      assert.equal(result.paymentRequired,true);
    }
  }
  assert.equal(charges.length,44);
  const foreignBusiness = randomUUID();
  await db.query('INSERT INTO ad_campaigns(user_id,tenant_id,business_id,total_budget) VALUES(gen_random_uuid(),gen_random_uuid(),$1,900),($2,gen_random_uuid(),$1,600)', [foreignBusiness,user.id]);
  const denied = await invoke('get business-ads/stats',{query:{businessId:foreignBusiness}});
  assert.equal(Number(denied.total_ads),0);
  assert.equal(Number((await invoke('get business-ads/stats')).total_ads),44);
  await db.query('DELETE FROM ad_campaigns WHERE business_id = $1',[foreignBusiness]);
  const wrong={tierId:tiers.tiers[1].id,placementId:inventory.placements[0].id,title:'Mismatch',totalBudget:500,dailyBudget:100};
  await invoke('post business-ads/my-ads',{body:wrong},400);
  const ad=(await db.query('SELECT id FROM ad_campaigns LIMIT 1')).rows[0];
  await invoke('put business-ads/my-ads/:adId',{params:{adId:ad.id},body:wrong},400);
  await db.exec("UPDATE ad_campaigns SET payment_required=false, status='active',is_active=true");
  for(const [key,s] of Object.entries(registry.AD_SPACES)){
    const delivered=await invoke('get ads-public/placements/:placement',{params:{placement:key}});
    assert.equal(delivered.count,4,key);
    for(const row of delivered.ads){
      assert.equal(row.placement_width,s.width);
      assert.equal(row.placement_height,s.height);
      assert.ok(s.positions.includes(row.position));
      if(s.pageLocation!=='any')assert.equal(row.page_location,s.pageLocation);
    }
  }
  console.log('44 catalogue, campaign, checkout and delivery checks passed');
  return {tiers,inventory};
}
async function browserCheck({tiers,inventory}) {
  const browser=await chromium.launch({channel:'msedge'});
  const p=await browser.newPage({serviceWorkers:'block'});
  p.setDefaultTimeout(4000);
  try {
    const root=path.resolve('dist/itiyum/browser');
    await p.addInitScript(user=>{
      if(location.pathname.startsWith('/dashboard/')){
        localStorage.setItem('itiyum_user',JSON.stringify(location.pathname.includes('/user/') ? {...user,role:'normal_user'} : user));
        localStorage.setItem('itiyum_token','local-preview-only');
      }
    },user);
    await p.route('**/*',async r=>{
      const req=r.request(),u=new URL(req.url()),url=u.pathname;
      if(u.hostname!=='localhost')return r.abort();
      if(!url.startsWith('/api/')){
        const f=path.resolve(root,req.isNavigationRequest()?'index.html':url.slice(1));
        if(!f.startsWith(root+path.sep)||!fs.existsSync(f))return r.abort();
        return r.fulfill({path:f});
      }
      if(url==='/api/business-ads/my-ads'&&req.method()==='POST'){
        const json=await invoke('post business-ads/my-ads',{body:req.postDataJSON()},201);
        return r.fulfill({status:201,json});
      }
      const json=url==='/api/ads/tiers'?tiers:url==='/api/ads/placements'?inventory:
        url.includes('regions')?[{id:'1',code:'southern-africa',name:'Southern Africa'}]:
        url.includes('countries')?[{id:'2',code:'ZA',name:'South Africa'}]:
        url.includes('cities')?[]:{user,notifications:[],ads:[],subscription:{advertising_credits:10000,plan_name:'Test'}};
      return r.fulfill({json});
    });
    await p.goto('http://localhost/grow');
    await p.locator('.header-rates tbody tr').first().waitFor({state:'attached'});
    assert.equal(await p.locator('.placement-row').count(),11);
    assert.equal(await p.locator('.header-rates tbody tr').count(),44);
    await p.goto('http://localhost/dashboard/business/ads/create?tier=basic&period=week');
    await p.fill('#title','Sample restaurant');
    await p.fill('#description','A sample local restaurant campaign');
    const next=()=>p.getByRole('button',{name:'Next',exact:true}).click();
    await next();
    const cards=p.locator('.placement-card');
    await cards.first().waitFor();
    for(const i of [1,2,3,0]){
      await p.locator('.tier-card').nth(i).click();
      assert.equal(await cards.count(),11);
    }
    await cards.filter({hasText:'Header Banner'}).first().click();
    await next();
    await next();
    await next();
    assert.equal(Number(await p.inputValue('#totalBudget')),45);
    assert.equal(Number(await p.inputValue('#dailyBudget')),7.5);
    await next();
    const response=p.waitForResponse(r=>r.url().endsWith('/my-ads')&&r.request().method()==='POST');
    await p.locator('.launch-btn').click();
    assert.equal((await response).status(),201);
    assert.equal(charges.at(-1),45);
    console.log('Grow and campaign wizard passed');
    await p.route('**/api/discovery/places?*', r => r.fulfill({json:{places:[
      {name:'Sample Estate',address:'Stellenbosch',url:'https://maps.google.com/',sources:[]}
    ]}}));
    p.on('pageerror',e=>console.error(e.message.slice(0,120)));
    await p.goto('http://localhost/restaurants');
    await p.locator('app-regional-search summary').click();
    await p.selectOption('[name=category]','wine');
    await p.locator('app-regional-search [name=region]').pressSequentially('Stellenbosch');
    await p.getByRole('button',{name:'Search region'}).click();
    await p.getByText('Sample Estate').waitFor();
    await p.addInitScript(u => localStorage.setItem('itiyum_user', JSON.stringify(u)), {...user,role:'normal_user'});
    const thread={id:'one',participants:[{user_id:'peer',first_name:'Alex',last_name:'West'}],last_message_at:new Date().toISOString()};
    const messages=[{id:'start',sender_id:'peer',conversation_id:'one',content:'Lunch plans',created_at:thread.last_message_at}];
    await p.route('**/api/messaging/**',async r=>{
      const req=r.request(), url=new URL(req.url()).pathname;
      if(url.endsWith('/messages') && req.method()==='POST'){
        const body=req.postDataJSON();
        messages.push({id:'answer',conversation_id:'one',sender_id:user.id,content:body.content,
          reply_to_message_id:body.replyToMessageId,created_at:thread.last_message_at});
        return r.fulfill({json:{data:messages.at(-1)}});
      }
      return r.fulfill({json:{conversations:[thread],requests:[],messages}});
    });
    await p.goto('http://localhost/dashboard/user/messages');
    await p.locator('.conv-card').first().click();
    assert.equal(await p.locator('a[href*="/ads"]').count(),0);
    await p.getByRole('button',{name:'Reply',exact:true}).first().click();
    await p.fill('textarea.msg-input','See you at noon');
    await p.press('textarea.msg-input','Enter');
    await p.locator('.msg.my blockquote').waitFor();
    assert.equal(messages[1].reply_to_message_id,'start');
    await p.setViewportSize({width:390,height:844});
    await p.fill('textarea.msg-input','Later');
    await p.locator('.chat-back').click();
    await p.locator('.conv-card').first().click();
    assert.equal(await p.inputValue('textarea.msg-input'),'Later');
    console.log('Regional discovery, normal user sidebar, chat reply and mobile draft passed');
  }catch(e){console.error(p.url(),(await p.locator('body').innerText()).slice(-800));throw e}
  finally{await browser.close()}
}
setup().then(check).then(browserCheck).finally(()=>db.close());
