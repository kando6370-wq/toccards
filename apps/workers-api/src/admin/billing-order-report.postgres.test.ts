import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { hashPassword } from "@kando/auth-core";
import { unzipSync, strFromU8 } from "fflate";
import { Hono } from "hono";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Env } from "../env";
import { PGliteDatabase } from "../test-support/pglite-database";
import { adminRoutes } from "./routes";

const app = new Hono<{ Bindings: Env }>().route("/admin", adminRoutes);
const playScope = "development:google_play:com.example.kando";
const otherScope = "development:google_play:com.example.other";
const productionPlayScope = "production:google_play:com.example.kando";
const stamp = (day: number) => `2026-11-${String(day).padStart(2, "0")}T10:00:00.000Z`;
const base = "/admin/billing/orders";
const notifications = "/admin/google-play/notifications";
let db: PGliteDatabase;
let env: Env;
let token: string;

beforeAll(async () => {
  // postgres.js uses fetch_types:false on Linux and Workers, so text[] arrives as wire text.
  db = await PGliteDatabase.create({ 1009: (wire) => wire });
  for (const migration of ["0000_business_schema", "0018_platform_account_isolation", "0019_google_play_subscriptions",
    "0020_google_play_first_charge", "0021_google_play_notification_details", "0022_google_play_guest_owners"]) {
    await db.exec(readFileSync(new URL(`../db/postgres/migrations/${migration}.sql`, import.meta.url), "utf8"));
  }
  env = { DB: db, APP_ENVIRONMENT: "development", APPLE_IAP_PRODUCT_IDS: "ios.weekly", GOOGLE_PLAY_PACKAGE_NAME: "com.example.kando",
    JWT_SECRET: "unified-order-fixture-jwt", CACHE_KV: {} as KVNamespace };
  await db.prepare("INSERT INTO admin_user(id,email,password_hash,role,status,created_at) VALUES('operator','billing@example.invalid',?,'operator','active',?)")
    .bind(await hashPassword("fixture-password"), stamp(1)).run();
  const login = await app.request("/admin/auth/login", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "billing@example.invalid", password: "fixture-password" }) }, env);
  expect(login.status).toBe(200);
  token = (await login.json() as { data: { access_token: string } }).data.access_token;
  await db.prepare(`INSERT INTO billing_purchase_chain (id,store,environment,original_transaction_id,product_id,entitlement_id,
    original_owner_type,original_owner_id,status,created_at,updated_at) VALUES ('apple-chain','app_store','Sandbox','apple','ios.weekly','pro','user','ios-uid','LIFETIME',?,?)`)
    .bind(stamp(1), stamp(1)).run();
  await db.prepare(`INSERT INTO billing_transaction (id,purchase_chain_id,store,environment,transaction_id,product_id,transaction_reason,status,business_status,
    source_notification_uuid,storefront_country_code,amount_micros,currency,amount_usd_micros,purchase_at,created_at,updated_at,charge_count)
    VALUES ('apple','apple-chain','app_store','Sandbox','apple','ios.weekly','PURCHASE','active','initial_purchase','asn','USA',10000000,'USD',10000000,?,?,?,1)`)
    .bind(stamp(3), stamp(3), stamp(3)).run();
  await db.exec(`INSERT INTO "user"(id,email,created_at,updated_at) VALUES ('android-uid','buyer@example.invalid','${stamp(1)}','${stamp(1)}');
    INSERT INTO platform_account(id,user_id,platform,created_at,updated_at) VALUES ('android-uid','android-uid','android','${stamp(1)}','${stamp(1)}');
    INSERT INTO anonymous_account(id,device_id,platform,created_at)
    VALUES ('100101','guest-install','android','${stamp(1)}');
    INSERT INTO app_installation(installation_id,platform,first_seen_at,last_seen_at,uid) VALUES
    ('guest-install','Android','${stamp(1)}','${stamp(1)}','100101'),
    ('android-install','Android','${stamp(2)}','${stamp(2)}','android-uid'), ('different-platform','iOS','${stamp(1)}','${stamp(1)}','android-uid')`);
  for (const [scope, store, orderId, purchase] of [[playScope, "test", "trial", "first"], [playScope, "test", "paid", "current"],
    [playScope, "live", "live", "live"], [otherScope, "test", "other-package", "other"],
    [productionPlayScope, "live", "production-order", "prod-live"]]) {
    const date = stamp(orderId === "trial" ? 2 : 4);
    const owner = scope === playScope && store === "test" ? "guest:100101" : "android-uid";
    await db.prepare(`INSERT INTO google_play_purchase (scope,token_hash,token_encrypted,chain_id,store_kind,state,expires_at,auto_renew,superseded,latest_order_id,owner_id)
      VALUES (?,?,?,'shared-chain',?,'CANCELED','2099-01-01T00:00:00.000Z',false,?,?,?)`)
      .bind(scope, purchase, "sealed-fixture", store, purchase === "first", orderId, owner).run();
    await db.prepare(`INSERT INTO google_play_order(scope,store_kind,order_id,token_hash,owner_id,product_id,base_plan_id,country,currency,period_start,free_trial)
      VALUES (?,?,?,?,?,'android.premium','monthly','US','USD',?,?)`)
      .bind(scope, store, orderId, purchase, owner, date, orderId === "trial").run();
    const amount = orderId === "trial" ? 0 : orderId === "paid" ? 20_000_000 : 99_000_000;
    await db.prepare("INSERT INTO google_play_order_event VALUES (?,?,?,'charge','charge',?,?,?)").bind(scope, store, orderId, date, amount, amount).run();
  }
  await db.prepare(`INSERT INTO google_play_order_event VALUES
    (?,'test','paid','partial-1','refund',?,2000000,2000000), (?,'test','paid','partial-2','refund',?,3000000,3000000)`)
    .bind(playScope, stamp(4), playScope, stamp(5)).run();
  await db.prepare(`INSERT INTO google_play_inbox(scope,topic,message_id,kind,token_hash,order_id,event_at,received_at,state,redacted_payload)
    VALUES (?,'pubsub','refund-1','voided:2','current','paid',?,?,'processed','{"voidedPurchaseNotification":{"refundType":2}}'),
      (?,'pubsub','review-1','refund_review',NULL,NULL,?,?,'quarantined','{"pendingRefundReviewNotification":{"refundReason":7}}'),
      (?,'pubsub','review-legacy','refund_review',NULL,NULL,?,?,'quarantined',NULL),
      (?,'pubsub','foreign','voided:2','other','other-package',?,?,'processed',NULL)`)
    .bind(playScope, stamp(5), stamp(5), playScope, stamp(6), stamp(6), playScope, stamp(6), stamp(6), otherScope, stamp(5), stamp(5)).run();
}, 30_000);
afterAll(async () => { await db?.close(); });

