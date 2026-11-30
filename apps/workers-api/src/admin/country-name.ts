import isoCountries from "i18n-iso-countries";

function countryAlpha2(code: string): string | undefined {
  if (/^[A-Z]{2}$/.test(code)) return isoCountries.isValid(code) ? code : undefined;
  return /^[A-Z]{3}$/.test(code) ? isoCountries.alpha3ToAlpha2(code) : undefined;
}

export function countryDisplayName(value: unknown): string {
  if (typeof value !== "string") return "";
  const alpha2 = countryAlpha2(value.trim().toUpperCase());
  if (!alpha2) return "";
  return new Intl.DisplayNames(["zh-CN"], { type: "region" }).of(alpha2) ?? alpha2;
}

// Apple and Play may use different ISO code lengths for the same storefront country.
export function countryCodeAliases(value: string): string[] {
  const code = value.trim().toUpperCase();
  const alpha2 = countryAlpha2(code);
  const alpha3 = alpha2 && isoCountries.alpha2ToAlpha3(alpha2);
  return alpha2 && alpha3 ? [alpha2, alpha3] : [code];
}
