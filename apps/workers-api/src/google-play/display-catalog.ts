import type { Env } from "../env";
import type { CatalogLoader } from "../subscription-config/catalog";
import { SubscriptionConfigError } from "../subscription-config/model";
import { googlePlayScope } from "./access";
import { oneTimeCatalog, playDisplayId, storeCatalog } from "./catalog";
import type { PlayPlan } from "./purchases";

export function playConfigScope(env: Env): string {
  const scope = googlePlayScope(env);
  if (!scope) throw new SubscriptionConfigError("GOOGLE_PLAY_NOT_CONFIGURED", "Google Play is not configured.");
  return scope;
}

const periodNames: Record<string, string> = { P1W: "ONE_WEEK", P7D: "ONE_WEEK", P1M: "ONE_MONTH", P3M: "THREE_MONTHS", P1Y: "ONE_YEAR", P12M: "ONE_YEAR" };
export const loadPlayDisplayCatalog: CatalogLoader = async (env, types) => {
  const pkg = env.GOOGLE_PLAY_PACKAGE_NAME!.trim();
  const plans = (await Promise.all([
    types.has("subscription") ? storeCatalog(env) : [],
    types.has("non_consumable") ? oneTimeCatalog(env) : [],
  ])).flat();
  return { app_id: pkg, bundle_id: pkg, subscription_group_id: null, products: plans.map(plan => ({
    product_id: playDisplayId(plan), reference_name: [plan.product_id, plan.base_plan_id, plan.offer_id].filter(Boolean).join(" / "),
    product_type: plan.base_plan_id ? "subscription" : "non_consumable", subscription_group_id: plan.base_plan_id ? plan.product_id + "/" + plan.base_plan_id : null,
    period: plan.billingPeriod ? periodNames[plan.billingPeriod] ?? plan.billingPeriod : null,
    group_level: plan.base_plan_id ? 1 : null, state: "ACTIVE", has_free_trial: plan.freeTrial, countries: plan.countries,
    introductory_offers: plan.trial?.countries.map(territory => ({territory, mode: "FREE_TRIAL", duration: plan.trial!.duration,
      periods: plan.trial!.periods, start_date: null, end_date: null})) ?? [],
  })) };
};

export async function playProductAdmission(env: Env, products: Array<{ product_id: string }>) {
  const rows = await env.DB.prepare("SELECT product_id,base_plan_id,offer_id,revenue_event FROM google_play_product WHERE scope=?")
    .bind(playConfigScope(env)).all<PlayPlan & { revenue_event: string }>();
  const approved = new Map(rows.results.map(plan => [playDisplayId(plan), plan.revenue_event]));
  return products.map(p => ({ product_id: p.product_id, admitted: approved.has(p.product_id),
    reasons: approved.has(p.product_id) ? [] : ["DISPLAY_APPROVAL_REQUIRED"], singular_event_name: approved.get(p.product_id) ?? null }));
}