function get(path: string, environment = env) { return app.request(path, { headers: { authorization: `Bearer ${token}` } }, environment); }
async function data(path: string, environment = env) {
  const response = await get(path, environment);
  const body = await response.json() as { success: boolean; data: unknown };
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.success).toBe(true);
  return body.data;
}

it("combines Apple and Play once per order, calculates complete totals before globally paginating", async () => {
  const filtered = `${base}?environment=Sandbox&page_size=1`;
  expect(await data(filtered)).toMatchObject({ total: 3, page_size: 1,
    items: [{ order_id: "paid", original_transaction_id: "trial", platform: "Android", order_time: stamp(5),
      order_status: "partial_refund", subscription_status: "ACTIVE", auto_renew: 0, charge_count: 1,
      install_time: stamp(1), amount_usd_micros: 20_000_000, net_amount_usd_micros: 15_000_000, refunded_amount_usd_micros: 5_000_000 }],
    summary: { amount_usd_micros: 25_000_000, refunded_amount_usd_micros: 5_000_000, missing_amount_count: 0 },
  });
  expect(await data(`${filtered}&page=2`)).toMatchObject({ items: [{ order_id: "apple", platform: "iOS", subscription_status: "ACTIVE" }] });
  expect(await data(`${filtered}&page=3`)).toMatchObject({ items: [{ order_id: "trial", platform: "Android", order_status: "trial", charge_count: 0 }] });
  expect(await data(`${base}?environment=Production`)).toMatchObject({ total: 1, items: [{ order_id: "live", uid: "android-uid", install_time: stamp(2) }] });
});

