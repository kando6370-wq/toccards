import type { Env } from "../env";
import type { AuthenticatedOwner } from "../owner-auth";

export function googlePlayScope(env: Env, packageName = env.GOOGLE_PLAY_PACKAGE_NAME): string | null {
  const name = packageName?.trim();
  if (!name || !/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(name) ||
      (env.APP_ENVIRONMENT !== "production" && env.APP_ENVIRONMENT !== "development")) return null;
  return `${env.APP_ENVIRONMENT}:google_play:${name}`;
}

export function playOwnerId(owner: AuthenticatedOwner): string {
  return owner.owner_type === "anonymous" ? `guest:${owner.data_space_id}` : owner.data_space_id;
}

export type PlayAccess = {
  access_policy: "free_launch" | "legacy_free" | "metered";
  premium: boolean;
  verified_build: number | null;
  inventory_revision: number;
  sales_available: boolean;
  can_purchase: boolean;
  expires_at: string | null;
  auto_renew: boolean | null;
  product_id: string | null;
  cohort: string | null;
};
const freeLaunch: PlayAccess = {
  inventory_revision: 0, verified_build: null, sales_available: false, access_policy: "free_launch", premium: false, can_purchase: false, expires_at: null,
  auto_renew: null, product_id: null, cohort: null,
};

export async function googlePlayAccess(env: Env, owner: AuthenticatedOwner, headers?: Headers, now = new Date()): Promise<PlayAccess> {
  if (owner.platform !== "android") throw new Error("Android session required");
  const scope = googlePlayScope(env);
  if (!scope) return freeLaunch;
  const row = await env.DB.prepare(`SELECT r.minimum_build, r.sales_enabled, r.metering_enabled,
      b.version_code, EXISTS (SELECT 1 FROM google_play_legacy_space l WHERE l.scope = r.scope AND
        ((l.owner_type = ? AND l.owner_id = ?) OR (l.owner_type = 'anonymous' AND ? = 'user' AND EXISTS
          (SELECT 1 FROM anonymous_account a WHERE a.id = l.owner_id AND a.platform = 'android' AND a.upgraded_user_id = ?)))) AS legacy,
      COALESCE(i.revision, 0) AS inventory_revision, g.expires_at, g.auto_renew, g.product_id
    FROM (SELECT ?::text AS scope) config LEFT JOIN google_play_rollout r ON r.scope = config.scope
    LEFT JOIN google_play_session_build b ON b.session_id = ? AND b.package_name = ?
    LEFT JOIN google_play_session_inventory i ON i.session_id = ? AND i.scope = config.scope
    LEFT JOIN LATERAL (SELECT p.expires_at, p.auto_renew, p.product_id FROM (
        SELECT jsonb_array_elements_text(i.token_hashes) AS token_hash
        UNION ALL
        SELECT legacy.token_hash FROM google_play_purchase legacy JOIN google_play_owner buyer ON buyer.billing_id = legacy.owner_id
        WHERE i.session_id IS NULL AND NOT ?::boolean AND buyer.effective_id = ? AND legacy.scope = config.scope AND legacy.granted
      ) visible JOIN google_play_purchase p ON p.scope = config.scope AND p.token_hash = visible.token_hash
      JOIN google_play_owner o ON o.billing_id = p.owner_id
      WHERE o.active AND p.granted AND NOT p.superseded AND (p.expires_at > ? OR (p.base_plan_id='' AND p.expires_at IS NULL))
        AND p.store_kind IN ('live', 'test')
      ORDER BY p.expires_at DESC, p.token_hash LIMIT 1) g ON true`)
    .bind(owner.owner_type, owner.data_space_id, owner.owner_type, owner.data_space_id, scope, owner.session_id,
      env.GOOGLE_PLAY_PACKAGE_NAME!.trim(), owner.session_id, headers?.get("X-Play-Current-Purchases") === "1", playOwnerId(owner), now.toISOString())
    .first<{minimum_build: number | null; version_code: number | null; sales_enabled: boolean; metering_enabled: boolean;
      inventory_revision: number; legacy: boolean; expires_at: string | null; auto_renew: boolean | null; product_id: string | null}>();
  if (!row) throw new Error("Unable to read Android access policy");
  const licensedBilling = row.metering_enabled && row.minimum_build !== null &&
    row.version_code !== null && row.version_code >= row.minimum_build;
  // New sideloaded dev clients can exercise the same limits. Only a Play-verified build can open checkout.
  const devMetering = scope === "development:google_play:com.kando.kandoApp.beta" &&
    env.ANDROID_INTEGRITY_ALLOW_DEVELOPMENT === "true" && headers?.get("X-Play-Dev-Metering") === "1" &&
    row.version_code === null && (row.minimum_build === null || row.metering_enabled);
  // From Play build 244, a historic free snapshot no longer exempts the account from metering.
  const legacyFree = row.legacy && (row.version_code === null || row.version_code < 244);
  const metered = !legacyFree && (licensedBilling || devMetering);
  const canPurchase = Boolean(licensedBilling && row.sales_enabled && !row.product_id);
  return {
    access_policy: legacyFree ? "legacy_free" : metered ? "metered" : "free_launch",
    inventory_revision: row.inventory_revision, verified_build: row.version_code, sales_available: canPurchase,
    can_purchase: canPurchase,
    premium: row.product_id !== null, expires_at: row.expires_at, auto_renew: row.auto_renew,
    product_id: row.product_id, cohort: metered ? scope : null,
  };
}
