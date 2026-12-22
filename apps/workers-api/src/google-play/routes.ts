import { Hono } from "hono";
import { verifyAndroidInstallation } from "../auth/android-integrity";
import type { Env } from "../env";
import { authenticateOwner, type AuthenticatedOwner } from "../owner-auth";
import { publicConfig } from "../subscription-config/routes";
import { oneTimeCatalog, planFromDisplayId, playDisplayId } from "./catalog";
import { isPageType, isRecord, parseDisplayConfig, referencedProducts, type DisplayConfig } from "../subscription-config/model";
import { googlePlayAccess, googlePlayScope, playOwnerId } from "./access";
import { syncOrder, testRevenueFrom } from "./orders";
import { accountRef, syncPurchase, utc, type PlayPlan } from "./purchases";
import { playDigest, PlayError, tokenValid } from "./publisher";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const playRoutes = new Hono<{ Bindings: Env; Variables: { owner: AuthenticatedOwner } }>();
const failure = (code: string) => ({ success: false as const, error: { code } });
const guard: import("hono").MiddlewareHandler<{ Bindings: Env; Variables: { owner: AuthenticatedOwner } }> = async (c, next) => {
  const auth = await authenticateOwner(c.env, c.req.header("Authorization"));
  if (auth.status !== "ok") return c.json(failure(auth.status === "unauthorized" ? "UNAUTHORIZED" : "INTERNAL_ERROR"), auth.status === "unauthorized" ? 401 : 500);
  if (auth.owner.platform !== "android") return c.json(failure("GOOGLE_PLAY_PLATFORM_UNAVAILABLE"), 403);
  c.set("owner", auth.owner);
  await next();
};
playRoutes.use("/entitlements/google/*", guard);
playRoutes.use("/google-play/catalog", guard);
playRoutes.onError((error, c) => {
  if (error instanceof PlayError) return c.json(failure(error.code), error.status);
  console.error("Google Play request failed", c.req.path);
  return c.json(failure("GOOGLE_PLAY_UNAVAILABLE"), 503);
});
async function currentPolicy(env: Env, owner: AuthenticatedOwner, headers: Headers) {
  const scope = googlePlayScope(env);
  const { cohort: _cohort, ...policy } = await googlePlayAccess(env, owner, headers);
  return { success: true, data: { ...policy, package_name: env.GOOGLE_PLAY_PACKAGE_NAME ?? null,
    installation_binding: scope ? owner.session_id : null,
    singular_delivery: Boolean(scope && (utc(env.GOOGLE_PLAY_SINGULAR_SDK_FROM) || testRevenueFrom(env))),
    account_ref: policy.can_purchase && scope ? await accountRef(env, scope, playOwnerId(owner)) : null } };
}
playRoutes.get("/entitlements/google/play", async c => c.json(await currentPolicy(c.env, c.get("owner"), c.req.raw.headers)));
playRoutes.post("/entitlements/google/play", async c => {
  const owner = c.get("owner"), scope = googlePlayScope(c.env);
  if (!scope) throw new PlayError("GOOGLE_PLAY_UNAVAILABLE");
  const body: unknown = await c.req.json().catch(() => null);
  if (!isRecord(body) || body.session_id !== owner.session_id || !Array.isArray(body.purchase_tokens) ||
      body.purchase_tokens.length > 32 || !body.purchase_tokens.every(tokenValid) ||
      new Set(body.purchase_tokens).size !== body.purchase_tokens.length || typeof body.expected_revision !== "number" ||
      !Number.isSafeInteger(body.expected_revision) || body.expected_revision < 0) return c.json(failure("VALIDATION_ERROR"), 422);
  const tokens = body.purchase_tokens as string[], revision = body.expected_revision;
  const hashes = await Promise.all(tokens.map(token => playDigest(c.env, scope, "token", token)));
  // Remove absent purchases first. A slow verification cannot re-grant them after a newer snapshot.
  const reserved = revision === 0 ? await c.env.DB.prepare(
    "INSERT INTO google_play_session_inventory(session_id,scope,revision,token_hashes) VALUES(?,?,1,'[]') ON CONFLICT DO NOTHING"
  ).bind(owner.session_id, scope).run() : await c.env.DB.prepare(
    `UPDATE google_play_session_inventory SET revision=revision+1, token_hashes=(
      SELECT COALESCE(jsonb_agg(hash),'[]') FROM jsonb_array_elements_text(token_hashes) AS owned(hash)
      WHERE jsonb_exists(?::text::jsonb, hash)) WHERE session_id=? AND scope=? AND revision=?`
  ).bind(JSON.stringify(hashes), owner.session_id, scope, revision).run();
  if (reserved.meta.changes !== 1) throw new PlayError("GOOGLE_PLAY_INVENTORY_CHANGED", 409);
  if (tokens.length) {
    if (typeof body.device_id !== "string" || typeof body.request_nonce !== "string") throw new PlayError("GOOGLE_PLAY_BUILD_UNVERIFIED", 403);
    const proof = await verifyAndroidInstallation(c.env, body.integrity_token, { deviceId:body.device_id, requestNonce:body.request_nonce,
      sessionId:owner.session_id, requestContext:["current-purchases",String(revision),...tokens].join("\n") });
    if (typeof proof === "string" || proof.build?.package_name !== c.env.GOOGLE_PLAY_PACKAGE_NAME?.trim()) {
      throw new PlayError("GOOGLE_PLAY_BUILD_UNVERIFIED", proof === "unavailable" ? 503 : 403);
    }
    const verified: string[] = [];
    let rejected: PlayError | undefined;
    for (const [index, token] of tokens.entries()) {
      try {
        await syncPurchase(c.env, scope, token);
        verified.push(hashes[index]!);
      } catch (error) {
        if (!(error instanceof PlayError) || !["GOOGLE_PLAY_PLAN_NOT_APPROVED", "GOOGLE_PLAY_RECORD_NOT_FOUND", "GOOGLE_PLAY_UNCLAIMED", "GOOGLE_PLAY_OWNER_CONFLICT"].includes(error.code)) throw error;
        rejected = error;
      }
    }
    const saved = await c.env.DB.prepare("UPDATE google_play_session_inventory SET token_hashes=?::text::jsonb WHERE session_id=? AND scope=? AND revision=?")
      .bind(JSON.stringify(verified), owner.session_id, scope, revision+1).run();
    if (saved.meta.changes !== 1) throw new PlayError("GOOGLE_PLAY_INVENTORY_CHANGED", 409);
    if (!verified.length && rejected) throw rejected;
  }
  const result = await currentPolicy(c.env, owner, c.req.raw.headers);
  if (result.data.inventory_revision !== revision + 1) throw new PlayError("GOOGLE_PLAY_INVENTORY_CHANGED", 409);
  return c.json(result);
});
playRoutes.post("/entitlements/google/installation", async c => {
  const owner = c.get("owner");
  const body: unknown = await c.req.json().catch(() => null);
  if (!isRecord(body) || typeof body.device_id !== "string" || typeof body.request_nonce !== "string") return c.json(failure("VALIDATION_ERROR"), 422);
  const result = await verifyAndroidInstallation(c.env, body.integrity_token, { deviceId: body.device_id, requestNonce: body.request_nonce, sessionId: owner.session_id });
  if (typeof result === "string" || !result.build || result.build.package_name !== c.env.GOOGLE_PLAY_PACKAGE_NAME?.trim()) {
    return c.json(failure("GOOGLE_PLAY_BUILD_UNVERIFIED"), result === "unavailable" ? 503 : 403);
  }
  const build = result.build;
  await c.env.DB.prepare(`INSERT INTO google_play_session_build(session_id,package_name,certificate_digest,version_code,verified_at)
    VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET certificate_digest=excluded.certificate_digest,
    version_code=excluded.version_code,verified_at=excluded.verified_at WHERE google_play_session_build.package_name=excluded.package_name
    AND google_play_session_build.version_code <= excluded.version_code AND google_play_session_build.verified_at <= excluded.verified_at`)
    .bind(owner.session_id, build.package_name, build.certificate_digest, build.version_code, build.verified_at).run();
  return c.json({ success: true });
});
playRoutes.get("/google-play/catalog", async c => {
  const placement = c.req.query("placement") ?? "page";
  if (!isPageType(placement)) return c.json(failure("VALIDATION_ERROR"), 422);
  const scope = googlePlayScope(c.env), owner = c.get("owner");
  const policy = await googlePlayAccess(c.env, owner, c.req.raw.headers);
  const showPlans = policy.access_policy === "metered" || (c.req.query("presentation") === "1" &&
    (policy.access_policy === "free_launch" || policy.can_purchase));
  if (!scope || !showPlans) return c.json({ success: true, data: { status: "not_applicable", config: null, products: [] } });
  const [active, config, approvedRows] = await Promise.all([
    c.env.DB.prepare(`SELECT a.revision AS selection_revision,c.id,c.revision,c.body FROM subscription_display_active a
      LEFT JOIN subscription_display_config c ON c.scope=a.scope AND c.page_type=a.page_type AND c.id=a.config_id
      WHERE a.scope=? AND a.page_type=?`).bind(scope,placement)
      .first<{ selection_revision:number; id:string|null; revision:number; body:DisplayConfig|null }>(),
    c.env.DB.prepare("SELECT published,revision FROM google_play_display WHERE scope=? AND placement=?").bind(scope, placement)
      .first<{published: unknown; revision: number}>(),
    c.env.DB.prepare("SELECT product_id,base_plan_id,offer_id FROM google_play_product WHERE scope=? ORDER BY product_id,base_plan_id,offer_id")
      .bind(scope).all<PlayPlan>(),
  ]);
  let products = approvedRows.results;
  if (c.req.query("checkout") === "1" && products.some(p => !p.base_plan_id)) {
    const available = new Set((await oneTimeCatalog(c.env)).map(playDisplayId));
    products = products.filter(p => p.base_plan_id || available.has(playDisplayId(p)));
  }
  let published = config?.published ?? null, revision = config?.revision ?? 0;
  // An explicit selection (including disable) takes precedence over pre-existing Play placements.
  if (active && active.selection_revision > 0) {
    published = null;
    revision = active.selection_revision;
    if (active.id) {
      const display = parseDisplayConfig(active.body, 278).config;
      const approved = new Set(products.map(playDisplayId));
      if (!display || referencedProducts(display, false).some(p => !approved.has(p.product_id))) throw new PlayError("INVALID_CONFIG");
      const plans = display.skus.flatMap(sku => [
        { ...planFromDisplayId(sku.product_id)!, label: sku.name, is_default: sku.is_default },
        ...(display.trial_enabled && sku.trial?.product_id ? [{ ...planFromDisplayId(sku.trial.product_id)!, label: sku.trial.name, is_default:false }] : []),
      ]);
      published = { title: display.name, plans, display: publicConfig(active.id,active.revision,display) };
    }
  }
  return c.json({ success: true, data: { status: published ? "configured" : "unconfigured", revision,
    config: published, products } });
});
playRoutes.post("/entitlements/google/verify", async c => {
  const owner = c.get("owner"), scope = googlePlayScope(c.env);
  const billingOwner = playOwnerId(owner);
  if (!scope) throw new PlayError("GOOGLE_PLAY_UNAVAILABLE");
  const body: unknown = await c.req.json().catch(() => null), id = c.req.header("Idempotency-Key");
  if (!id || !uuid.test(id) || !isRecord(body) || !tokenValid(body.purchase_token)) return c.json(failure("VALIDATION_ERROR"), 422);
  const hash = await playDigest(c.env, scope, "token", body.purchase_token);
  const prior = await c.env.DB.prepare(`INSERT INTO google_play_verify_request(scope,owner_id,request_id,token_hash,created_at)
    VALUES(?,?,?,?,?) ON CONFLICT(scope,owner_id,request_id) DO UPDATE SET request_id=excluded.request_id RETURNING token_hash,result`)
    .bind(scope, billingOwner, id, hash, new Date().toISOString()).first<{token_hash: string; result: Record<string, unknown> | null}>();
  if (!prior || hash !== prior.token_hash) return c.json(failure("IDEMPOTENCY_CONFLICT"), 409);
  if (prior.result) return c.json(prior.result);
  const response = { success: true, data: await syncPurchase(c.env, scope, body.purchase_token, billingOwner) };
  const saved = await c.env.DB.prepare(`UPDATE google_play_verify_request SET result=COALESCE(result,?::text::jsonb),status_code=200
    WHERE scope=? AND owner_id=? AND request_id=? RETURNING result`)
    .bind(JSON.stringify(response), scope, billingOwner, id).first<{ result: Record<string, unknown> }>();
  return c.json(saved!.result);
});

