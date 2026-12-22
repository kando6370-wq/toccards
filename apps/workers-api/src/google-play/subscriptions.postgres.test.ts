import { URL } from "node:url";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { generateKeyPairSync, sign as rsaSign } from "node:crypto";
import { hashPassword, signAccessToken } from "@kando/auth-core";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { app } from "../app";
import type { Env } from "../env";
import { PGliteDatabase } from "../test-support/pglite-database";
import { insertPlatformSession } from "./session-build";
import { accountRef, syncPurchase } from "./purchases";
import { googlePlayAccess, googlePlayScope } from "./access";
import { orderFacts, syncOrder } from "./orders";
import { pullPlayNotifications } from "../linux/google-play-pull";
import { processPlayInbox } from "./notifications";
import { reconcileOrderId, scanVoidedPage } from "./reconcile";
import { playDigest } from "./publisher";
import { reserveScanQuota, settleScanQuota } from "../scan/quota";

let db: PGliteDatabase, env: Env, scope: string;
const now = new Date(), past = new Date(now.getTime()-10*86400_000).toISOString(), future = new Date(now.getTime()+86400_000).toISOString();
const owner = { platform: "android", owner_id: "android", owner_type: "user", user_id: "identity", data_space_id: "android", session_id: "new-install" } as const;
const plan = { productId: "premium", offerDetails: { basePlanId: "monthly" }, autoRenewingPlan: { autoRenewEnabled: true }, expiryTime: future, latestSuccessfulOrderId: "GPA.fixture..1" };
let reference: string, acknowledgements = 0, state = "ACTIVE", testPurchase = false;
const token = "verified-fixture-token", usd = (units: string, nanos: number) => ({ currencyCode: "USD", units, nanos });
const order = { orderId: plan.latestSuccessfulOrderId, purchaseToken: token, total: usd("4",990000000), orderHistory: {
  processedEvent: {eventTime: now.toISOString()}, partialRefundEvents: [{state:"PROCESSED_SUCCESSFULLY",processTime:future, refundDetails:{total:usd("1",0)}}],
} };
let fixtureResponse: ((url: string) => Response | Promise<Response> | undefined) | undefined;
beforeEach(() => { fixtureResponse = undefined; });
beforeAll(async () => {
  db = await PGliteDatabase.create();
  for (const name of ["0000_business_schema", "0001_price_domain", "0006_mutation_lock", "0014_subscription_display_config", "0018_platform_account_isolation", "0019_google_play_subscriptions", "0020_google_play_first_charge", "0021_google_play_notification_details", "0022_google_play_guest_owners", "0024_drop_google_play_test_space", "0025_google_play_session_inventory"]) {
    await db.exec(readFileSync(new URL(`../db/postgres/migrations/${name}.sql`, import.meta.url), "utf8"));
  }
  const key = generateKeyPairSync("rsa", {modulusLength:2048}).privateKey.export({format:"pem",type:"pkcs8"}).toString();
  env = { DB: db, APP_ENVIRONMENT: "development", GOOGLE_PLAY_PACKAGE_NAME: "com.example.fixture", GOOGLE_PLAY_TOKEN_HASH_KEY:"A".repeat(43),
    GOOGLE_PLAY_ENCRYPTION_KEYS:`first:${"B".repeat(43)}`, GOOGLE_PLAY_PUBLISHER_EMAIL:"fixture@invalid.example",GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY:key,
    JWT_SECRET:"independent-play-integration-fixture-jwt",CACHE_KV:{} as KVNamespace };
  scope = googlePlayScope(env)!;
  await db.query(`INSERT INTO "user"(id,email,created_at,updated_at) VALUES ('identity','fixture@example.invalid',$1,$1)`, [past]);
  await db.query(`INSERT INTO platform_account(id,user_id,platform,created_at,updated_at) VALUES ('ios','identity','ios',$1,$1),('android','identity','android',$2,$2)`,[past,now.toISOString()]);
  await db.query(`SELECT google_play_prepare_rollout($1,$2,222)`,[scope,past]);
  const sessionSql = `INSERT INTO session(id,owner_type,owner_id,user_id,platform,refresh_token,expires_at,created_at) VALUES (?,'user',?,'identity',?,?,?,?)`;
  for(const [id, space, platform, version] of [["new-install","android","android",222],["old-install","android","android",221],["apple","ios","ios",0]] as const) {
    await insertPlatformSession(db, version ? { package_name:env.GOOGLE_PLAY_PACKAGE_NAME!,version_code:version,certificate_digest:"test",verified_at:now.toISOString() } : undefined,
      sessionSql,id,space,platform,id,future,past).run();
  }
  await db.query(`UPDATE google_play_rollout SET metering_enabled=true,sales_enabled=true WHERE scope=$1`,[scope]);
  await db.query(`INSERT INTO google_play_product(scope,product_id,base_plan_id,revenue_event) VALUES($1,'premium','monthly','android_month')`,[scope]);
  reference = await accountRef(env,scope,owner.owner_id);
  vi.stubGlobal("fetch",vi.fn(async (url: string) => {
    const override = fixtureResponse?.(url);
    if (override) return override;
    if (url === "https://oauth2.googleapis.com/token") return Response.json({access_token:"fixture-google-auth",expires_in:3600});
    if (url.includes("/basePlans/monthly/offers?")) return Response.json({subscriptionOffers:[]});
    if (url.includes("/subscriptions?")) return Response.json({subscriptions:[{packageName:env.GOOGLE_PLAY_PACKAGE_NAME, productId:"premium", basePlans:[{basePlanId:"monthly",state:"ACTIVE",autoRenewingBasePlanType:{},regionalConfigs:[{regionCode:"US",newSubscriberAvailability:true}]}]}]});
    if (url.includes("/orders/")) return Response.json(order);
    if (url.endsWith(":acknowledge")) { acknowledgements++; return new Response(null,{status:204}); }
    if (!url.includes("/purchases/subscriptionsv2/tokens/")) throw new Error("Unexpected network request");
    return Response.json({ kind:"androidpublisher#subscriptionPurchaseV2",subscriptionState:`SUBSCRIPTION_STATE_${state}`,
      acknowledgementState:acknowledgements || testPurchase ? "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" : "ACKNOWLEDGEMENT_STATE_PENDING",
      ...(testPurchase ? {testPurchase:{}} : {}),externalAccountIdentifiers:{obfuscatedExternalAccountId:reference},lineItems:[plan] });
  }));
});
afterAll(async () => {vi.unstubAllGlobals(); await db?.close();});
async function request(path: string, session: string, store: string, init: RequestInit = {}) {
  const auth = await signAccessToken({owner_type:"user",owner_id:store,session_id:session},env.JWT_SECRET);
  return app.request(`/api/v1/${path}`,{...init, headers:{Authorization:`Bearer ${auth}`,"Content-Type":"application/json", ...init.headers}},env);
}
function reserveAndroidScan(requestId: string) {
  return request("scan/quota/reserve", "new-install", "android", {
    method: "POST", headers: { "Idempotency-Key": requestId }, body: JSON.stringify({ request_id: requestId }),
  });
}
it("meters opt-in dev beta sessions across paywalls without treating a sideload as a licensed sale", async () => {
  const beta = { ...env, GOOGLE_PLAY_PACKAGE_NAME: "com.kando.kandoApp.beta", ANDROID_INTEGRITY_ALLOW_DEVELOPMENT: "true" };
  const headers = { Authorization: `Bearer ${await signAccessToken({owner_type:"user",owner_id:"android",session_id:"new-install"},env.JWT_SECRET)}`,
    "Content-Type":"application/json", "X-Play-Dev-Metering":"1" };
  const call = (path: string, init: RequestInit = {}) => app.request(`/api/v1/${path}`, {...init, headers}, beta);
  const policy = await (await call("entitlements/google/play")).json();
  expect(policy).toMatchObject({data:{access_policy:"metered",premium:false,sales_available:false,account_ref:null,verified_build:null}});
  expect(await (await call("scan/quota")).json()).toMatchObject({data:{limit:10,remaining:10,unlimited:false}});
  expect((await call("portfolio/performance")).status).toBe(403);
  await db.query(`INSERT INTO portfolio_folder(id,owner_type,owner_id,name,is_default,created_at,updated_at)
    VALUES ('beta-default','user','android','Main',1,$1,$1)`, [past]);
  try {
    const folder = (name:string) => call("portfolio/folders", {method:"POST",body:JSON.stringify({name})});
    expect((await folder("First custom")).status).toBe(201);
    expect(await (await folder("Second custom")).json()).toMatchObject({error:{code:"PREMIUM_REQUIRED"}});
  } finally { await db.query("DELETE FROM portfolio_folder WHERE owner_id='android'"); }
  for (const isolated of [{...beta,APP_ENVIRONMENT:"production"}, {...beta,GOOGLE_PLAY_PACKAGE_NAME:"com.other.beta"}]) {
    const r = await app.request("/api/v1/entitlements/google/play", {headers}, isolated);
    expect(await r.json()).toMatchObject({data:{access_policy:"free_launch",sales_available:false}});
  }
  expect((await googlePlayAccess(beta,owner)).access_policy).toBe("free_launch");
  const betaScope = googlePlayScope(beta)!;
  await db.query("SELECT google_play_prepare_rollout($1,$2,222)", [betaScope,past]);
  try {
    expect(await (await call("entitlements/google/play")).json()).toMatchObject({data:{access_policy:"free_launch",sales_available:false}});
    await db.query("UPDATE google_play_rollout SET metering_enabled=true,sales_enabled=true WHERE scope=$1",[betaScope]);
    expect(await (await call("entitlements/google/play")).json()).toMatchObject({data:{access_policy:"metered",sales_available:false}});
    await db.query("INSERT INTO google_play_legacy_space(scope,owner_type,owner_id,created_at) VALUES($1,'user','android',$2)",[betaScope,past]);
    expect(await (await call("entitlements/google/play")).json()).toMatchObject({data:{access_policy:"legacy_free",premium:false,sales_available:false}});
    expect(await (await call("scan/quota")).json()).toMatchObject({data:{unlimited:true}});
    await db.query("UPDATE google_play_session_build SET package_name=$1 WHERE session_id='new-install'",[beta.GOOGLE_PLAY_PACKAGE_NAME]);
    expect(await (await call("entitlements/google/play")).json()).toMatchObject({data:{access_policy:"legacy_free",can_purchase:true,premium:false,account_ref:expect.any(String)}});
    expect(await (await call("google-play/catalog?placement=page&presentation=1")).json()).toMatchObject({data:{status:"unconfigured"}});
    expect(await (await call("scan/quota")).json()).toMatchObject({data:{unlimited:true}});
    await db.query("UPDATE google_play_rollout SET sales_enabled=false WHERE scope=$1",[betaScope]);
    expect(await (await call("entitlements/google/play")).json()).toMatchObject({data:{access_policy:"legacy_free",can_purchase:false,account_ref:null}});
  } finally {
    await db.query("UPDATE google_play_session_build SET package_name=$1 WHERE session_id='new-install'",[env.GOOGLE_PLAY_PACKAGE_NAME!]);
    await db.query("DELETE FROM google_play_legacy_space WHERE scope=$1",[betaScope]);
    await db.query("DELETE FROM google_play_rollout WHERE scope=$1",[betaScope]);
  }
});
it("meters only the approved build on this device and never charges historical free scans to a new cohort",async () => {
  expect((await googlePlayAccess(env,{...owner,session_id:"old-install"})).access_policy).toBe("free_launch");
  expect((await googlePlayAccess(env,owner)).access_policy).toBe("metered");
  const legacy = await reserveScanQuota(db,owner,"old-reservation","free",now,{unlimited:true,startProcessing:false});
  expect(legacy.status).toBe("reserved");
  for(let i=0;i<9;i++) {
    expect((await reserveScanQuota(db,owner,`new-${i}`,"free",now,{cohort:scope})).status).toBe("reserved");
    await settleScanQuota(db,owner,`new-${i}`,"consumed",null,null,now,scope);
  }
  const tenth = crypto.randomUUID();
  const lastFreeSlot = await reserveAndroidScan(tenth);
  expect([lastFreeSlot.status, await lastFreeSlot.json()]).toMatchObject([200, {
    data: { quota: { access: "free", unlimited: false, limit: 10, consumed: 9, reserved: 1, remaining: 0 } },
  }]);
  await settleScanQuota(db, owner, tenth, "consumed", null, null, new Date(), scope);
  const exhausted = await reserveAndroidScan(crypto.randomUUID());
  expect([exhausted.status, await exhausted.json()]).toMatchObject([403, {
    error: { code: "SCAN_QUOTA_EXHAUSTED" }, quota: { consumed: 10, remaining: 0 },
  }]);
  expect((await reserveScanQuota(db,owner,"old-reservation","free",now,{cohort:scope})).status).toBe("reserved");
});
it("verifies against Play, delivers only to the bound Android space and keeps repeat verification and refunds idempotent",async () => {
  const id = crypto.randomUUID(), args={method:"POST",headers:{"Idempotency-Key":id},body:JSON.stringify({purchase_token:token})};
  expect((await request("entitlements/google/verify","apple","ios",args)).status).toBe(403);
  await db.query(`INSERT INTO portfolio_folder(id,owner_type,owner_id,name,is_default,created_at,updated_at)
    VALUES ('play-home','user','android','Main',1,$1,$1)`, [now.toISOString()]);
  const ready = await request("entitlements/google/play", "new-install", "android");
  expect(await ready.json()).toMatchObject({data:{can_purchase:true,premium:false,account_ref:reference}});
  const performance = () => request("portfolio/performance", "new-install", "android");
  const locked = await performance();
  expect([locked.status, await locked.json()]).toMatchObject([403, { error: { code: "PREMIUM_REQUIRED" } }]);
  const first = await request("entitlements/google/verify","new-install","android",args);
  expect([first.status,await first.json()]).toMatchObject([200,{data:{premium:true}}]);
  expect((await request("entitlements/google/verify","new-install","android",args)).status).toBe(200);
  expect(acknowledgements).toBe(1);
  expect((await request("entitlements/google/verify","new-install","android",{...args,body:JSON.stringify({purchase_token:"other"})})).status).toBe(409);
  expect((await googlePlayAccess({...env,APP_ENVIRONMENT:"production"},owner)).premium).toBe(false);
  await expect(syncPurchase(env,scope,token,"different-space")).rejects.toMatchObject({code:"GOOGLE_PLAY_OWNER_CONFLICT"});
  expect((await googlePlayAccess(env,owner)).premium).toBe(true);
  const unlocked = await performance();
  expect([unlocked.status, await unlocked.json()]).toMatchObject([200, { data: { item_count: 0 } }]);
  const premiumScan = await reserveAndroidScan(crypto.randomUUID());
  expect([premiumScan.status, await premiumScan.json()]).toMatchObject([200, {
    data: { quota: { access: "premium", unlimited: true } },
  }]);
  await syncOrder(env,scope,"live",order.orderId);
  await syncOrder(env,scope,"live",order.orderId);
  expect((await db.query(`SELECT kind,usd_micros::int FROM google_play_order_event ORDER BY event_at`)).rows).toEqual([{kind:"charge",usd_micros:4990000},{kind:"refund",usd_micros:1000000}]);
  expect((await db.query('SELECT COUNT(*)::int AS n FROM billing_purchase_chain')).rows).toEqual([{n:0}]);
  state="ON_HOLD";
  expect((await syncPurchase(env,scope,token,owner.owner_id)).premium).toBe(false);
  state="CANCELED";
  expect((await syncPurchase(env,scope,token,owner.owner_id)).premium).toBe(true);
});
it("grants verified test purchases to their bound account on purchase and restore", async () => {
  testPurchase = true; state = "ACTIVE";
  try {
    for (const action of ["purchase", "restore"]) {
      const response = await request("entitlements/google/verify", "new-install", "android", { method:"POST",
        headers:{"Idempotency-Key":crypto.randomUUID()}, body:JSON.stringify({purchase_token:"test-purchase"}) });
      expect([response.status, await response.json()], action).toMatchObject([200, {data:{premium:true}}]);
    }
    expect((await googlePlayAccess(env,owner)).premium).toBe(true);
    await expect(syncPurchase(env,scope,"test-purchase","different-space")).rejects.toMatchObject({code:"GOOGLE_PLAY_OWNER_CONFLICT"});
    const hash = await playDigest(env,scope,"token","test-purchase");
    expect((await db.query("SELECT store_kind,token_encrypted FROM google_play_purchase WHERE token_hash=$1",[hash])).rows[0])
      .toMatchObject({store_kind:"test",token_encrypted:expect.not.stringContaining("test-purchase")});
  } finally { testPurchase = false; }
});
it("meters legacy spaces on build 244 across guest and email login without moving the Play order", async () => {
  const pkg = 'com.fixture.current', certificate = 'A'.repeat(43);
  const bindings = { ...env, GOOGLE_PLAY_PACKAGE_NAME:pkg, ANDROID_PLAY_PACKAGE_NAME:pkg,
    ANDROID_PLAY_CERTIFICATE_SHA256_DIGESTS:certificate, ANDROID_PLAY_SERVICE_ACCOUNT_EMAIL:'current@fixture.invalid',
    ANDROID_PLAY_SERVICE_ACCOUNT_PRIVATE_KEY:env.GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY };
  const target = googlePlayScope(bindings)!, guest = 'current-guest';
  const receipt = 'guest-current-purchase', purchaseOwner = 'guest:'+guest;
  await db.query("INSERT INTO anonymous_account(id,device_id,platform,status,created_at) VALUES($1,$1,'android','active',$2)", [guest,past]);
  await db.query('SELECT google_play_prepare_rollout($1,$2,222)',[target,past]);
  await db.query('UPDATE google_play_rollout SET metering_enabled=true WHERE scope=$1',[target]);
  await db.query("INSERT INTO google_play_legacy_space(scope,owner_type,owner_id,created_at) VALUES($1,'anonymous',$2,$3),($1,'user','android',$3)",[target,guest,past]);
  const build = {package_name:pkg, version_code:244, certificate_digest:certificate, verified_at:past};
  await insertPlatformSession(db,build,"INSERT INTO session(id,owner_type,owner_id,platform,refresh_token,expires_at,created_at) VALUES(?,'anonymous',?,'android',?,?,?)",guest,guest,guest,future,past).run();
  const password = 'current-fixture-password';
  await db.query('UPDATE "user" SET password_hash=$1 WHERE id=\'identity\'',[await hashPassword(password)]);
  await db.query("INSERT INTO google_play_product(scope,product_id,base_plan_id,revenue_event) VALUES($1,'premium','monthly','current')",[target]);
  await db.query("INSERT INTO portfolio_folder(id,owner_type,owner_id,name,is_default,created_at,updated_at) SELECT 'current-home','user','android','Main',1,$1,$1 WHERE NOT EXISTS (SELECT 1 FROM portfolio_folder WHERE owner_type='user' AND owner_id='android' AND is_default=1)",[past]);
  const buyerRef = await accountRef(bindings,target,purchaseOwner);
  const nonce = 'current-request-nonce', device = 'test-installation';
  let requestHash = '', purchaseState = 'ACTIVE';
  fixtureResponse = url => url.includes(':decodeIntegrityToken') ? Response.json({tokenPayloadExternal:{
    requestDetails:{requestPackageName:pkg,requestHash,timestampMillis:String(Date.now())},
    appIntegrity:{appRecognitionVerdict:'PLAY_RECOGNIZED',packageName:pkg,certificateSha256Digest:[certificate],versionCode:'244'},
    deviceIntegrity:{deviceRecognitionVerdict:['MEETS_DEVICE_INTEGRITY']},accountDetails:{appLicensingVerdict:'LICENSED'}}}) :
    url.includes('/subscriptionsv2/tokens/') ? Response.json({kind:'androidpublisher#subscriptionPurchaseV2',
      subscriptionState:'SUBSCRIPTION_STATE_'+purchaseState, acknowledgementState:'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
      externalAccountIdentifiers:{obfuscatedExternalAccountId:buyerRef},lineItems:[{...plan,latestSuccessfulOrderId:'GPA.current'}]}) : undefined;
  const guestJwt = await signAccessToken({owner_type:'anonymous',owner_id:guest,session_id:guest},env.JWT_SECRET);
  let emailJwt: string;
  async function call(session: string, body?: object, path = 'entitlements/google/play') {
    const jwt = session === guest ? guestJwt : emailJwt;
    return app.request('/api/v1/'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined},bindings);
  }
  async function snapshot(session: string, tokens: string[], revision: number, signedTokens = tokens) {
    const content = [device,'android',nonce,session,'current-purchases',String(revision),...signedTokens].join('\n');
    requestHash = Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content))).toString('base64url');
    return call(session,{session_id:session,purchase_tokens:tokens,expected_revision:revision,device_id:device,request_nonce:nonce,integrity_token:'proof'});
  }
  expect(await syncPurchase(bindings,target,receipt,purchaseOwner)).toMatchObject({premium:true});
  expect(await (await call(guest)).json()).toMatchObject({data:{premium:true}});
  const newGuestHeaders = new Headers({'X-Play-Current-Purchases':'1'});
  expect((await googlePlayAccess(bindings,{...owner,owner_type:'anonymous',user_id:null,owner_id:guest,data_space_id:guest,session_id:guest},newGuestHeaders)).premium).toBe(false);
  const login = await call(guest,{email:'fixture@example.invalid',password,platform:'android'},'auth/login');
  expect(login.status).toBe(200);
  const {data: signedIn} = await login.json() as {data:{access_token:string;refresh_token:string}};
  emailJwt = signedIn.access_token;
  const {data: {installation_binding: email}} = await (await call('user')).json() as {data:{installation_binding:string}};
  const loggedIn = await snapshot(email,[receipt],0);
  expect(loggedIn.status).toBe(200);
  expect(await loggedIn.json()).toMatchObject({data:{premium:true,inventory_revision:1}});
  expect((await call(email,undefined,'portfolio/performance')).status).toBe(200);
  expect(await (await snapshot(email,[],1)).json()).toMatchObject({data:{premium:false,inventory_revision:2,access_policy:'metered',verified_build:244}});
  expect(await (await call(email,undefined,'scan/quota')).json()).toMatchObject({data:{access:'free',unlimited:false,limit:10}});
  expect((await call(email,undefined,'portfolio/performance')).status).toBe(403);
  expect((await snapshot(email,[receipt],1)).status).toBe(409);
  expect((await snapshot(email,[receipt],2,['different-token'])).status).toBe(403);
  expect(await (await call(email)).json()).toMatchObject({data:{premium:false}});
  expect(await (await snapshot(guest,[],0)).json()).toMatchObject({data:{premium:false,access_policy:'metered'}});
  expect(await (await snapshot(guest,[receipt],1)).json()).toMatchObject({data:{premium:true}});
  expect(await (await call(email)).json()).toMatchObject({data:{premium:false}});
  expect((await call(email,{refresh_token:signedIn.refresh_token},'auth/logout')).status).toBe(200);
  expect((await call(email)).status).toBe(401);
  expect(await (await call(guest)).json()).toMatchObject({data:{premium:true}});
  const previousResponse = fixtureResponse;
  let release!: () => void, started!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const checking = new Promise<void>(resolve => { started = resolve; });
  fixtureResponse = async url => {
    if (url.includes('/subscriptionsv2/tokens/')) { started(); await pending; }
    return previousResponse(url) ?? Response.json({access_token:'fixture-google-auth',expires_in:3600});
  };
  const slow = snapshot(guest,[receipt],2);
  await checking;
  try {
    expect(await (await snapshot(guest,[],3)).json()).toMatchObject({data:{premium:false}});
  } finally { release(); }
  expect((await slow).status).toBe(409);
  expect(await (await call(guest)).json()).toMatchObject({data:{premium:false}});
  fixtureResponse = previousResponse;
  expect(await (await snapshot(guest,[receipt],4)).json()).toMatchObject({data:{premium:true}});
  purchaseState='ON_HOLD';
  await syncPurchase(bindings,target,receipt);
  expect(await (await call(guest)).json()).toMatchObject({data:{premium:false}});
  expect((await db.query('SELECT owner_id FROM google_play_order WHERE scope=$1',[target])).rows).toEqual([{owner_id:purchaseOwner}]);
});

