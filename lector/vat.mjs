import { quotedTotal } from "./tax-total.mjs";
/** User-configured 21% VAT, only for a verified pre-tax offer. Internal evidence. */
export function configuredVatQuote(stores, job, price, room, blockId) {
  // Sin bloque (la tarjeta de celular no lo trae) sólo vale una oferta única.
  if (!Number.isFinite(price) || price <= 0) return null;
  const matches = [];
  for (const raw of stores) {
    let store;
    try {
      store = JSON.parse(raw);
    } catch {
      continue;
    }
    const queries = store?.ROOT_QUERY?.searchQueries;
    if (!queries || typeof queries !== "object") continue;
    for (const [key, value] of Object.entries(queries)) {
      if (!key.startsWith("search(")) continue;
      let input;
      try {
        input = JSON.parse(key.slice(7, -1)).input;
      } catch {
        continue;
      }
      if (
        input?.dates?.checkin !== job.check_in ||
        input?.dates?.checkout !== job.check_out ||
        input.nbAdults !== job.adults ||
        input.nbRooms !== 1 ||
        input.nbChildren !== 0 ||
        String(input.location?.destId) !== job.hotel_id ||
        input.location?.destType !== "HOTEL"
      )
        continue;
      for (const result of value?.results ?? []) {
        if (String(result.basicPropertyData?.id) !== job.hotel_id) continue;
        const names =
          result.matchingUnitConfigurations?.unitConfigurations?.map((u) => u.name) ?? [];
        if (
          !names.some(
            (name) => typeof name === "string" && name.trim() === room.split("\n")[0].trim(),
          )
        )
          continue;
        if (!blockId && result.blocks?.length !== 1) continue;
        if (
          blockId &&
          !result.blocks?.some(
            (b) =>
              [
                b.blockId?.roomId,
                b.blockId?.policyGroupId,
                b.blockId?.occupancy,
                b.blockId?.mealPlanId,
                b.blockId?.packageId,
              ]
                .concat(b.blockId?.bundleId ? [b.blockId.bundleId] : [])
                .join("_") === blockId,
          )
        )
          continue;
        const info = result.priceDisplayInfoIrene;
        const amount = info?.displayPrice?.amountPerStay;
        if (
          amount?.currency !== "ARS" ||
          !Number.isFinite(amount.amountUnformatted) ||
          Math.abs(amount.amountUnformatted - price) > 0.51
        )
          continue;
        const explicit = info.chargesInfo?.translation?.replace(/\s+/g, " ").trim();
        if (explicit) {
          try {
            matches.push({
              total: quotedTotal(price, explicit),
              status: explicit.startsWith("+") ? "additional" : "included",
              description: explicit,
            });
          } catch {
            /* Unknown statements must remain incomplete. */
          }
          continue;
        }
        const translations = info.serverTranslations ?? [];
        // An empty charges list alone NEVER proves taxes are excluded.
        const net = translations.some(
          (t) => t.key === "tooltip_total_text" && t.value === "Total antes de impuestos",
        );
        const charges = info.excludedCharges?.excludeChargesList ?? [];
        const resident = residentTotal(
          charges,
          price,
          net,
          info.taxExceptions,
          info.excludedCharges?.excludeChargesAggregated?.amountPerStay,
        );
        if (resident === null) continue;
        if (resident !== undefined) {
          matches.push({
            total: resident,
            status: resident > price ? "additional" : "included",
            description: `resident_total_from_foreign_view: ${(resident - price).toFixed(2)} ARS`,
          });
          continue;
        }
        const aggregate = info.excludedCharges?.excludeChargesAggregated?.amountPerStay;
        const validCharges =
          charges.length > 0 &&
          charges.every(
            (charge) =>
              ["INCLUDED", "EXCLUDED"].includes(charge.chargeInclusion) &&
              charge.amountPerStay?.currency === "ARS" &&
              Number.isFinite(charge.amountPerStay.amountUnformatted) &&
              charge.amountPerStay.amountUnformatted >= 0,
          );
        const excluded = charges
          .filter((charge) => charge.chargeInclusion === "EXCLUDED")
          .reduce((sum, charge) => sum + (charge.amountPerStay?.amountUnformatted ?? NaN), 0);
        const allCharges = charges.reduce(
          (sum, charge) => sum + (charge.amountPerStay?.amountUnformatted ?? NaN),
          0,
        );
        if (
          validCharges &&
          !info.taxExceptions?.length &&
          aggregate?.currency === "ARS" &&
          Number.isFinite(aggregate.amountUnformatted) &&
          (Math.abs(excluded - aggregate.amountUnformatted) < 0.01 ||
            Math.abs(allCharges - aggregate.amountUnformatted) < 0.01)
        ) {
          matches.push({
            total: Math.round((price + excluded) * 100) / 100,
            status: excluded > 0 ? "additional" : "included",
            description: `structured_booking_charges: ${excluded.toFixed(2)} ARS excluded`,
          });
          continue;
        }
        if (
          !net ||
          info.chargesInfo?.translation ||
          info.excludedCharges?.excludeChargesList?.length ||
          info.taxExceptions?.length
        )
          continue;
        matches.push({
          total: Math.round(price * 121) / 100,
          status: "additional",
          description: "configured_vat_21: verified Booking pre-tax offer",
        });
      }
    }
  }
  if (!matches.length || new Set(matches.map((m) => JSON.stringify(m))).size !== 1) return null;
  return matches[0];
}