// A retry can return the same receipt to its installation. Another device cannot send it again.
playRoutes.post("/entitlements/google/attribution", async c => {
  const owner = c.get("owner"), scope = googlePlayScope(c.env), since = utc(c.env.GOOGLE_PLAY_SINGULAR_SDK_FROM);
  const billingOwner = playOwnerId(owner);
  const testSince = testRevenueFrom(c.env);
  if (!scope || (!since && !testSince)) return c.json({success:true, data:{receipt:null}});
  const body: unknown = await c.req.json().catch(() => null);
  if (!isRecord(body) || typeof body.installation_id !== "string" || !uuid.test(body.installation_id)) {
    return c.json(failure("VALIDATION_ERROR"), 422);
  }
  const install = await playDigest(c.env, scope, "attribution-install", body.installation_id);
  const liveScope = since ? scope : null, testScope = testSince ? `${scope}:test` : null;
  if (body.handed_off_order !== undefined) {
    if (typeof body.handed_off_order !== "string" || !body.handed_off_order || body.handed_off_order.length > 256) return c.json(failure("VALIDATION_ERROR"), 422);
    await c.env.DB.prepare(`UPDATE google_play_first_charge SET sdk_handoff_at=COALESCE(sdk_handoff_at,?)
      WHERE scope IN (?,?) AND owner_id IN (SELECT billing_id FROM google_play_owner WHERE effective_id=? AND active) AND install_hash=? AND order_id=?`)
      .bind(new Date().toISOString(), liveScope, testScope, billingOwner, install, body.handed_off_order).run();
    return c.json({success:true, data:{}});
  }
  const claim = () => c.env.DB.prepare(`UPDATE google_play_first_charge SET install_hash=?
    WHERE (scope,order_id) IN (SELECT scope,order_id FROM google_play_first_charge
      WHERE ((scope=? AND charged_at>=?) OR (scope=? AND charged_at>=?))
        AND owner_id IN (SELECT billing_id FROM google_play_owner WHERE effective_id=? AND active) AND sdk_handoff_at IS NULL
        AND (install_hash IS NULL OR install_hash=?) ORDER BY charged_at,order_id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING scope,order_id,product_id,
      -- Pending production license-test receipts may predate the event rename. Keep the stored receipt and deduplication key.
      CASE WHEN scope='production:google_play:com.cardai.tcg:test' THEN regexp_replace(event_name,'_Google_Prod_Test$','_Google_Prod')
        ELSE event_name END AS event_name,currency,amount_micros::text`)
    .bind(install, liveScope, since, testScope, testSince, billingOwner, install).first();
  let receipt = await claim();
  if (!receipt && testSince) {
    // A purchase callback can precede the scheduled Orders lookup. Keep that lookup off the entitlement path.
    const pending = await c.env.DB.prepare(`SELECT o.order_id FROM google_play_session_inventory i
      CROSS JOIN LATERAL jsonb_array_elements_text(i.token_hashes) AS owned(hash)
      JOIN google_play_purchase p ON p.scope=i.scope AND p.token_hash=owned.hash AND p.store_kind='test'
      JOIN google_play_owner buyer ON buyer.billing_id=p.owner_id AND buyer.active
      JOIN google_play_order o ON o.scope=p.scope AND o.store_kind=p.store_kind AND o.token_hash=p.token_hash AND o.order_id=p.latest_order_id
      WHERE i.session_id=? AND i.scope=? AND buyer.effective_id=? AND p.granted AND NOT p.superseded
        AND o.checked_at IS NULL AND o.next_check_at IS NULL LIMIT 1`)
      .bind(owner.session_id, scope, billingOwner).first<{order_id:string}>();
    if (pending) {
      try { await syncOrder(c.env, scope, "test", pending.order_id); }
      catch (error) {
        // If cron won the revision check, claim only its committed result, never the stale response.
        if (!(error instanceof PlayError) || error.code !== "GOOGLE_PLAY_ORDER_CHANGED") throw error;
      }
      receipt = await claim();
    }
  }
  return c.json({success:true, data:{receipt}});
});