it("clips a final refund to the unpaid balance and preserves previously processed partial refunds",() => {
  const facts=orderFacts({...order,orderHistory:{...order.orderHistory,refundEvent:{eventTime:future,refundDetails:{total:order.total}}}},order.orderId);
  expect(facts.events.map(item=>item.amount)).toEqual([4990000,1000000,3990000]);
});
it("opens the Google admin pages in the Linux dev template before any Play credentials or purchases exist", async () => {
  const sample = parseEnv(readFileSync(new URL("../../../../deploy/linux/.env.example", import.meta.url), "utf8"));
  const beta: Env = { ...sample, DB: db, CACHE_KV: env.CACHE_KV, JWT_SECRET: env.JWT_SECRET };
  const email = "beta-reports@example.invalid", password = "report-fixture";
  await db.prepare("INSERT INTO admin_user(id,email,password_hash,role,status,created_at) VALUES('beta-reports',?,?,'operator','active',?)")
    .bind(email, await hashPassword(password), past).run();
  const login = await app.request("/api/v1/admin/auth/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({email, password}) }, beta);
  expect(login.status).toBe(200);
  const {data} = await login.json() as { data: { access_token: string } };
  const headers = { Authorization: `Bearer ${data.access_token}` };
  const betaScope = "development:google_play:com.kando.kandoApp.beta";
  const pages = {
    notifications: { scope: betaScope, total: 0, rows: [] }, "notifications/options": { kinds: [], skus: [] },
    products: { scope: betaScope, approved: [], catalog: null }, configs: { scope: betaScope, rows: [] },
    orders: { scope: betaScope, rows: [], summary: { order_count: 0 } },
  };
  for (const [path, expected] of Object.entries(pages)) {
    const response = await app.request(`/api/v1/admin/google-play/${path}`, {headers}, beta);
    expect(response.status, path).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: expected });
  }
  expect(await googlePlayAccess(beta, owner)).toMatchObject({ access_policy: "free_launch", sales_available: false, can_purchase: false });
  const refresh = (bindings: Env) => app.request("/api/v1/admin/google-play/products?refresh=1", {headers}, bindings);
  const network = vi.mocked(fetch);
  network.mockClear();
  for (const incomplete of [beta, {...beta, GOOGLE_PLAY_PUBLISHER_EMAIL: env.GOOGLE_PLAY_PUBLISHER_EMAIL},
    {...beta, GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY: env.GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY}]) {
    const response = await refresh(incomplete);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({success:false, error:{code:"GOOGLE_PLAY_PUBLISHER_NOT_CONFIGURED"}});
  }
  expect(network).not.toHaveBeenCalled();

  const configured = {...beta, GOOGLE_PLAY_PUBLISHER_EMAIL: env.GOOGLE_PLAY_PUBLISHER_EMAIL, GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY: env.GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY};
  const listUrl = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/" + beta.GOOGLE_PLAY_PACKAGE_NAME + "/subscriptions?pageSize=100";
  fixtureResponse = url => url === listUrl ? new Response(null, {status:403}) : undefined;
  const denied = await refresh(configured);
  expect(denied.status).toBe(503);
  expect(await denied.json()).toMatchObject({success:false, error:{code:"GOOGLE_PLAY_PUBLISHER_PERMISSION"}});
  for (const page of [Response.json({}), new Response(null, {status:204})]) {
    fixtureResponse = url => url === listUrl ? page : undefined;
    const empty = await refresh(configured);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({success:true, data:{scope:betaScope, catalog:[]}});
  }
  fixtureResponse = url => url === listUrl ? Response.json(null) : undefined;
  const malformed = await refresh(configured);
  expect(malformed.status).toBe(503);
  expect(await malformed.json()).toMatchObject({error:{code:"GOOGLE_PLAY_CATALOG_UNAVAILABLE"}});
  fixtureResponse = url => url.includes("/basePlans/monthly/offers?") ? new Response(null, {status:204}) : undefined;
  const populated = await refresh(env);
  expect(populated.status).toBe(200);
  expect(await populated.json()).toMatchObject({data:{scope, catalog:[{product_id:"premium",base_plan_id:"monthly",offer_id:"",countries:["US"]}]}});
});

