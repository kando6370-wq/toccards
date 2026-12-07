import type { Env } from "../env";
import { isRecord } from "../subscription-config/model";
import { baselinePlayPlans } from "./catalog";
import { playDigest, PlayError, publisher, sealToken, tokenValid } from "./publisher";

export type PlayPlan = { product_id: string; base_plan_id: string; offer_id: string };
const grantingStates = new Set(["ACTIVE", "IN_GRACE_PERIOD", "CANCELED"]);
const states = new Set([...grantingStates, "ON_HOLD", "PAUSED", "EXPIRED", "PENDING", "PENDING_PURCHASE_CANCELED"]);
export function utc(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}
function record(value: unknown) { return isRecord(value) ? value : {}; }

export function verifiedPurchase(raw: unknown, plans: PlayPlan[], now: Date) {
  const value = record(raw);
  const state = typeof value.subscriptionState === "string" ? value.subscriptionState.replace(/^SUBSCRIPTION_STATE_/, "") : "";
  if (!states.has(state) || !Array.isArray(value.lineItems) || value.kind !== "androidpublisher#subscriptionPurchaseV2" ||
      (value.testPurchase !== undefined && !isRecord(value.testPurchase))) throw new PlayError("GOOGLE_PLAY_UNKNOWN_STATE");
  const items = value.lineItems.flatMap((input: unknown) => {
    const item = record(input), offer = record(item.offerDetails), renewal = record(item.autoRenewingPlan);
    if (!isRecord(item.autoRenewingPlan) || renewal.installmentDetails) return [];
    const plan = plans.find(p => p.product_id === item.productId && p.base_plan_id === offer.basePlanId && p.offer_id === (offer.offerId ?? ""));
    if (!plan) return [];
    const expires = utc(item.expiryTime);
    return [{ ...plan, expires, renew: renewal.autoRenewEnabled === true,
      orderId: typeof item.latestSuccessfulOrderId === "string" ? item.latestSuccessfulOrderId : null }];
  }).sort((a, b) => (b.expires ?? "").localeCompare(a.expires ?? ""));
  const item = items[0];
  if (!item) throw new PlayError("GOOGLE_PLAY_PLAN_NOT_APPROVED", 422);
  if (!item.expires && grantingStates.has(state)) throw new PlayError("GOOGLE_PLAY_UNKNOWN_STATE");
  const previous = record(value.outOfAppPurchaseContext);
  const accountRefs = [record(value.externalAccountIdentifiers).obfuscatedExternalAccountId,
    record(previous.expiredExternalAccountIdentifiers).obfuscatedExternalAccountId].filter((v): v is string => typeof v === "string" && v.length > 0);
  const predecessor = value.linkedPurchaseToken ?? previous.expiredPurchaseToken;
  const ack = value.acknowledgementState;
  if (ack !== "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" && ack !== "ACKNOWLEDGEMENT_STATE_PENDING") throw new PlayError("GOOGLE_PLAY_UNKNOWN_STATE");
  return { ...item, state, startedAt: utc(value.startTime), accountRefs, predecessor: tokenValid(predecessor) ? predecessor : null,
    granted: grantingStates.has(state) && item.expires !== null && item.expires > now.toISOString(),
    ack, store: value.testPurchase === undefined ? "live" : "test", country: typeof value.regionCode === "string" ? value.regionCode : null,
    orderIds: [...new Set(items.flatMap(i => i.orderId ? [i.orderId] : []))] };
}