it("reports the Play first charge when access begins inside, but not at the end of, the order period", async () => {
  const path = `${base}?platform=Android&environment=Production`;
  await db.exec("BEGIN");
  try {
    const startedAt = new Date(Date.parse(stamp(4)) + 242).toISOString();
    await db.prepare("UPDATE google_play_purchase SET started_at=? WHERE scope=? AND token_hash='live'").bind(startedAt, playScope).run();
    const setEnd = (end: string) => db.prepare("UPDATE google_play_order SET period_end=? WHERE scope=? AND order_id='live'")
      .bind(end, playScope).run();
    await setEnd(stamp(5));
    expect(await data(path)).toMatchObject({ items: [{ order_id: "live", order_status: "initial_purchase" }] });
    await setEnd(startedAt);
    expect(await data(path)).toMatchObject({ items: [{ order_id: "live", order_status: "charged" }] });
  } finally {
    await db.exec("ROLLBACK");
  }
});

it("keeps the guest order tied to its original Android installation after the installation UID changes", async () => {
  const path = `${base}?platform=Android&order_id=paid`;
  await db.exec("BEGIN");
  try {
    await db.exec(`UPDATE anonymous_account SET upgraded_user_id='android-uid' WHERE id='100101';
      UPDATE app_installation SET uid='next-guest' WHERE installation_id='guest-install'`);
    expect(await data(path)).toMatchObject({ total: 1, items: [{ uid: "guest:100101", install_time: stamp(1) }] });
    await db.exec("UPDATE app_installation SET platform='iOS' WHERE installation_id='guest-install'");
    expect(await data(path)).toMatchObject({ items: [{ install_time: null }] });
    await db.exec("DELETE FROM app_installation WHERE installation_id='guest-install'");
    expect(await data(path)).toMatchObject({ total: 1, items: [{ uid: "guest:100101", install_time: null }] });
  } finally {
    await db.exec("ROLLBACK");
  }
});

it("excludes an unknown net amount without losing a separately confirmed successful refund", async () => {
  await db.prepare("INSERT INTO google_play_order_event VALUES (?,'test','paid','unknown-refund','refund',?,1000000,NULL)")
    .bind(playScope, stamp(5)).run();
  try {
    expect(await data(`${base}?platform=Android&order_id=paid`)).toMatchObject({
      total: 1, items: [{ amount_usd_micros: 20_000_000, net_amount_usd_micros: null, refunded_amount_usd_micros: 5_000_000 }],
      summary: { amount_usd_micros: null, refunded_amount_usd_micros: 5_000_000, missing_amount_count: 1, missing_refunded_amount_count: 1 },
    });
  } finally {
    await db.prepare("DELETE FROM google_play_order_event WHERE scope=? AND store_kind='test' AND order_id='paid' AND event_key='unknown-refund'")
      .bind(playScope).run();
  }
});