it("publishes approved Google placements with scoped role checks, revisions and an idempotent audit, leaving Apple configuration independent",async()=>{
  for(const role of ["super_admin","operator"]){
    await db.prepare(`INSERT INTO admin_user(id,email,password_hash,role,status,created_at) VALUES(?,?,?,?,'active',?)`)
      .bind(role,`${role}@example.invalid`,await hashPassword("test-only-password"),role,past).run();
  }
  async function adminToken(name:string){
    const res=await app.request('/api/v1/admin/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:`${name}@example.invalid`,password:'test-only-password'})},env);
    expect(res.status).toBe(200); return (await res.json() as {data:{access_token:string}}).data.access_token;
  }
  const operator=await adminToken('operator'), admin=await adminToken('super_admin');
  const call=(path:string,bearer:string,body?:unknown)=>app.request(`/api/v1/admin/google-play/${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${bearer}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})},env);
  const product={product_id:'premium',base_plan_id:'monthly',offer_id:'',revenue_event:'card_android_month',reason:'monthly plan fixture',request_id:crypto.randomUUID(),expected_revision:1};
  expect((await call('products',operator,product)).status).toBe(403);
  expect((await call('products',admin,product)).status).toBe(200);
  expect((await call('products',admin,product)).status).toBe(200);
  expect((await call('products',admin,{...product,expected_revision:1,request_id:crypto.randomUUID()})).status).toBe(409);
  const draft={placement:'page',operation:'save',expected_revision:0,request_id:crypto.randomUUID(),reason:'display fixture',draft:{title:'Premium',plans:[{...product,label:'Monthly',is_default:true}]}};
  expect((await call('configs',operator,draft)).status).toBe(200);
  expect((await call('configs',operator,{...draft,operation:'enable',request_id:crypto.randomUUID(),expected_revision:1})).status).toBe(200);
  const catalog=await request('google-play/catalog','new-install','android');
  expect(await catalog.json()).toMatchObject({data:{status:'configured',config:{title:'Premium'}}});
  const legacyGoogle=await app.request('/api/v1/subscription-supported-products?platform=google',{},env);
  expect(await legacyGoogle.json()).toMatchObject({data:{products:[]}});
  const list=await call('orders?store_kind=live',operator);
  expect(await list.json()).toMatchObject({data:{scope,summary:{order_count:1,active_chains:1,gross_usd_micros:4990000,refund_usd_micros:1000000,net_usd_micros:3990000}}});
  const testOrders=await call('orders?store_kind=test',operator);
  expect(await testOrders.json()).toMatchObject({data:{scope,summary:{active_chains:1},rows:[{store_kind:'test'}]}});
  const exported=await call('orders/export?store_kind=live',operator);
  expect(exported.status).toBe(200); expect(new Uint8Array(await exported.arrayBuffer()).slice(0,2)).toEqual(new Uint8Array([80,75]));
});

it("authenticates the Pub/Sub sender and uses the current store state for duplicate and out-of-order messages", async () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const audience = "https://api.example.invalid/google-play/notifications";
  const email = "push@fixture.invalid", topic = "projects/fixture/topics/play";
  const pushEnv = { ...env, GOOGLE_PLAY_PUSH_EMAIL: email, GOOGLE_PLAY_PUSH_AUDIENCE: audience,
    GOOGLE_PLAY_PUSH_SUBSCRIPTION: "projects/fixture/subscriptions/play", GOOGLE_PLAY_TOPIC: topic };
  fixtureResponse = url => url.endsWith("/oauth2/v3/certs")
    ? Response.json({ keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "fixture", alg: "RS256" }] }) : undefined;
  function signed(aud = audience, principal = email) {
    const iat = Math.floor(Date.now() / 1000);
    const encode = (part: unknown) => Buffer.from(JSON.stringify(part)).toString("base64url");
    const data = encode({ alg: "RS256", typ: "JWT", kid: "fixture" }) + "." + encode({ iss: "https://accounts.google.com",
      aud, email: principal, email_verified: true, iat, exp: iat + 300 });
    return data + "." + rsaSign("RSA-SHA256", Buffer.from(data), keys.privateKey).toString("base64url");
  }
  const push = (id: string, event: object, bearer = signed(), time = now.getTime()) => app.request("/api/v1/google-play/notifications", {
    method: "POST", headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: pushEnv.GOOGLE_PLAY_PUSH_SUBSCRIPTION, message: { messageId: id,
      data: Buffer.from(JSON.stringify({ packageName: env.GOOGLE_PLAY_PACKAGE_NAME, eventTimeMillis: String(time), ...event })).toString("base64") } }),
  }, pushEnv);
  const change = { subscriptionNotification: { notificationType: 3, purchaseToken: token } };
  expect((await push("bad-audience", change, signed("another-service"))).status).toBe(401);
  expect((await push("bad-principal", change, signed(audience, "other@fixture.invalid"))).status).toBe(401);
  expect((await push("probe", { testNotification: {} })).status).toBe(204);
  expect((await push("review", { pendingRefundReviewNotification: { orderId: order.orderId } })).status).toBe(204);
  expect((await push("newer", change)).status).toBe(204);
  expect((await push("newer", change)).status).toBe(204);
  expect((await push("older", { subscriptionNotification: { notificationType: 13, purchaseToken: token } }, signed(), now.getTime()-60_000)).status).toBe(204);
  state = "ACTIVE";
  const later = new Date(Date.now()+1000);
  await processPlayInbox(pushEnv, scope, later);
  await processPlayInbox(pushEnv, scope, later);
  expect((await db.query("SELECT message_id,state,attempts FROM google_play_inbox WHERE topic=$1 ORDER BY message_id", [topic])).rows).toEqual([
    { message_id:"newer", state:"processed", attempts:1 }, { message_id:"older", state:"processed", attempts:1 },
    { message_id:"probe", state:"received_test", attempts:0 }, { message_id:"review", state:"quarantined", attempts:0 },
  ]);
  expect((await googlePlayAccess(env, owner)).premium).toBe(true);

  // These share numeric types with subscriptions. Persist diagnostics without enqueueing a subscription or exposing credentials.
  const inboxCount = await db.query("SELECT COUNT(*)::int AS n FROM google_play_order_event");
  const oneTime = {version:"1.0", notificationType:2, sku:"pack.one", purchaseToken:token, obfuscatedAccountId:"private-account"};
  expect((await push("product", {oneTimeProductNotification:oneTime})).status).toBe(204);
  expect((await push("product", {oneTimeProductNotification:{...oneTime, notificationType:1}})).status).toBe(204);
  expect((await push("mixed", {...change, oneTimeProductNotification:oneTime})).status).toBe(422);
  for (const refundType of [1,2]) {
    expect((await push("void-" + refundType, {voidedPurchaseNotification:{productType:2, refundType, orderId:order.orderId, purchaseToken:token}})).status).toBe(204);
  }
  expect((await push("chargeback", {pendingRefundReviewNotification:{orderId:order.orderId,refundReason:7,pendingRefundToken:"private-review",obfuscatedProfileId:"private-profile"}})).status).toBe(204);
  expect((await push("unmapped", {subscriptionNotification:{notificationType:24,purchaseToken:token}})).status).toBe(204);
  const diagnostics = await db.query<{message_id:string}>("SELECT message_id,kind,state,redacted_payload FROM google_play_inbox WHERE topic=$1 ORDER BY message_id",[topic]);
  const events = Object.fromEntries(diagnostics.rows.map(row => [row.message_id,row]));
  expect(events.product).toMatchObject({kind:"one_time:2",state:"quarantined",redacted_payload:{oneTimeProductNotification:{sku:"pack.one",notificationType:2}}});
  for (const refundType of [1,2]) expect(events["void-"+refundType]).toMatchObject({kind:"voided:"+refundType,state:"quarantined"});
  expect(events.chargeback).toMatchObject({kind:"refund_review",state:"quarantined",redacted_payload:{pendingRefundReviewNotification:{refundReason:7}}});
  expect(events.unmapped).toMatchObject({kind:"subscription:24",state:"quarantined"});
  expect(events.older).toMatchObject({kind:"subscription:13",redacted_payload:{subscriptionNotification:{notificationType:13}}});
  expect(events.probe).toMatchObject({kind:"test",redacted_payload:{testNotification:{}}});
  expect(JSON.stringify(events)).not.toMatch(/private-account|private-review|private-profile|purchaseToken|verified-fixture-token|obfuscatedAccountId|pendingRefundToken/i);
  expect((await db.query("SELECT COUNT(*)::int AS n FROM google_play_order_event")).rows).toEqual(inboxCount.rows);
});

it("acks only durable dev deliveries and deduplicates redelivery after an acknowledgment fails", async () => {
  const subscription = "projects/fixture/subscriptions/pull", topic = "projects/fixture/topics/pull";
  const bindings = { ...env, GOOGLE_PLAY_TOPIC: topic };
  const base = `https://pubsub.googleapis.com/v1/${subscription}`;
  const message = (id: string, event: object, pkg = env.GOOGLE_PLAY_PACKAGE_NAME) => ({
    ackId: `ack-${id}`, message: { messageId: id, data: btoa(JSON.stringify({ packageName: pkg, eventTimeMillis: String(now.getTime()), ...event })) },
  });
  const deliveries = [message("test", { testNotification: {} }),
    message("purchase", { subscriptionNotification: { notificationType: 4, purchaseToken: token } }),
    message("renewal", { subscriptionNotification: { notificationType: 2, purchaseToken: token } }),
    message("wrong-package", { testNotification: {} }, "com.other.app")];
  let ackStatus = 503;
  fixtureResponse = url => url === `${base}:pull` ? Response.json({ receivedMessages: deliveries }) :
    url === `${base}:acknowledge` ? new Response(null, { status: ackStatus }) : undefined;
  const network = vi.mocked(fetch);
  network.mockClear();
  await expect(pullPlayNotifications({ ...bindings, APP_ENVIRONMENT: "production" }, subscription)).rejects.toThrow();
  expect(network).not.toHaveBeenCalled();
  await expect(pullPlayNotifications(bindings, subscription)).rejects.toThrow("GOOGLE_PLAY_ACKNOWLEDGE_HTTP_503");
  ackStatus = 200;
  await expect(pullPlayNotifications(bindings, subscription)).rejects.toThrow("GOOGLE_PLAY_PULL_INVALID_MESSAGE");
  const acks = network.mock.calls.filter(([url]) => url === `${base}:acknowledge`);
  expect(acks.map(([, init]) => JSON.parse(String(init?.body)))).toEqual(Array(2).fill({ ackIds: ["ack-test", "ack-purchase", "ack-renewal"] }));
  expect((await db.query(`SELECT message_id, kind, state FROM google_play_inbox WHERE scope=$1 AND topic=$2 ORDER BY message_id`, [scope, topic])).rows).toEqual([
    { message_id: "purchase", kind: "subscription:4", state: "pending" },
    { message_id: "renewal", kind: "subscription:2", state: "pending" },
    { message_id: "test", kind: "test", state: "received_test" },
  ]);
  network.mockClear();
  vi.spyOn(db, "prepare").mockImplementationOnce(() => { throw new Error("inbox unavailable"); });
  await expect(pullPlayNotifications(bindings, subscription)).rejects.toThrow("GOOGLE_PLAY_INBOX_WRITE_FAILED");
  const partial = network.mock.calls.find(([url]) => url === `${base}:acknowledge`);
  expect(JSON.parse(String(partial?.[1]?.body))).toEqual({ ackIds: ["ack-purchase", "ack-renewal"] });
  network.mockClear();
  fixtureResponse = url => url === `${base}:pull` ? Response.json({}) : undefined;
  await pullPlayNotifications(bindings, subscription);
  expect(network.mock.calls.some(([url]) => url === `${base}:acknowledge`)).toBe(false);
});

it("limits operator notification search, options and redacted details to the configured scope and exact topic", async () => {
  const topic = "projects/fixture/topics/admin-inbox", otherTopic = topic + "-second";
  const reportEnv = {...env, GOOGLE_PLAY_PACKAGE_NAME:"com.example.fixture.inbox", GOOGLE_PLAY_TOPIC:topic};
  const reportScope = googlePlayScope(reportEnv)!;
  const otherScope = googlePlayScope({...reportEnv, APP_ENVIRONMENT:"production"})!;
  const stamp = "2026-01-06T00:00:00.000Z", end = "2026-01-07T00:00:00.000Z";
  const hash = await playDigest(reportEnv,reportScope,"token","admin-inbox-purchase");
  const insert = (scopeValue: string, source: string, id: string, kind: string, received: string, snapshot: object | null) =>
    db.prepare(`INSERT INTO google_play_inbox(scope,topic,message_id,kind,event_at,received_at,state,token_hash,redacted_payload)
      VALUES(?,?,?,?,'2025-12-01T00:00:00.000Z',?,'failed',?,?::jsonb)`)
      .bind(scopeValue,source,id,kind,received,hash,snapshot && JSON.stringify(snapshot)).run();
  await db.prepare(`INSERT INTO google_play_purchase(scope,token_hash,token_encrypted,chain_id,owner_id,store_kind,product_id,latest_order_id)
    VALUES(?,?,'secret-ciphertext','abcdef123456789','android','live','notify-monthly','GPA.notify-latest')`).bind(reportScope,hash).run();
  await db.prepare(`INSERT INTO google_play_order(scope,token_hash,store_kind,order_id) VALUES(?,?,'live','GPA.notify-previous')`).bind(reportScope,hash).run();
  await insert(reportScope,topic,"lookup","subscription:2",stamp,{subscriptionNotification:{version:"1.0",notificationType:2}});
  await insert(reportScope,otherTopic,"lookup","voided",stamp,null);
  await insert(reportScope,topic,"outside","subscription:2",end,null);
  await insert(otherScope,topic,"lookup","one_time:99",stamp,{oneTimeProductNotification:{sku:"foreign-sku"}});
  await db.prepare("INSERT INTO google_play_inbox(scope,topic,message_id,kind,event_at,received_at,state) VALUES(?,?,'only-a-probe','test',?,?,'received_test')")
    .bind(reportScope,topic,stamp,stamp).run();
  async function adminHeaders(role: "operator" | "super_admin") {
    const user = "notification-" + role;
    await db.prepare("INSERT INTO admin_user(id,email,password_hash,role,status,created_at) VALUES(?,?,?,?,'active',?)")
      .bind(user,user+"@example.invalid",await hashPassword("notification-fixture"),role,past).run();
    const login = await app.request("/api/v1/admin/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({email:user+"@example.invalid",password:"notification-fixture"})},reportEnv);
    expect(login.status).toBe(200);
    const {data:{access_token}} = await login.json() as {data:{access_token:string}};
    return {Authorization:"Bearer "+access_token,"Content-Type":"application/json"};
  }
  const headers = await adminHeaders("operator");
  const base = "/api/v1/admin/google-play/notifications";
  const get = async (path: string, bindings: Env = reportEnv) => {
    const res = await app.request(base+path,{headers},bindings);
    expect(res.status).toBe(200);
    return (await res.json() as {data:Record<string,unknown>}).data;
  };
  const filters = new URLSearchParams({message_id:"lookup",family:"subscription",event_kind:"subscription:2",uid:"android",state:"failed",store_kind:"live",
    sku:"notify-monthly",order_id:"GPA.notify-previous",chain:"abcdef123456",from:stamp,to:end,scope:otherScope});
  const list = await get("?"+filters);
  expect(list).toMatchObject({scope:reportScope,total:1,rows:[{topic,kind:"subscription:2",order_id:null,owner_id:"android",total:1}]});
  expect(JSON.stringify(list)).not.toMatch(/redacted_payload|token_encrypted|token_hash|secret-ciphertext/);
  expect(await get("?"+filters+"&page=2")).toMatchObject({total:1,rows:[]});
  expect(await get("?family=subscription&sku=notify-monthly&from="+stamp+"&to="+end)).toMatchObject({total:1});
  expect((await app.request(base+"?from="+end+"&to="+stamp,{headers},reportEnv)).status).toBe(422);
  expect(await get("?message_id=only-a-probe&store_kind=unknown")).toMatchObject({total:0});
  expect(await get("?message_id=only-a-probe&store_kind=probe")).toMatchObject({total:1});
  const options = await get("/options");
  expect(options.skus).toContain("notify-monthly");
  expect(JSON.stringify(options)).not.toMatch(/foreign-sku|one_time:99/);
  const url = (source: string) => "/detail?"+new URLSearchParams({topic:source,message_id:"lookup"});
  const productionReportEnv: Env = {
    ...reportEnv,
    APP_ENVIRONMENT: "production",
    ANDROID_PLAY_PACKAGE_NAME: reportEnv.GOOGLE_PLAY_PACKAGE_NAME,
    GOOGLE_PLAY_PACKAGE_NAME: undefined,
    GOOGLE_PLAY_TOPIC: undefined,
  };
  for (const storeKind of ["live", "test"]) {
    expect(await get("?store_kind="+storeKind, productionReportEnv)).toMatchObject({scope:otherScope,total:0,rows:[]});
  }
  expect(await get("?message_id=lookup", productionReportEnv)).toMatchObject({scope:otherScope,total:1,rows:[{kind:"one_time:99"}]});
  expect(await get("/options", productionReportEnv)).toEqual({kinds:["one_time:99"],skus:["foreign-sku"]});
  expect(await get(url(topic), productionReportEnv)).toMatchObject({scope:otherScope,kind:"one_time:99"});
  expect(await get("/options", {...productionReportEnv, GOOGLE_PLAY_PACKAGE_NAME:"com.other.app"})).toEqual({kinds:[],skus:[]});
  const missingDevPackage = await app.request(base,{headers},{...productionReportEnv,APP_ENVIRONMENT:"development"});
  expect(missingDevPackage.status).toBe(503);
  const productsWithoutBilling = await app.request("/api/v1/admin/google-play/products",{headers},productionReportEnv);
  expect(productsWithoutBilling.status).toBe(503);
  const entitlementPath = "/api/v1/entitlements/google/play";
  const ownerToken = await signAccessToken({owner_type:"user",owner_id:owner.owner_id,session_id:owner.session_id},env.JWT_SECRET);
  const ownerHeaders = {Authorization:"Bearer "+ownerToken,"Content-Type":"application/json"};
  const policy = await app.request(entitlementPath,{headers:ownerHeaders},productionReportEnv);
  expect(policy.status).toBe(200);
  expect(await policy.json()).toMatchObject({data:{access_policy:"free_launch",can_purchase:false,package_name:null,installation_binding:null}});
  const inventory = await app.request(entitlementPath,{method:"POST",headers:ownerHeaders,
    body:JSON.stringify({session_id:owner.session_id,expected_revision:0,purchase_tokens:[]})},productionReportEnv);
  expect(inventory.status).toBe(503);
  const detail = await get(url(topic));
  expect(detail).toMatchObject({scope:reportScope,topic,kind:"subscription:2",redacted_payload:{subscriptionNotification:{notificationType:2}},latest_order_id:"GPA.notify-latest"});
  expect(JSON.stringify(detail)).not.toMatch(/secret-ciphertext|token_encrypted|token_hash|foreign-sku/);
  expect(await get(url(otherTopic))).toMatchObject({topic:otherTopic,kind:"voided",redacted_payload:null});
  expect((await app.request(base+url("missing"),{headers},reportEnv)).status).toBe(404);
  expect((await app.request(base+url(topic),{},reportEnv)).status).toBe(401);
  const retryBody = {topic,message_id:"lookup",reason:"商店恢复服务后重试",expected_revision:0,request_id:crypto.randomUUID()};
  const retry = (authorization: typeof headers) => app.request("/api/v1/admin/google-play/retry",{method:"POST",headers:authorization,body:JSON.stringify(retryBody)},reportEnv);
  expect((await retry(headers)).status).toBe(403);
  const superAdmin = await adminHeaders("super_admin");
  const reconcileWithoutBilling = await app.request("/api/v1/admin/google-play/orders/reconcile",{
    method:"POST",headers:superAdmin,
    body:JSON.stringify({order_id:"GPA.1234-5678-9012",reason:"核对正式订单",request_id:crypto.randomUUID()}),
  },productionReportEnv);
  expect(reconcileWithoutBilling.status).toBe(503);
  expect((await retry(superAdmin)).status).toBe(200);
  expect((await retry(superAdmin)).status).toBe(200);
  expect(await get(url(topic))).toMatchObject({state:"pending"});
  expect(await get(url(otherTopic))).toMatchObject({state:"failed"});
  expect((await db.query("SELECT reason FROM google_play_audit WHERE scope=$1 AND action='retry'",[reportScope])).rows).toEqual([{reason:retryBody.reason}]);
});

it("retains the verified owner when a replacement arrives first and an old token is later restored", async () => {
  const oldToken = "predecessor-fixture", newToken = "replacement-fixture";
  fixtureResponse = url => {
    if (!url.endsWith(oldToken) && !url.endsWith(newToken)) return undefined;
    return Response.json({kind:"androidpublisher#subscriptionPurchaseV2", subscriptionState:"SUBSCRIPTION_STATE_ACTIVE",
      acknowledgementState:"ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED", externalAccountIdentifiers:{obfuscatedExternalAccountId:reference},
      ...(url.endsWith(newToken) ? {linkedPurchaseToken:oldToken} : {}), lineItems:[{...plan, latestSuccessfulOrderId:undefined}]});
  };
  expect((await syncPurchase(env, scope, newToken, owner.owner_id)).premium).toBe(true);
  expect((await syncPurchase(env, scope, oldToken, owner.owner_id)).premium).toBe(false);
  await expect(syncPurchase(env, scope, oldToken, "another-owner")).rejects.toMatchObject({code:"GOOGLE_PLAY_OWNER_CONFLICT"});
  const oldHash = await playDigest(env,scope,"token",oldToken);
  expect((await db.query("SELECT owner_id,granted,superseded FROM google_play_purchase WHERE token_hash=$1",[oldHash])).rows)
    .toEqual([{owner_id:owner.owner_id,granted:false,superseded:true}]);
});

it("resumes failed voided pages, overlaps completed windows and reconciles an expired token's historical order", async () => {
  await syncPurchase(env,scope,token,owner.owner_id);
  const id = "GPA.fixture..historical", windows: URLSearchParams[] = [];
  const voided = { orderId:id, purchaseToken:token, voidedTimeMillis:String(now.getTime()-120_000) };
  let page = 0;
  fixtureResponse = url => {
    if (url.includes("/purchases/voidedpurchases?")) {
      windows.push(new URL(url).searchParams);
      page++;
      if (page === 2) return new Response(null,{status:503});
      return Response.json({voidedPurchases:[voided], ...(page === 1 ? {tokenPagination:{nextPageToken:"page2"}} : {})});
    }
    if (url.endsWith(`/orders/${id}`)) return Response.json({...order,orderId:id});
    if (url.endsWith(`/tokens/${token}`)) return new Response(null,{status:410});
    return undefined;
  };
  await scanVoidedPage(env,scope,now);
  await expect(scanVoidedPage(env,scope,now)).rejects.toMatchObject({code:"GOOGLE_PLAY_UPSTREAM_UNAVAILABLE"});
  await scanVoidedPage(env,scope,now);
  expect(windows.map(q=>q.get("token"))).toEqual([null,"page2","page2"]);
  expect(windows[2].get("startTime")).toBe(windows[0].get("startTime"));
  expect(windows[2].get("endTime")).toBe(windows[0].get("endTime"));
  await scanVoidedPage(env,scope,new Date(now.getTime()+7200_000));
  expect(Number(windows[3].get("startTime"))).toBe(Number(windows[0].get("endTime"))-86400_000);
  await processPlayInbox(env,scope,new Date(now.getTime()+1000));
  expect((await db.query("SELECT state,attempts FROM google_play_inbox WHERE topic='voided-purchases'")).rows).toEqual([{state:"processed",attempts:1}]);
  await reconcileOrderId(env,scope,id);
  expect((await db.query("SELECT kind,amount_micros::int AS amount FROM google_play_order_event WHERE order_id=$1 ORDER BY kind",[id])).rows)
    .toEqual([{kind:"charge",amount:4990000},{kind:"refund",amount:1000000}]);
});

it("keeps the newer refund when an earlier order lookup finishes last", async () => {
  await syncPurchase(env,scope,token,owner.owner_id);
  let announce!: () => void, deliver!: (response: Response) => void;
  const started = new Promise<void>(resolve => { announce = resolve; });
  const slow = new Promise<Response>(resolve => { deliver = resolve; });
  let calls = 0;
  fixtureResponse = url => {
    if (!url.endsWith(`/orders/${order.orderId}`)) return undefined;
    if (++calls === 1) { announce(); return slow; }
    return Response.json({ ...order, orderHistory: { ...order.orderHistory,
      refundEvent: { eventTime: future, refundDetails: { total: order.total } } } });
  };
  const first = syncOrder(env, scope, "live", order.orderId);
  await started;
  await syncOrder(env, scope, "live", order.orderId);
  deliver(Response.json(order));
  await expect(first).rejects.toMatchObject({ code: "GOOGLE_PLAY_ORDER_CHANGED" });
  expect((await db.query("SELECT SUM(amount_micros)::int AS amount FROM google_play_order_event WHERE order_id=$1 AND kind='refund'", [order.orderId])).rows)
    .toEqual([{amount:4990000}]);
});

it("attributes only the first verified live charge and lets a single installation finish a handoff after interruption", async () => {
  const revenueToken = "singular-live-fixture", firstId = "GPA.first", renewalId = "GPA.next";
  const purchaseHash = await playDigest(env, scope, "token", revenueToken);
  const subscription = {kind:"androidpublisher#subscriptionPurchaseV2", startTime:past, subscriptionState:"SUBSCRIPTION_STATE_ACTIVE",
    acknowledgementState:"ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED", externalAccountIdentifiers:{obfuscatedExternalAccountId:reference},
    lineItems:[{...plan,latestSuccessfulOrderId:firstId}]};
  const period = (start: string, end: string | undefined, trial = false) => [{productId:"premium", subscriptionDetails:{basePlanId:"monthly",
    servicePeriodStartTime:start,servicePeriodEndTime:end,offerPhaseDetails:trial?{freeTrialDetails:{}}:{baseDetails:{}}}}];
  const paidOrder = (id: string, purchaseToken: string, start: string, end: string | undefined) => ({orderId:id, purchaseToken,
    lineItems:period(start,end),total:usd("4",990000000),orderHistory:{processedEvent:{eventTime:now.toISOString()}}});
  const purchases: Record<string,unknown> = {[revenueToken]:subscription};
  // An exact start is still valid evidence if the end is absent, but a later renewal alone is not.
  const orders: Record<string,object> = {[firstId]:paidOrder(firstId,revenueToken,past,undefined), [renewalId]:paidOrder(renewalId,revenueToken,now.toISOString(),future)};
  fixtureResponse = url => {
    const key = url.split('/').at(-1)!;
    if (url.includes('/orders/') && key in orders) return Response.json(orders[key]);
    if (url.includes('/tokens/') && key in purchases) return Response.json(purchases[key]);
    return undefined;
  };
  const install = crypto.randomUUID(), other = crypto.randomUUID();
  const claim = async (device:string,platform="android",reported?:string) => {
    const result = await request("entitlements/google/attribution",platform==="ios" ? "apple" : "new-install",platform,
      {method:"POST",body:JSON.stringify({installation_id:device,handed_off_order:reported})});
    if (platform === "ios") { expect(result.status).toBe(403); return null; }
    expect(result.status).toBe(200);
    return (await result.json() as {data:{receipt?:{order_id:string}}}).data.receipt ?? null;
  };
  await db.query("UPDATE google_play_product SET revenue_event='android_first_live' WHERE scope=$1",[scope]);
  await syncPurchase(env,scope,revenueToken,owner.owner_id);
  expect(await claim(install)).toBeNull();
  env.GOOGLE_PLAY_SINGULAR_SDK_FROM = past;
  try {
    await reconcileOrderId(env,scope,renewalId);
    expect(await claim(install)).toBeNull();
    await syncOrder(env,scope,"live",firstId);
    await claim(install,"ios");
    const receipt = await claim(install);
    expect(receipt).toMatchObject({scope,order_id:firstId,event_name:"android_first_live",currency:"USD",amount_micros:"4990000"});
    expect(await claim(other)).toBeNull();
    expect(await claim(install)).toEqual(receipt);
    await claim(other,"android",firstId);
    expect(await claim(install)).toEqual(receipt);
    await claim(install,"android",firstId);
    await syncOrder(env,scope,"live",firstId);
    expect(await claim(install)).toBeNull();
    expect((await db.query("SELECT COUNT(*)::int AS n FROM google_play_first_charge WHERE chain_id=$1",[purchaseHash])).rows).toEqual([{n:1}]);

    const trialToken = "singular-trial-fixture", trial = "GPA.trial", conversion = "GPA.trial..conversion";
    const trialEnd = new Date(now.getTime()-86400_000).toISOString();
    purchases[trialToken] = {...subscription,lineItems:[{...plan,latestSuccessfulOrderId:conversion}]};
    const trialStart = new Date(Date.parse(past) - 360).toISOString();
    orders[trial] = {...paidOrder(trial,trialToken,trialStart,trialEnd),total:usd("0",0),lineItems:period(trialStart,trialEnd,true)};
    orders[conversion] = paidOrder(conversion,trialToken,trialEnd,future);
    await syncPurchase(env,scope,trialToken,owner.owner_id);
    await syncOrder(env,scope,"live",conversion);
    expect(await claim(install)).toBeNull();
    await reconcileOrderId(env,scope,trial);
    expect(await claim(install)).toMatchObject({order_id:conversion,amount_micros:"4990000"});
    await claim(install,"android",conversion);

    const tester = "singular-licensed-tester", testOrder = "GPA.fixture.test";
    purchases[tester] = {...subscription,testPurchase:{},lineItems:[{...plan,latestSuccessfulOrderId:testOrder}]};
    orders[testOrder] = paidOrder(testOrder,tester,past,future);
    await syncPurchase(env,scope,tester,owner.owner_id);
    await syncOrder(env,scope,"test",testOrder);
    expect(await claim(install)).toBeNull();
  } finally { delete env.GOOGLE_PLAY_SINGULAR_SDK_FROM; }
});


async function playEditorClient(id: string, defaultEnv = env) {
  const email=`${id}@example.invalid`, password="editor-test-only";
  await db.prepare("INSERT INTO admin_user(id,email,password_hash,role,status,created_at) VALUES(?,?,?,'super_admin','active',?)").bind(id,email,await hashPassword(password),past).run();
  const login=await app.request('/api/v1/admin/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})},env);
  const {data}=await login.json() as {data:{access_token:string}};
  return async (path:string, method='GET', body?:unknown, bindings=defaultEnv) => {
    const res=await app.request('/api/v1/admin/google-play/display/'+path,{method,headers:{Authorization:`Bearer ${data.access_token}`,'Content-Type':'application/json'},body:JSON.stringify(body)},bindings);
    return {status:res.status,json:await res.json() as {data: {id:string; items:unknown[]; products:unknown[]}}};
  };
}

it("routes the shared Play editor through admission, draft, activation and disable without crossing application scope", async () => {
  const { displayFixture } = await import("../subscription-config/test-fixtures");
  const call = await playEditorClient("editor-test");
  const option={state:'ACTIVE',purchaseOptionId:'buy',buyOption:{legacyCompatible:true},regionalPricingAndAvailabilityConfigs:[{regionCode:'US',availability:'AVAILABLE'}]};
  fixtureResponse=url=>url.includes('/oneTimeProducts?') ? Response.json({oneTimeProducts:[{packageName:env.GOOGLE_PLAY_PACKAGE_NAME,productId:'premium.lifetime',purchaseOptions:[option]}]}) : undefined;
  const id='premium.lifetime//buy';
  expect((await call('subscription-products?type=non_consumable')).json.data.products).toMatchObject([{product_id:id,product_type:'non_consumable',admission:{admitted:false}}]);
  const cfg=displayFixture(); cfg.page_type='modal'; cfg.trial_enabled=false; cfg.skus=[{...cfg.skus[1],product_id:id,is_default:true}];
  const created=await call('subscription-configs','POST',{request_id:crypto.randomUUID(),config:cfg});
  expect(created.status).toBe(201);
  const activate=(config_id:string|null,version:number)=>call('subscription-configs/active/modal','PUT',{request_id:crypto.randomUUID(),config_id,expected_active_revision:version,...(config_id?{expected_config_revision:1}:{})});
  expect((await activate(created.json.data.id,0)).status).toBe(422);
  expect((await call('subscription-products/admit','POST',{request_id:crypto.randomUUID(),expected_scope:scope,product_id:id,product_type:'non_consumable',singular_event_name:'android_lifetime',acknowledge_legacy_restore_limit:true})).status).toBe(200);
  expect((await activate(created.json.data.id,0)).status).toBe(200);
  const read=async()=>await (await request('google-play/catalog?placement=modal&presentation=1','new-install','android')).json();
  expect(await read()).toMatchObject({data:{config:{display:{skus:[{product_id:id}]}}}});
  expect((await call('subscription-configs/'+created.json.data.id,'GET',undefined,{...env,GOOGLE_PLAY_PACKAGE_NAME:'other.app'})).status).toBe(404);
  expect((await activate(null,1)).status).toBe(200);
  expect(await read()).toMatchObject({data:{status:'unconfigured',config:null}});
});

it("rechecks the exact Play trial offer at save and activation for both placements", async () => {
  const { displayFixture } = await import("../subscription-config/test-fixtures");
  const bindings = { ...env, GOOGLE_PLAY_PACKAGE_NAME: "com.example.trials" };
  const call = await playEditorClient("trial-editor", bindings);
  const packageName = bindings.GOOGLE_PLAY_PACKAGE_NAME, productId = "cards";
  const regionalConfigs = [{ regionCode: "US", newSubscriberAvailability: true }];
  let trialState = "ACTIVE";
  fixtureResponse = url => {
    if (url.includes("/subscriptions?")) return Response.json({ subscriptions: [{ packageName, productId,
      basePlans: ["weekly", "yearly"].map(basePlanId => ({ basePlanId, state: "ACTIVE", regionalConfigs,
        autoRenewingBasePlanType: { billingPeriodDuration: basePlanId === "weekly" ? "P1W" : "P1Y" } })),
    }] });
    const basePlanId = url.match(/\/basePlans\/(weekly|yearly)\/offers\?/)?.[1];
    if (!basePlanId) return;
    const offer = (offerId: string, price: object, regionCode = "US", recurrenceCount = 1) => ({ packageName, productId, basePlanId,
      offerId, state: "ACTIVE", regionalConfigs, phases: [{ duration: "P3D", recurrenceCount, regionalConfigs: [{ regionCode, ...price }] }] });
    return Response.json({ subscriptionOffers: [
      { ...offer("welcome", { free: {} }), state: trialState }, offer("discount", { relativeDiscount: 0.5 }),
      offer("no-free-region", { free: {} }, "CA"), offer("invalid-trial", { free: {} }, "US", 0),
      { ...offer("expired", { free: {} }), endTime: past }, { ...offer("scheduled", { free: {} }), startTime: future },
    ] });
  };
  const available = async () => (await call("subscription-products?type=subscription")).json.data.products as Array<{ product_id: string; has_free_trial: boolean }>;
  expect((await available()).filter(p => p.has_free_trial).map(p => p.product_id)).toEqual(["cards/weekly/welcome", "cards/yearly/welcome"]);
  for (const placement of ["page", "modal"] as const) {
    const cfg = displayFixture();
    cfg.page_type = placement;
    const [sku] = cfg.skus;
    cfg.skus = [sku];
    const base = `cards/${placement === "page" ? "weekly" : "yearly"}/`;
    sku.product_id = base;
    sku.trial!.product_id = base + "welcome";
    const created = await call("subscription-configs", "POST", { request_id: crypto.randomUUID(), config: cfg });
    expect(created.status).toBe(201);
    const id = created.json.data.id;
    const save = () => call("subscription-configs/" + id, "PUT", { request_id: crypto.randomUUID(), expected_revision: 1, config: cfg });
    const activate = () => call("subscription-configs/active/" + placement, "PUT", { request_id: crypto.randomUUID(),
      config_id: id, expected_active_revision: 0, expected_config_revision: 1 });
    sku.product_id = base + "discount";
    expect((await save()).json).toMatchObject({ error: { fields: [{ path: "skus.0.trial.product_id" }] } });
    sku.product_id = base;
    sku.trial!.product_id = (placement === "page" ? "cards/yearly/" : "cards/weekly/") + "welcome";
    expect((await save()).status).toBe(422);
    sku.trial!.product_id = base + "welcome";
    for (const product_id of [base, sku.trial!.product_id]) {
      expect((await activate()).status).toBe(422);
      expect((await call("subscription-products/admit", "POST", { request_id: crypto.randomUUID(), expected_scope: googlePlayScope(bindings),
        product_id, product_type: "subscription", singular_event_name: "trial_test", acknowledge_legacy_restore_limit: true })).status).toBe(200);
    }
    trialState = "INACTIVE";
    expect((await activate()).json).toMatchObject({ error: { fields: [{ path: "skus.0.trial.product_id" }] } });
    trialState = "ACTIVE";
    expect((await activate()).status).toBe(200);
    const token = await signAccessToken({ owner_type: "user", owner_id: "android", session_id: "new-install" }, env.JWT_SECRET);
    const result = await app.request(`/api/v1/google-play/catalog?placement=${placement}&presentation=1`, { headers: { Authorization: `Bearer ${token}` } }, bindings);
    expect(await result.json()).toMatchObject({ data: { config: { plans: [{ offer_id: "" }, { offer_id: "welcome" }],
      display: { page_type: placement, skus: [{ product_id: base, trial: { product_id: base + "welcome" } }] } } } });
  }
});

it("keeps guest Lifetime ownership through registration, rejects other sessions, and revokes on a Play refund",async()=>{
  const guest='guest-parity';
  await db.query("INSERT INTO anonymous_account(id,device_id,platform,status,created_at) VALUES($1,'guest-device','android','active',$2)",[guest,past]);
  const session='guest-parity-session';
  await insertPlatformSession(db,{package_name:env.GOOGLE_PLAY_PACKAGE_NAME!,version_code:224,certificate_digest:'test',verified_at:now.toISOString()},
    "INSERT INTO session(id,owner_type,owner_id,platform,refresh_token,expires_at,created_at) VALUES(?,'anonymous',?,'android',?,?,?)",session,guest,session,future,past).run();
  const jwt=await signAccessToken({owner_type:'anonymous',owner_id:guest,session_id:session},env.JWT_SECRET);
  const headers={Authorization:`Bearer ${jwt}`,'Content-Type':'application/json'};
  const policy=async()=>await (await app.request('/api/v1/entitlements/google/play',{headers},env)).json() as {data:{account_ref:string;premium:boolean}};
  const ref=(await policy()).data.account_ref; expect(ref).toBeTruthy();
  const receipt='lifetime-guest-token',id='lifetime.guest'; let status='PURCHASED';
  await db.query("INSERT INTO google_play_product(scope,product_id,base_plan_id,offer_id,revenue_event) VALUES($1,$2,'','buy','guest_lifetime')",[scope,id]);
  fixtureResponse=url=>url.includes('/subscriptionsv2/') ? new Response(null,{status:404}) : url.includes('/productsv2/') ? Response.json({kind:'androidpublisher#productPurchaseV2',purchaseStateContext:{purchaseState:status},
    acknowledgementState:'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',obfuscatedExternalAccountId:ref,orderId:'GPA.guest-lifetime',purchaseCompletionTime:past,
    productLineItem:[{productId:id,productOfferDetails:{purchaseOptionId:'buy',quantity:1,refundableQuantity:status==='PURCHASED'?1:0,consumptionState:'CONSUMPTION_STATE_YET_TO_BE_CONSUMED'}}]}) : undefined;
  const verify=()=>app.request('/api/v1/entitlements/google/verify',{method:'POST',headers:{...headers,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify({purchase_token:receipt})},env);
  expect((await verify()).status).toBe(200);
  expect((await policy()).data).toMatchObject({premium:true,expires_at:null});
  await expect(syncPurchase(env,scope,receipt,owner.owner_id)).rejects.toMatchObject({code:'GOOGLE_PLAY_OWNER_CONFLICT'});
  await db.query('UPDATE anonymous_account SET upgraded_user_id=$1 WHERE id=$2',[owner.data_space_id,guest]);
  expect((await verify()).status).toBe(401);
  expect(await syncPurchase(env,scope,receipt,owner.owner_id)).toMatchObject({premium:true,expires_at:null});
  status='CANCELLED';
  expect(await syncPurchase(env,scope,receipt)).toMatchObject({state:'REVOKED',premium:false});
});


it('imports old Play drafts and their distinct published versions without publishing the draft',async()=>{
  const oldScope='development:google_play:legacy.example';
  const draft={title:'Updated draft',plans:[{product_id:'premium',base_plan_id:'monthly',offer_id:'',label:'Monthly',is_default:true}]};
  await db.query("INSERT INTO google_play_display(scope,placement,draft,published,revision) VALUES($1,'page',$2::jsonb,$3::jsonb,7)",
    [oldScope,JSON.stringify(JSON.stringify(draft)),JSON.stringify({...draft,title:'Current public copy'})]);
  await db.exec(readFileSync(new URL('../db/postgres/migrations/0023_google_play_display_import.sql',import.meta.url),'utf8'));
  const {rows}=await db.query(`SELECT c.body->>'name' AS name,c.body->'skus'->0->>'product_id' AS sku,a.config_id IS NOT NULL AS enabled
    FROM subscription_display_config c LEFT JOIN subscription_display_active a ON a.config_id=c.id WHERE c.scope=$1 ORDER BY name`,[oldScope]);
  expect(rows).toEqual([{name:'Current public copy',sku:'premium/monthly/',enabled:true},{name:'Updated draft',sku:'premium/monthly/',enabled:false}]);
});

it.each([
  ["development", "com.kando.kandoApp.beta", "cardai.dev", "cardai-dev-weekly-auto-v2"],
  ["production", "com.cardai.tcg", "cardai.pro", "cardai-weekly"],
] as const)("restores a guest's valid test subscription in %s only until its verified expiry", async (environment, packageName, productId, basePlanId) => {
  const bindings = {...env, APP_ENVIRONMENT:environment, GOOGLE_PLAY_PACKAGE_NAME:packageName};
  const target = googlePlayScope(bindings)!;
  const id = 'test-guest-' + environment;
  const guest = {...owner, owner_type:'anonymous' as const, owner_id:id, data_space_id:id, session_id:id, user_id:null};
  await db.query("INSERT INTO anonymous_account(id,device_id,platform,status,created_at) VALUES($1,$1,'android','active',$2)", [id,now.toISOString()]);
  await db.query("SELECT google_play_prepare_rollout($1,$2,231)", [target,past]);
  await db.query("UPDATE google_play_rollout SET metering_enabled=true,sales_enabled=true WHERE scope=$1", [target]);
  await insertPlatformSession(db, {package_name:packageName, version_code:235, certificate_digest:'test', verified_at:now.toISOString()},
    "INSERT INTO session(id,owner_type,owner_id,platform,refresh_token,expires_at,created_at) VALUES(?,'anonymous',?,'android',?,?,?)",
    id,id,id,future,past).run();
  const auth = await signAccessToken({owner_type:'anonymous', owner_id:id, session_id:id},env.JWT_SECRET);
  const headers = {Authorization:'Bearer '+auth, 'Content-Type':'application/json'};
  const policy = await app.request('/api/v1/entitlements/google/play',{headers},bindings);
  const {data} = await policy.json() as {data:{account_ref:string}};
  expect([policy.status,data]).toMatchObject([200,{can_purchase:true, premium:false, account_ref:expect.any(String)}]);
  await db.query("INSERT INTO google_play_legacy_space(scope,owner_type,owner_id,created_at) VALUES($1,'anonymous',$2,$3)",[target,id,past]);
  const legacyPolicy = await app.request('/api/v1/entitlements/google/play',{headers},bindings);
  expect(await legacyPolicy.json()).toMatchObject({data:{access_policy:'legacy_free',can_purchase:true,account_ref:data.account_ref}});
  let acks = 0;
  fixtureResponse = url => {
    if (url.endsWith(':acknowledge')) { acks++; return new Response(null,{status:204}); }
    if (url.includes('/purchases/subscriptionsv2/tokens/')) return Response.json({
      kind:'androidpublisher#subscriptionPurchaseV2', subscriptionState:'SUBSCRIPTION_STATE_ACTIVE', testPurchase:{},
      acknowledgementState:acks ? 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED' : 'ACKNOWLEDGEMENT_STATE_PENDING',
      externalAccountIdentifiers:{obfuscatedExternalAccountId:data.account_ref}, lineItems:[{...plan, productId, offerDetails:{basePlanId}}],
    });
  };
  for (const action of ['purchase','restore']) {
    const verify = await app.request('/api/v1/entitlements/google/verify', {method:'POST',
      headers:{...headers,'Idempotency-Key':crypto.randomUUID()}, body:JSON.stringify({purchase_token:token})}, bindings);
    expect([verify.status,await verify.json()],action).toMatchObject([200,{data:{premium:true}}]);
  }
  expect(acks).toBe(1);
  expect((await googlePlayAccess(bindings,guest,undefined,now)).premium).toBe(true);
  await expect(syncPurchase(bindings,target,token,owner.owner_id,now)).rejects.toMatchObject({code:'GOOGLE_PLAY_OWNER_CONFLICT'});
  const transfer = await request('auth/migrate-assets',owner.session_id,owner.data_space_id,{method:'POST',
    headers:{'X-Anonymous-Authorization':'Bearer '+auth},body:JSON.stringify({anonymous_id:id})});
  expect([transfer.status,await transfer.json()]).toMatchObject([200,{success:true}]);
  expect(await googlePlayAccess(bindings,owner,undefined,now)).toMatchObject({access_policy:'legacy_free',premium:true,can_purchase:false});
  expect(await syncPurchase(bindings,target,token,owner.owner_id,now)).toMatchObject({premium:true});
  const expiry = new Date(future);
  expect(await syncPurchase(bindings,target,token,owner.owner_id,expiry)).toMatchObject({premium:false});
  expect(await googlePlayAccess(bindings,owner,undefined,expiry)).toMatchObject({access_policy:'legacy_free',premium:false});
  // After upgrading a guest, an expired purchase must not unlock Premium through its old free snapshot.
  for (const version of [243, 244, 245]) {
    const session = `upgraded-${environment}-${version}`;
    await insertPlatformSession(db, {package_name:packageName, version_code:version, certificate_digest:'test', verified_at:now.toISOString()},
      "INSERT INTO session(id,owner_type,owner_id,user_id,platform,refresh_token,expires_at,created_at) VALUES(?,'user','android','identity','android',?,?,?)",
      session,session,future,past).run();
    expect(await googlePlayAccess(bindings,{...owner,session_id:session},undefined,expiry)).toMatchObject({
      access_policy:version === 243 ? 'legacy_free' : 'metered', premium:false, can_purchase:true,
    });
  }
});

it("restores both dev v2 defaults without Admin rows but requires exact package, product, plan and offer", async () => {
  const beta = { ...env, GOOGLE_PLAY_PACKAGE_NAME: "com.kando.kandoApp.beta" };
  const betaScope = googlePlayScope(beta)!;
  const ownerRef = await accountRef(beta, betaScope, owner.owner_id);
  expect((await db.query("SELECT 1 FROM google_play_product WHERE scope=$1", [betaScope])).rows).toHaveLength(0);
  async function verify(basePlanId: string, offerId = "", bindings: Env = beta, productId = "cardai.dev") {
    fixtureResponse = url => url.includes("/purchases/subscriptionsv2/tokens/") ? Response.json({
      kind: "androidpublisher#subscriptionPurchaseV2", subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
      acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED", externalAccountIdentifiers: { obfuscatedExternalAccountId: ownerRef },
      lineItems: [{ productId, offerDetails: { basePlanId, offerId }, autoRenewingPlan: { autoRenewEnabled: true }, expiryTime: future }],
    }) : undefined;
    return syncPurchase(bindings, googlePlayScope(bindings)!, `fixture-${productId}-${basePlanId}-${offerId}`, owner.owner_id);
  }
  const weekly = "cardai-dev-weekly-auto-v2", yearly = "cardai-dev-yearly-auto-v2";
  for (const planId of [weekly, yearly]) expect(await verify(planId)).toMatchObject({ premium: true, auto_renew: true });
  const unapproved = { code: "GOOGLE_PLAY_PLAN_NOT_APPROVED" };
  await expect(verify(weekly, "trial")).rejects.toMatchObject(unapproved);
  await expect(verify(weekly, "", beta, "other.product")).rejects.toMatchObject(unapproved);
  await expect(verify(weekly, "", { ...beta, APP_ENVIRONMENT: "production", GOOGLE_PLAY_PACKAGE_NAME: "com.cardai.tcg" })).rejects.toMatchObject(unapproved);
  await expect(verify(weekly, "", env)).rejects.toMatchObject(unapproved);
  const old = "cardai-dev-weekly-auto";
  await expect(verify(old)).rejects.toMatchObject(unapproved);
  await db.query("INSERT INTO google_play_product(scope,product_id,base_plan_id,revenue_event) VALUES($1,'cardai.dev',$2,'old_weekly')", [betaScope,old]);
  try { expect(await verify(old)).toMatchObject({ premium: true }); }
  finally { await db.query("DELETE FROM google_play_product WHERE scope=$1 AND product_id='cardai.dev' AND base_plan_id=$2", [betaScope,old]); }
});

it("delivers a verified beta test charge before cron without opting live revenue in or replaying a restore", async () => {
  const beta = { ...env, GOOGLE_PLAY_PACKAGE_NAME: "com.kando.kandoApp.beta", GOOGLE_PLAY_SINGULAR_TEST_FROM: past };
  const target = googlePlayScope(beta)!, buyer = await accountRef(beta, target, owner.owner_id);
  const auth = await signAccessToken({owner_type:"user",owner_id:"android",session_id:"new-install"},env.JWT_SECRET);
  const headers = { Authorization:`Bearer ${auth}`, "Content-Type":"application/json" };
  const install = crypto.randomUUID(), other = crypto.randomUUID();
  async function claim(device = install, handedOff?: string, bindings: Env = beta) {
    const result = await app.request("/api/v1/entitlements/google/attribution", {method:"POST",headers,
      body:JSON.stringify({installation_id:device,handed_off_order:handedOff})},bindings);
    expect(result.status).toBe(200);
    return (await result.json() as {data:{receipt?:unknown}}).data.receipt ?? null;
  }
  async function enabled(bindings: Env) {
    const result = await app.request("/api/v1/entitlements/google/play", {headers}, bindings);
    return (await result.json() as {data:{singular_delivery:boolean}}).data.singular_delivery;
  }
  const disabled = { ...beta, GOOGLE_PLAY_SINGULAR_TEST_FROM: undefined };
  for (const isolated of [disabled, {...beta, GOOGLE_PLAY_SINGULAR_TEST_FROM:"invalid"},
    {...beta, APP_ENVIRONMENT:"production" as const}, {...beta, GOOGLE_PLAY_PACKAGE_NAME:"com.cardai.tcg"}]) {
    expect(await enabled(isolated)).toBe(false);
  }
  expect(await enabled(beta)).toBe(true);
  const weekly = "cardai-dev-weekly-auto-v2", yearly = "cardai-dev-yearly-auto-v2";
  let reads = 0;
  async function purchase(id: string, basePlanId: string, test = true, free = false) {
    const purchaseToken = `token-${id}`;
    fixtureResponse = url => {
      if (url.endsWith(`/tokens/${purchaseToken}`)) return Response.json({kind:"androidpublisher#subscriptionPurchaseV2",
        ...(test ? {testPurchase:{}} : {}),startTime:past,subscriptionState:"SUBSCRIPTION_STATE_ACTIVE",
        acknowledgementState:"ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",externalAccountIdentifiers:{obfuscatedExternalAccountId:buyer},
        lineItems:[{...plan,productId:"cardai.dev",offerDetails:{basePlanId},latestSuccessfulOrderId:id}]});
      if (url.endsWith(`/orders/${id}`)) {
        reads++;
        return Response.json({orderId:id,purchaseToken,total:free ? usd("0",0) : usd("4",990000000),
          orderHistory:{processedEvent:{eventTime:now.toISOString()}},lineItems:[{productId:"cardai.dev",subscriptionDetails:{basePlanId,
            servicePeriodStartTime:past,servicePeriodEndTime:future,offerPhaseDetails:free ? {freeTrialDetails:{}} : {baseDetails:{}}}}]});
      }
    };
    await syncPurchase(beta,target,purchaseToken,owner.owner_id);
    const hash = await playDigest(beta,target,"token",purchaseToken);
    await db.query(`INSERT INTO google_play_session_inventory(session_id,scope,revision,token_hashes) VALUES('new-install',$1,1,$2)
      ON CONFLICT(session_id,scope) DO UPDATE SET token_hashes=excluded.token_hashes`, [target,JSON.stringify([hash])]);
  }
  await purchase("GPA.beta.weekly",weekly);
  expect(await claim(install,undefined,disabled)).toBeNull();
  expect(reads).toBe(0);
  const receipt = await claim();
  expect(receipt).toMatchObject({scope:`${target}:test`,order_id:"GPA.beta.weekly",event_name:"weekly_Google_Test",currency:"USD",amount_micros:"4990000"});
  expect(await claim(other)).toBeNull();
  expect(await claim(install,undefined,{...disabled,GOOGLE_PLAY_SINGULAR_SDK_FROM:past})).toBeNull();
  expect(await claim(install,undefined,{...beta,GOOGLE_PLAY_SINGULAR_TEST_FROM:future})).toBeNull();
  expect(await claim()).toEqual(receipt);
  expect(reads).toBe(1);
  await claim(install,"GPA.beta.weekly");
  await syncOrder(beta,target,"test","GPA.beta.weekly");
  expect(await claim()).toBeNull();
  await db.query("INSERT INTO google_play_product(scope,product_id,base_plan_id,revenue_event) VALUES($1,'cardai.dev',$2,'Admin_Year_Google_Test')", [target,yearly]);
  await purchase("GPA.beta.yearly",yearly);
  // The scheduled reconciliation finishes while the app is waiting for the same Google order.
  const reply = fixtureResponse!;
  fixtureResponse = url => {
    if (!url.endsWith("/orders/GPA.beta.yearly")) return reply(url);
    fixtureResponse = reply;
    return syncOrder(beta,target,"test","GPA.beta.yearly").then(() => reply(url)!);
  };
  expect(await claim()).toMatchObject({event_name:"Admin_Year_Google_Test"});
  await claim(install,"GPA.beta.yearly");
  await purchase("GPA.beta.free",weekly,true,true);
  expect(await claim()).toBeNull();
  await purchase("GPA.beta.live",yearly,false);
  await syncOrder(beta,target,"live","GPA.beta.live");
  expect(await claim()).toBeNull();
});

it.each([
  {basePlanId:"cardai-weekly",configuredEvent:null,event:"weekly_Google_Prod",startDelayMs:242},
  {basePlanId:"cardai-yearly",configuredEvent:null,event:"yearly_Google_Prod"},
  {basePlanId:"",configuredEvent:"paid_lifetime",event:"lifetime_Google_Prod"},
  {basePlanId:"cardai-quarterly",configuredEvent:"quarterly_card",event:expect.stringMatching(/^quarterl_[a-f0-9]{6}_Google_Prod$/)},
])("hands off a production-package test purchase for $basePlanId without the live SDK cutover", async ({basePlanId,configuredEvent,event,startDelayMs=0}) => {
  const bindings = {...env, APP_ENVIRONMENT:"production" as const, GOOGLE_PLAY_PACKAGE_NAME:"com.cardai.tcg"};
  const target = googlePlayScope(bindings)!;
  const buyer = await accountRef(bindings,target,owner.owner_id);
  const auth = await signAccessToken({owner_type:"user",owner_id:"android",session_id:"new-install"},env.JWT_SECRET);
  const headers = {Authorization:`Bearer ${auth}`,"Content-Type":"application/json"};
  const purchaseOptionId = basePlanId ? "" : "lifetime";
  const id = basePlanId || purchaseOptionId;
  const installation = crypto.randomUUID(), purchaseToken = `formal-test-${id}`, orderId = `GPA.formal-test.${id}`;
  const productId = basePlanId ? "cardai.pro" : "cardai.lifetime";
  if (configuredEvent) {
    await db.query("INSERT INTO google_play_product(scope,product_id,base_plan_id,offer_id,revenue_event) VALUES($1,$2,$3,$4,$5)",
      [target,productId,basePlanId,purchaseOptionId,configuredEvent]);
  }
  // Play's SubscriptionPurchaseV2.startTime can follow the first Orders service period start.
  const periodStart = "2026-12-22T05:57:19.267Z";
  const startTime = new Date(Date.parse(periodStart) + startDelayMs).toISOString();
  const chargedAt = "2026-12-22T05:57:19.669Z";
  fixtureResponse = url => {
    if (purchaseOptionId && url.includes("/subscriptionsv2/")) return new Response(null,{status:404});
    if (purchaseOptionId && url.includes("/productsv2/")) return Response.json({
      kind:"androidpublisher#productPurchaseV2",testPurchaseContext:{},purchaseStateContext:{purchaseState:"PURCHASED"},
      acknowledgementState:"ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",obfuscatedExternalAccountId:buyer,orderId,purchaseCompletionTime:chargedAt,
      productLineItem:[{productId,productOfferDetails:{purchaseOptionId,refundableQuantity:1,consumptionState:"CONSUMPTION_STATE_YET_TO_BE_CONSUMED"}}],
    });
    if (url.endsWith(`/tokens/${purchaseToken}`)) return Response.json({
      kind:"androidpublisher#subscriptionPurchaseV2",testPurchase:{},startTime,
      subscriptionState:"SUBSCRIPTION_STATE_ACTIVE",acknowledgementState:"ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED",
      externalAccountIdentifiers:{obfuscatedExternalAccountId:buyer},
      lineItems:[{...plan,productId,offerDetails:{basePlanId},latestSuccessfulOrderId:orderId}],
    });
    if (url.endsWith(`/orders/${orderId}`)) return Response.json({
      orderId,purchaseToken,total:usd("4",990000000),orderHistory:{processedEvent:{eventTime:chargedAt}},
      lineItems:[purchaseOptionId ? {productId,oneTimePurchaseDetails:{purchaseOptionId}} :
        {productId,subscriptionDetails:{basePlanId,servicePeriodStartTime:periodStart,
          servicePeriodEndTime:"2026-12-22T06:02:19.267Z",offerPhaseDetails:{baseDetails:{}}}}],
    });
  };
  await syncPurchase(bindings,target,purchaseToken,owner.owner_id);
  const hash = await playDigest(bindings,target,"token",purchaseToken);
  await db.query(`INSERT INTO google_play_session_inventory(session_id,scope,revision,token_hashes) VALUES('new-install',$1,1,$2)
    ON CONFLICT(session_id,scope) DO UPDATE SET token_hashes=excluded.token_hashes`, [target,JSON.stringify([hash])]);
  const policy = await app.request("/api/v1/entitlements/google/play",{headers},bindings);
  expect(await policy.json()).toMatchObject({data:{singular_delivery:true}});
  const path = "/api/v1/entitlements/google/attribution";
  const claim = (body:object) => app.request(path,{method:"POST",headers,body:JSON.stringify(body)},bindings);
  const response = await claim({installation_id:installation});
  expect([response.status,await response.json()]).toMatchObject([200,{data:{receipt:{
    scope:`${target}:test`,order_id:orderId,event_name:event,currency:"USD",amount_micros:"4990000",
  }}}]);
  expect((await db.query("SELECT scope,event_name FROM google_play_first_charge WHERE order_id=$1",[orderId])).rows)
    .toEqual([{scope:`${target}:test`,event_name:event}]);
  // A receipt created before the rename must retry with the same transaction key and the new name.
  await db.query("UPDATE google_play_first_charge SET event_name=event_name || '_Test' WHERE scope=$1 AND order_id=$2",[`${target}:test`,orderId]);
  expect(await (await claim({installation_id:installation})).json()).toMatchObject({data:{receipt:{
    scope:`${target}:test`,order_id:orderId,event_name:event,
  }}});
  await claim({installation_id:installation,handed_off_order:orderId});
  expect(await (await claim({installation_id:installation})).json()).toMatchObject({data:{receipt:null}});
});