function verifiedOneTime(raw: unknown, plans: PlayPlan[]) {
  const value = record(raw), status = record(value.purchaseStateContext).purchaseState;
  if (value.kind !== "androidpublisher#productPurchaseV2" || !["PURCHASED", "CANCELLED", "PENDING"].includes(String(status)) ||
      !Array.isArray(value.productLineItem) || value.productLineItem.length !== 1 ||
      (value.testPurchaseContext !== undefined && !isRecord(value.testPurchaseContext))) throw new PlayError("GOOGLE_PLAY_UNKNOWN_STATE");
  const item = record(value.productLineItem[0]), details = record(item.productOfferDetails);
  const plan = plans.find(p => !p.base_plan_id && p.product_id === item.productId && p.offer_id === details.purchaseOptionId);
  if (!plan || details.rentOfferDetails || details.preorderOfferDetails || details.offerId || (details.quantity ?? 1) !== 1) throw new PlayError("GOOGLE_PLAY_PLAN_NOT_APPROVED", 422);
  const ack = value.acknowledgementState;
  if (ack !== "ACKNOWLEDGEMENT_STATE_PENDING" && ack !== "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED") throw new PlayError("GOOGLE_PLAY_UNKNOWN_STATE");
  const orderId = typeof value.orderId === "string" ? value.orderId : null;
  const granted = status === "PURCHASED" && details.consumptionState === "CONSUMPTION_STATE_YET_TO_BE_CONSUMED" && details.refundableQuantity === 1;
  return { ...plan, ack, state: granted ? "ACTIVE" : status === "PENDING" ? "PENDING" : "REVOKED", granted, renew: null, expires: null,
    startedAt: utc(value.purchaseCompletionTime), predecessor: null, orderId, orderIds: orderId ? [orderId] : [],
    store: value.testPurchaseContext === undefined ? "live" : "test", country: typeof value.regionCode === "string" ? value.regionCode : null,
    accountRefs: typeof value.obfuscatedExternalAccountId === "string" ? [value.obfuscatedExternalAccountId] : [] };
}

export async function accountRef(env: Env, scope: string, ownerId: string) {
  const candidate = await playDigest(env, scope, "account", ownerId);
  const row = await env.DB.prepare(`INSERT INTO google_play_account(scope,owner_id,account_ref)
    VALUES(?,?,?) ON CONFLICT(scope,owner_id) DO UPDATE SET owner_id = excluded.owner_id RETURNING account_ref`)
    .bind(scope, ownerId, candidate).first<{account_ref: string}>();
  if (!row) throw new PlayError("GOOGLE_PLAY_UNAVAILABLE");
  return row.account_ref;
}