it("uses the same scope, SKU, state and UTC boundaries for the list and XLSX", async () => {
  const filters = new URLSearchParams({ platform: "Android", environment: "Sandbox", uid: "GUEST:100101", country: "US,FR",
    sku: "android.premium / monthly", status: "partial_refund", subscription_status: "ACTIVE", auto_renew: "false", charge_count: "1",
    install_from: stamp(1), install_to: stamp(1), purchase_from: stamp(5), purchase_to: stamp(5) });
  expect(await data(`${base}?${filters}`)).toMatchObject({ total: 1 });
  const res = await get(`${base}/export?${filters}`);
  expect(res.status).toBe(200);
  const sheet = strFromU8(unzipSync(new Uint8Array(await res.arrayBuffer()))["xl/worksheets/sheet1.xml"]);
  expect(sheet).toContain("退款金额（USD）");
  expect(sheet).toContain(">paid<");
  expect(sheet).toContain(stamp(1));
  expect(sheet).toContain("<v>20</v>");
  expect(sheet).toContain("<v>5</v>");
  expect(sheet.match(/<row /g)).toHaveLength(2);
  expect(await data(`${base}?environment=Sandbox&country=US`)).toMatchObject({ total: 3 });
  expect(await data(`${base}/options`)).toMatchObject({ countries: ["US"] });
  expect(await data(`${base}/options?platform=iOS`)).toEqual({ countries: ["US"], skus: ["ios.weekly"], google_play_configured: true });
  expect(await data(`${base}/options?platform=Android`)).toEqual({ countries: ["US"], skus: ["android.premium / monthly"], google_play_configured: true });
  expect((await get(`${base}?purchase_from=${stamp(6)}&purchase_to=${stamp(1)}`)).status).toBe(422);
  expect((await app.request(base, {}, env)).status).toBe(401);
});

it("keeps iOS available if this environment has no Play package and exposes the scope explicitly", async () => {
  const iosOnly = { ...env, GOOGLE_PLAY_PACKAGE_NAME: undefined, ANDROID_PLAY_PACKAGE_NAME: "com.example.kando" };
  expect(await data(`${base}?environment=Sandbox`, iosOnly)).toMatchObject({ total: 1, google_play_configured: false, items: [{ platform: "iOS" }] });
  expect((await get(`${base}?platform=Android`, iosOnly)).status).toBe(503);
});

it("includes stored Android orders in production reporting before Play billing is configured", async () => {
  const production: Env = { ...env, APP_ENVIRONMENT: "production", GOOGLE_PLAY_PACKAGE_NAME: undefined,
    ANDROID_PLAY_PACKAGE_NAME: "com.example.kando" };
  const live = `${base}?environment=Production`;
  expect(await data(live, production)).toMatchObject({
    total: 1, google_play_configured: true, items: [{ order_id: "production-order", platform: "Android" }],
    summary: { amount_usd_micros: 99_000_000, refunded_amount_usd_micros: 0 },
  });
  expect(await data(`${live}&platform=iOS`, production)).toMatchObject({ total: 0 });
  expect(await data(`${base}?platform=Android&environment=Sandbox`, production)).toMatchObject({ total: 0, items: [] });
  expect(await data(`${base}?environment=Sandbox`, production)).toMatchObject({
    total: 1, items: [{ order_id: "apple", platform: "iOS" }],
    summary: { amount_usd_micros: 10_000_000, refunded_amount_usd_micros: 0 },
  });
  expect(await data(`${base}/options?platform=Android`, production)).toEqual({
    countries: ["US"], skus: ["android.premium / monthly"], google_play_configured: false,
  });
  const exported = await get(`${base}/export?platform=Android&environment=Production`, production);
  expect(exported.status).toBe(200);
  const workbook = strFromU8(unzipSync(new Uint8Array(await exported.arrayBuffer()))["xl/worksheets/sheet1.xml"]);
  expect(workbook).toContain(">production-order<");
  const details = await data("/admin/google-play/orders?store_kind=live&order_id=production-order", production);
  expect(details).toMatchObject({ rows: [{ order_id: "production-order", kind: "charge", usd_micros: 99_000_000 }] });
  expect(await data(`${live}&platform=Android`, { ...production, GOOGLE_PLAY_PACKAGE_NAME: "com.example.other" }))
    .toMatchObject({ total: 0, items: [] });
});

