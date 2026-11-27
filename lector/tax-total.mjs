export function parseArsPrice(text) {
  if (/\b(?:USD|EUR|GBP)\b/.test(text)) throw new Error("CURRENCY_UNVERIFIED");
  const match = text.replace(/\u00a0/g, " ").match(/(?:ARS|AR\$|\$)\s*([\d.]+(?:,\d{1,2})?)/);
  if (!match) throw new Error("PRICE_UNREADABLE");
  const value = Number(match[1].replace(/\./g, "").replace(",", "."));
  if (!Number.isFinite(value) || value <= 0 || value >= 1e9) throw new Error("PRICE_INVALID");
  return value;
}

export function quotedTotal(basePrice, taxes) {
  if (/^(?:Incluye|Incluidos?) impuestos y (?:otros )?cargos[.]?$/i.test(taxes.trim()))
    return basePrice;
  if (
    /^\+\s*(?:ARS|AR\$|\$)\s*[\d.]+(?:,\d{1,2})?\s+en impuestos y (?:otros )?cargos[.]?$/i.test(
      taxes.trim(),
    )
  )
    return Math.round((basePrice + parseArsPrice(taxes)) * 100) / 100;
  throw new Error("TAX_TOTAL_UNVERIFIED");
}