export async function syncPurchase(env: Env, scope: string, token: string, expectedOwner?: string, now = new Date()) {
  const hash = await playDigest(env, scope, "token", token);
  const lease = crypto.randomUUID();
  const stamp = now.toISOString();
  const leaseUntil = new Date(now.getTime() + 90_000).toISOString();
  const db = env.DB;
  const held = await db.prepare(`INSERT INTO google_play_purchase(scope,token_hash,token_encrypted,chain_id,lease_id,lease_until,next_check_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(scope,token_hash) DO UPDATE SET lease_id=excluded.lease_id,lease_until=excluded.lease_until
    WHERE google_play_purchase.lease_until IS NULL OR google_play_purchase.lease_until <= ?
    RETURNING owner_id,chain_id,store_kind,attempts,superseded,base_plan_id`)
    .bind(scope, hash, await sealToken(env, scope, token), hash, lease, leaseUntil, leaseUntil, stamp)
    .first<{owner_id: string | null; chain_id: string; store_kind: string | null; attempts: number; superseded: boolean; base_plan_id: string | null}>();
  if (!held) throw new PlayError("GOOGLE_PLAY_SYNC_PENDING", 409);
  try {
    const admitted = await db.prepare("SELECT product_id,base_plan_id,offer_id FROM google_play_product WHERE scope = ?")
      .bind(scope).all<PlayPlan>();
    const plans = [...admitted.results, ...baselinePlayPlans(scope)];
    const path = `tokens/${encodeURIComponent(token)}`;
    const oneTime = async () => verifiedOneTime(await publisher(env, `purchases/productsv2/${path}`), plans);
    let purchase;
    if (held.base_plan_id === "") purchase = await oneTime();
    else {
      try { purchase = verifiedPurchase(await publisher(env, `purchases/subscriptionsv2/${path}`), plans, now); }
      catch (error) {
        if (!(error instanceof PlayError) || error.status !== 404 || held.base_plan_id !== null || !plans.some(p => !p.base_plan_id)) throw error;
        purchase = await oneTime();
      }
    }
    const previousHash = purchase.predecessor ? await playDigest(env, scope, "token", purchase.predecessor) : null;
    const predecessor = previousHash && previousHash !== hash ? await db.prepare(`SELECT owner_id,chain_id,store_kind FROM google_play_purchase
      WHERE scope=? AND token_hash=?`).bind(scope, previousHash).first<typeof held>() : null;
    const owners = new Set([held.owner_id, predecessor?.owner_id].filter((v): v is string => Boolean(v)));
    for (const ref of new Set(purchase.accountRefs)) {
      const binding = await db.prepare("SELECT owner_id FROM google_play_account WHERE scope=? AND account_ref=?")
        .bind(scope, ref).first<{owner_id: string}>();
      if (!binding) throw new PlayError("GOOGLE_PLAY_UNCLAIMED", 409);
      owners.add(binding.owner_id);
    }
    const [ownerId] = owners;
    if (!ownerId) throw new PlayError("GOOGLE_PLAY_UNCLAIMED", 409);
    const bindings = await db.prepare(`SELECT billing_id,effective_id,active FROM google_play_owner
      WHERE billing_id IN (${[...owners].map(() => "?").join(",")})`).bind(...owners).all<{
        billing_id: string; effective_id: string; active: boolean;
      }>();
    const effectiveOwner = bindings.results[0]?.effective_id;
    if (!effectiveOwner || bindings.results.length !== owners.size || bindings.results.some(b => b.effective_id !== effectiveOwner) ||
        (expectedOwner && expectedOwner !== effectiveOwner) || [held.store_kind, predecessor?.store_kind].some(k => k && k !== purchase.store)) {
      throw new PlayError("GOOGLE_PLAY_OWNER_CONFLICT", 403);
    }
    const eligibleTest = purchase.store === "live" || Boolean(await db.prepare(`SELECT 1 FROM google_play_test_space t
      JOIN google_play_owner b ON b.billing_id=t.owner_id WHERE t.scope=? AND b.effective_id=? AND b.active`)
      .bind(scope, effectiveOwner).first());
    const liveOwner = bindings.results.every(b => b.active);
    const deliver = purchase.granted && !held.superseded && Boolean(liveOwner) && eligibleTest;
    const expiryMs = purchase.expires ? Date.parse(purchase.expires) : 0;
    const checkAt = new Date(Math.min(now.getTime() + (purchase.state === "PENDING" ? 60_000 : 6 * 3600_000),
      expiryMs > now.getTime() ? expiryMs : Infinity)).toISOString();
    const needsAck = deliver && purchase.ack === "ACKNOWLEDGEMENT_STATE_PENDING";
    const updates = [db.prepare(`UPDATE google_play_purchase SET owner_id=?, chain_id=?, previous_hash=COALESCE(previous_hash,?), store_kind=?,state=?,
      product_id=?,base_plan_id=?,offer_id=?,expires_at=?,auto_renew=?,granted=(? AND NOT superseded),acknowledgement=?,latest_order_id=?,country=?,
      started_at=COALESCE(started_at,?),checked_at=?,next_check_at=?,last_error=?,attempts=0 WHERE scope=? AND token_hash=? AND lease_id=? AND (owner_id IS NULL OR owner_id=?) RETURNING granted`)
      .bind(ownerId, predecessor?.chain_id ?? previousHash ?? held.chain_id, previousHash, purchase.store, purchase.state, purchase.product_id, purchase.base_plan_id,
        purchase.offer_id, purchase.expires, purchase.renew, deliver, purchase.ack, purchase.orderId, purchase.country, purchase.startedAt, stamp,
        purchase.state === "EXPIRED" || purchase.state === "REVOKED" || purchase.state === "PENDING_PURCHASE_CANCELED" ? null : needsAck ? stamp : checkAt,
        eligibleTest ? (liveOwner ? null : "OWNER_DELETED") : "TEST_SPACE_NOT_APPROVED", scope, hash, lease, ownerId)];
    // Save all known order IDs before a later renewal changes the latest successful order.
    for (const id of purchase.orderIds) updates.push(db.prepare(`INSERT INTO google_play_order(scope,store_kind,order_id,token_hash,owner_id,product_id,base_plan_id,country)
      SELECT scope,store_kind,?,token_hash,owner_id,product_id,base_plan_id,country FROM google_play_purchase WHERE scope=? AND token_hash=? AND lease_id=?
      ON CONFLICT(scope,store_kind,order_id) DO NOTHING`).bind(id, scope, hash, lease));
    if (previousHash && previousHash !== hash && purchase.predecessor && deliver) {
      // Replacement can arrive before its predecessor. Persist the link before the old token can be claimed.
      updates.push(db.prepare(`SELECT google_play_supersede_purchase(scope,?,?,COALESCE(?,owner_id),chain_id,store_kind,?)
        FROM google_play_purchase WHERE scope=? AND token_hash=? AND granted AND lease_id=?`)
        .bind(previousHash, await sealToken(env, scope, purchase.predecessor), predecessor?.owner_id ?? null, stamp, scope, hash, lease));
    }
    const results = await db.batch<{granted: boolean}>(updates);
    if (results[0]?.meta.changes !== 1) throw new PlayError("GOOGLE_PLAY_SYNC_PENDING", 409);
    // Delivery is durable before acknowledgement. On a timeout re-read Play's acknowledgement state first.
    const delivered = results[0].results[0]?.granted === true;
    if (needsAck && delivered) {
      await publisher(env, `purchases/${purchase.base_plan_id ? "subscriptions" : "products"}/${encodeURIComponent(purchase.product_id)}/tokens/${encodeURIComponent(token)}:acknowledge`, "POST");
      await db.prepare(`UPDATE google_play_purchase SET acknowledgement='ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',next_check_at=? WHERE scope=? AND token_hash=? AND lease_id=?`)
        .bind(checkAt, scope, hash, lease).run();
    }
    if (!eligibleTest && expectedOwner) throw new PlayError("GOOGLE_PLAY_TEST_SPACE_REQUIRED", 403);
    return { state: purchase.state, premium: delivered, expires_at: purchase.expires, auto_renew: purchase.renew };
  } catch (error) {
    const cause = error instanceof PlayError ? error : error instanceof Error && error.message === "GOOGLE_PLAY_OWNER_CONFLICT"
      ? new PlayError("GOOGLE_PLAY_OWNER_CONFLICT",403) : new PlayError("GOOGLE_PLAY_SYNC_UNAVAILABLE");
    if (cause.code !== "GOOGLE_PLAY_OWNER_CONFLICT") {
      const attempts = held.attempts + 1;
      const next = attempts >= 12 || cause.status === 404 ? null : new Date(now.getTime() + Math.min(3_600_000, 15_000 * 2 ** attempts)).toISOString();
      await db.prepare(`UPDATE google_play_purchase SET last_error=?,attempts=?,next_check_at=? WHERE scope=? AND token_hash=? AND lease_id=?`)
        .bind(cause.code, attempts, next, scope, hash, lease).run();
    }
    throw cause;
  } finally {
    await db.prepare("UPDATE google_play_purchase SET lease_until=NULL,lease_id=NULL WHERE scope=? AND token_hash=? AND lease_id=?")
      .bind(scope, hash, lease).run();
  }
}
