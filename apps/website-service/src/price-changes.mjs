export function finitePercent(value) {
 if (value == null) return null;
 const percent = Number(value);
 return Number.isFinite(percent) ? percent : null;
}

export function changeWindow(observedOn, baselineOn) {
 const days = (Date.parse(observedOn) - Date.parse(baselineOn)) / 86400000;
 return Number.isInteger(days) && days > 0 ? days + 'd' : null;
}