it("finds notifications by a verified chain order across linked tokens and keeps unverified review reasons distinct", async () => {
  expect(await data(`${notifications}?original_order_id=trial&store_kind=test`)).toMatchObject({ total: 1,
    rows: [{ message_id: "refund-1", original_order_id: "trial", order_id: "paid", event_kind: "voided:2" }],
  });
  expect(await data(`${notifications}?original_order_id=other-package`)).toMatchObject({ total: 0 });
  expect(await data(`${notifications}/detail?topic=pubsub&message_id=refund-1`)).toMatchObject({ original_order_id: "trial", latest_order_id: "paid" });
  expect(await data(`${notifications}?event_kind=refund_review:7`)).toMatchObject({ total: 1, rows: [{ message_id: "review-1", kind: "refund_review" }] });
  expect(await data(`${notifications}?event_kind=refund_review:unverified`)).toMatchObject({ total: 1, rows: [{ message_id: "review-legacy" }] });
  expect(await data(`${notifications}?event_kind=refund_review`)).toMatchObject({ total: 2 });
  expect(await data(`${notifications}/options`)).toMatchObject({ kinds: ["refund_review:7", "refund_review:unverified", "voided:2"] });
});

it("distinguishes base plans in notification rows, details and filters while keeping parent SKU searches", async () => {
  const product = "cardai.dev", weekly = "cardai-dev-weekly-auto-v2", yearly = "cardai-dev-yearly-auto-v2";
  const weeklySku = `${product} / ${weekly}`, yearlySku = `${product} / ${yearly}`;
  await db.exec("BEGIN");
  try {
    await db.prepare(`UPDATE google_play_purchase SET product_id=?,base_plan_id=CASE WHEN token_hash='first' THEN ? ELSE ? END
      WHERE scope=? AND store_kind='test'`).bind(product, weekly, yearly, playScope).run();
    await db.prepare("UPDATE google_play_order SET product_id=?,base_plan_id=? WHERE scope=? AND store_kind='test'")
      .bind(product, weekly, playScope).run();
    await db.prepare(`INSERT INTO google_play_purchase(scope,token_hash,token_encrypted,chain_id,store_kind,product_id,base_plan_id)
      VALUES (?,'annual','sealed-fixture','annual-chain','test',?,?)`).bind(playScope, product, yearly).run();
    for (const [id, purchase, kind, snapshot] of [
      ["weekly", "first", "subscription:4", { subscriptionNotification: { subscriptionId: product } }],
      ["yearly", "annual", "subscription:2", { subscriptionNotification: {} }],
      ["changed-plan", "current", "subscription:2", { subscriptionNotification: { subscriptionId: product } }],
      ["different-product", "first", "subscription:2", { subscriptionNotification: { subscriptionId: "legacy.sub" } }],
      ["unverified", null, "subscription:4", { subscriptionNotification: { subscriptionId: product } }],
      ["one-time", null, "one_time:1", { oneTimeProductNotification: { sku: "coins.pack" } }],
    ] as const) {
      await db.prepare(`INSERT INTO google_play_inbox(scope,topic,message_id,kind,token_hash,event_at,received_at,state,redacted_payload)
        VALUES (?,'pubsub',?,?,?,?,?,'processed',?::jsonb)`).bind(playScope, id, kind, purchase, stamp(7), stamp(7), JSON.stringify(snapshot)).run();
    }
    const bySku = (sku: string) => data(`${notifications}?${new URLSearchParams({ sku })}`);
    const detail = (id: string) => data(`${notifications}/detail?topic=pubsub&message_id=${id}`);
    expect(await bySku(weeklySku)).toMatchObject({ total: 2, rows: [{ message_id: "weekly", sku: weeklySku }, { message_id: "refund-1", sku: weeklySku }] });
    expect(await bySku(yearlySku)).toMatchObject({ total: 1, rows: [{ message_id: "yearly", sku: yearlySku }] });
    expect(await bySku(product)).toMatchObject({ total: 5 });
    expect(await detail("refund-1")).toMatchObject({ sku: weeklySku });
    expect(await detail("changed-plan")).toMatchObject({ sku: product });
    expect(await detail("unverified")).toMatchObject({ sku: product });
    expect(await detail("different-product")).toMatchObject({ sku: "legacy.sub" });
    expect(await detail("one-time")).toMatchObject({ sku: "coins.pack" });
    expect(await data(`${notifications}/options`)).toMatchObject({ skus: [product, weeklySku, yearlySku, "coins.pack", "legacy.sub"] });
  } finally {
    await db.exec("ROLLBACK");
  }
});
