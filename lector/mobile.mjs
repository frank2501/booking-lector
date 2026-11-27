/** Booking en celular: el mismo buscador público, visto como un iPhone. Algunos
 * hoteles dan «Precio solo para celulares» (10% menos) y otros no; leyendo la
 * versión de celular se toma el precio real de cada uno, sin suponer descuentos. */
export const MOBILE_DEVICE = {
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  viewport: { width: 390, height: 664 },
  screen: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
};

/** La tarjeta de celular no muestra «1 noche, 2 adultos» ni la habitación: se
 * confirman con la búsqueda que la página trae embebida, sólo si coincide
 * exactamente con fechas, adultos, 1 habitación, sin niños y el mismo hotel. */
export function searchOffer(stores, job) {
  const rooms = new Set();
  const currencies = new Set();
  const names = new Set();
  const pages = new Set();
  let found = false;
  for (const raw of stores) {
    let queries;
    try {
      queries = JSON.parse(raw)?.ROOT_QUERY?.searchQueries;
    } catch {
      continue;
    }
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
        (input.nbChildren ?? 0) !== 0 ||
        String(input.location?.destId) !== String(job.hotel_id) ||
        input.location?.destType !== "HOTEL"
      )
        continue;
      for (const result of value?.results ?? []) {
        if (String(result.basicPropertyData?.id) !== String(job.hotel_id)) continue;
        found = true;
        if (typeof result.displayName?.text === "string") names.add(result.displayName.text.trim());
        if (typeof result.basicPropertyData?.pageName === "string")
          pages.add(result.basicPropertyData.pageName);
        const currency = result.priceDisplayInfoIrene?.displayPrice?.amountPerStay?.currency;
        if (currency) currencies.add(currency);
        for (const unit of result.matchingUnitConfigurations?.unitConfigurations ?? [])
          if (typeof unit?.name === "string" && unit.name.trim()) rooms.add(unit.name.trim());
      }
    }
  }
  if (!found) return null;
  const one = (set) => (set.size === 1 ? [...set][0] : null);
  return { rooms: [...rooms], currency: one(currencies), name: one(names), pageName: one(pages) };
}
