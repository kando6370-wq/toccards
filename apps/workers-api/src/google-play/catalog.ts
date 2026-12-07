import type { Env } from "../env";
import { isRecord } from "../subscription-config/model";
import type { PlayPlan } from "./purchases";
import { PlayError, publisher } from "./publisher";

// Permanent base-plan admission is limited to these two store applications. Other SKUs require Admin approval.
export function baselinePlayPlans(scope: string): PlayPlan[] {
  if (scope === "development:google_play:com.kando.kandoApp.beta") {
    return ["cardai-dev-weekly-auto-v2", "cardai-dev-yearly-auto-v2"].map(base_plan_id => ({ product_id:"cardai.dev", base_plan_id, offer_id:"" }));
  }
  if (scope === "production:google_play:com.cardai.tcg") {
    return ["cardai-weekly", "cardai-yearly"].map(base_plan_id => ({ product_id:"cardai.pro", base_plan_id, offer_id:"" }));
  }
  return [];
}

export function planKey(p: PlayPlan) { return JSON.stringify([p.product_id, p.base_plan_id, p.offer_id]); }
export function parsePlan(input: unknown): PlayPlan | null {
  if (!isRecord(input) || typeof input.product_id !== "string" || !/^[a-z0-9][a-z0-9._]{0,149}$/.test(input.product_id) ||
      typeof input.base_plan_id !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.base_plan_id) ||
      typeof input.offer_id !== "string" || (input.offer_id && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.offer_id))) return null;
  return { product_id:input.product_id,base_plan_id:input.base_plan_id,offer_id:input.offer_id };
}
async function list(env: Env, resource: string, field: string) {
  let token = "";
  const all: Record<string,unknown>[] = [], seen = new Set<string>();
  do {
    const data = await publisher(env, `${resource}?pageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
    if (data === undefined) break; // Play returns HTTP 204 for an empty subscription or offer list.
    if (!isRecord(data) || (data[field] !== undefined && !Array.isArray(data[field]))) throw new PlayError("GOOGLE_PLAY_CATALOG_UNAVAILABLE");
    all.push(...((data[field] ?? []) as unknown[]).filter(isRecord));
    token = typeof data.nextPageToken === "string" ? data.nextPageToken : "";
    if (token && seen.has(token)) throw new PlayError("GOOGLE_PLAY_CATALOG_UNAVAILABLE");
    seen.add(token);
  } while (token);
  return all;
}
export type PlayCatalogPlan = PlayPlan & { countries: string[]; billingPeriod: string | null; freeTrial: boolean; trial?: { countries: string[]; duration: string; periods: number } };
export function playDisplayId(p: PlayPlan): string { return [p.product_id, p.base_plan_id, p.offer_id].join('/'); }
export function planFromDisplayId(id: string): PlayPlan | null {
  const parts = id.split('/');
  if (parts.length === 3 && !parts[1] && /^[a-z0-9][a-z0-9._]{0,149}$/.test(parts[0]) && /^[a-z0-9][a-z0-9-]{0,62}$/.test(parts[2])) {
    return { product_id: parts[0], base_plan_id: "", offer_id: parts[2] };
  }
  return parts.length === 3 ? parsePlan({ product_id: parts[0], base_plan_id: parts[1], offer_id: parts[2] }) : null;
}

// The mobile Billing client exposes the backwards-compatible buy option for INAPP products.
export async function oneTimeCatalog(env: Env): Promise<PlayCatalogPlan[]> {
  const result: PlayCatalogPlan[] = [];
  for (const product of await list(env, "oneTimeProducts", "oneTimeProducts")) {
    if (product.packageName !== env.GOOGLE_PLAY_PACKAGE_NAME || typeof product.productId !== "string" || !Array.isArray(product.purchaseOptions)) continue;
    const options = product.purchaseOptions.filter(isRecord).filter(o => o.state === "ACTIVE" && isRecord(o.buyOption) && o.buyOption.legacyCompatible === true);
    if (options.length !== 1) continue;
    const option = options[0];
    if (!isRecord(option.buyOption) || option.buyOption.multiQuantityEnabled || typeof option.purchaseOptionId !== "string" || !Array.isArray(option.regionalPricingAndAvailabilityConfigs)) continue;
    const countries = option.regionalPricingAndAvailabilityConfigs.filter(isRecord).filter(r => r.availability === "AVAILABLE" && typeof r.regionCode === "string").map(r => String(r.regionCode));
    if (countries.length) result.push({ product_id: product.productId, base_plan_id: "", offer_id: option.purchaseOptionId, countries, billingPeriod: null, freeTrial: false });
  }
  return result;
}

export async function storeCatalog(env: Env) {
  if (!env.GOOGLE_PLAY_PUBLISHER_EMAIL?.trim() || !env.GOOGLE_PLAY_PUBLISHER_PRIVATE_KEY?.trim()) {
    throw new PlayError("GOOGLE_PLAY_PUBLISHER_NOT_CONFIGURED");
  }
  const catalog: PlayCatalogPlan[] = [];
  const now = Date.now();
  for (const product of await list(env, "subscriptions", "subscriptions")) {
    if (product.packageName !== env.GOOGLE_PLAY_PACKAGE_NAME || typeof product.productId !== "string" || !Array.isArray(product.basePlans) || product.archived) continue;
    for (const base of product.basePlans.filter(isRecord)) {
      if (base.state !== "ACTIVE" || !isRecord(base.autoRenewingBasePlanType) || typeof base.basePlanId !== "string") continue;
      const countries = Array.isArray(base.regionalConfigs) ? base.regionalConfigs.filter(isRecord)
        .filter(region => region.newSubscriberAvailability === true && typeof region.regionCode === "string").map(r => String(r.regionCode)) : [];
      if (!countries.length) continue;
      const duration = base.autoRenewingBasePlanType.billingPeriodDuration;
      const plan = {product_id:product.productId,base_plan_id:base.basePlanId,offer_id:"",countries,
        billingPeriod: typeof duration === "string" ? duration : null, freeTrial: false};
      catalog.push(plan);
      for (const offer of await list(env, `subscriptions/${encodeURIComponent(product.productId)}/basePlans/${encodeURIComponent(base.basePlanId)}/offers`, "subscriptionOffers")) {
        if (offer.state !== "ACTIVE" || offer.packageName !== product.packageName || offer.productId !== product.productId || offer.basePlanId !== base.basePlanId || typeof offer.offerId !== "string" || !offer.offerId) continue;
        if (offer.startTime != null && !(typeof offer.startTime === "string" && Date.parse(offer.startTime) <= now)) continue;
        if (offer.endTime != null && !(typeof offer.endTime === "string" && now < Date.parse(offer.endTime))) continue;
        const regions = Array.isArray(offer.regionalConfigs) ? offer.regionalConfigs.filter(isRecord).filter(r => r.newSubscriberAvailability === true && countries.includes(String(r.regionCode))).map(r => String(r.regionCode)) : [];
        const first = Array.isArray(offer.phases) ? offer.phases[0] : null;
        const freeRegions = isRecord(first) && Array.isArray(first.regionalConfigs) ? first.regionalConfigs.filter(isRecord)
          .filter(r => regions.includes(String(r.regionCode)) && isRecord(r.free)).map(r => String(r.regionCode)) : [];
        const trial = freeRegions.length && isRecord(first) && typeof first.duration === "string" && /^P[1-9]\d*[DWMY]$/.test(first.duration) &&
            Number.isSafeInteger(first.recurrenceCount) && Number(first.recurrenceCount) > 0
          ? { countries: freeRegions, duration: first.duration, periods: Number(first.recurrenceCount) } : undefined;
        if (regions.length) catalog.push({...plan,offer_id:offer.offerId,countries:regions,freeTrial:!!trial,trial});
      }
    }
  }
  return catalog;
}

export function displayConfig(input: unknown) {
  if (!isRecord(input) || typeof input.title !== "string" || !input.title.trim() || input.title.length > 120 || !Array.isArray(input.plans) || input.plans.length < 1 || input.plans.length > 12) return null;
  const plans: Array<PlayPlan & {label: string; is_default: boolean}> = [];
  for (const item of input.plans) {
    const plan = parsePlan(item);
    if (!plan || !isRecord(item) || typeof item.label !== "string" || !item.label.trim() || item.label.length > 100 || typeof item.is_default !== "boolean" || plans.some(p => planKey(p) === planKey(plan))) return null;
    plans.push({...plan,label:item.label.trim(),is_default:item.is_default});
  }
  return plans.filter(p => p.is_default).length === 1 ? {title:input.title.trim(),plans} : null;
}