const IVA = 21;
const SERVICE = 22;
/** Fuera de Argentina Booking muestra la tarifa de turista extranjero: le saca el
 * IVA (cargo 21) y a veces marca el cargo 22 como «incluido» aunque un residente
 * lo paga aparte. Reconstruye el total de un residente sólo en las formas que
 * coincidieron siempre (13/11/2026: 412 noches leídas desde Argentina y desde
 * EE. UU.). undefined = cargos sin código (lógica anterior); null = ambiguo. */
export function residentTotal(charges, price, net, taxExceptions = [], aggregate) {
  if (!charges.length || taxExceptions?.length) return undefined;
  const valid = charges.every(
    (c) =>
      Number.isInteger(c.chargeType) &&
      ["INCLUDED", "EXCLUDED"].includes(c.chargeInclusion) &&
      c.amountPerStay?.currency === "ARS" &&
      Number.isFinite(c.amountPerStay.amountUnformatted) &&
      c.amountPerStay.amountUnformatted >= 0,
  );
  if (!charges.some((c) => Number.isInteger(c.chargeType))) return undefined;
  if (!valid) return null;
  // El total de cargos que informa Booking tiene que cerrar con el detalle.
  if (aggregate !== undefined) {
    const sum = (list) => list.reduce((t, c) => t + c.amountPerStay.amountUnformatted, 0);
    const excl = sum(charges.filter((c) => c.chargeInclusion === "EXCLUDED"));
    if (
      aggregate?.currency !== "ARS" ||
      !Number.isFinite(aggregate.amountUnformatted) ||
      (Math.abs(excl - aggregate.amountUnformatted) >= 0.01 &&
        Math.abs(sum(charges) - aggregate.amountUnformatted) >= 0.01)
    )
      return null;
  }
  // Otros cargos (p. ej. 3, tarifa fija) se ven distinto desde afuera: no adivinar.
  if (charges.some((c) => c.chargeType !== IVA && c.chargeType !== SERVICE)) return null;
  const amount = (c) => c.amountPerStay.amountUnformatted;
  const iva = charges.filter((c) => c.chargeType === IVA);
  const service = charges.filter((c) => c.chargeType === SERVICE);
  if (iva.length > 1 || service.length > 1) return null;
  const round = (n) => Math.round(n * 100) / 100;
  const excluded = charges
    .filter((c) => c.chargeInclusion === "EXCLUDED")
    .reduce((sum, c) => sum + amount(c), 0);
  const serviceIncluded = service.some((c) => c.chargeInclusion === "INCLUDED" && amount(c) > 0);
  if (iva.length) {
    // IVA «excluido» en 0: puede estar incluido o ser exención de extranjero.
    if (iva[0].chargeInclusion === "EXCLUDED" && amount(iva[0]) === 0) return null;
    if (serviceIncluded) return null;
    return round(price + excluded);
  }
  // Sin IVA: Booking lo sacó por ser extranjero. Sólo si dice «antes de impuestos».
  if (!net) return null;
  if (service.some((c) => c.chargeInclusion === "INCLUDED" && amount(c) === 0)) return null;
  const serviceAmount = service.reduce((sum, c) => sum + amount(c), 0);
  return round(price + serviceAmount + price * 0.21);
}
