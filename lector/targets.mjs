import { publicBrowserUserAgent, buildSearchUrl } from "./read.mjs";
export function normalizeName(name) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(hotel|apart|spa|resort)\b/g, "")
    .replace(/[^a-z0-9]/g, "");
}
export function bookingUrl(raw) {
  try {
    const url = new URL(raw);
    if (
      url.hostname !== "www.booking.com" ||
      !/^\/hotel\/ar\/[a-z0-9-]+(?:\.[a-z-]+)?\.html$/.test(url.pathname)
    )
      return null;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}
export async function fetchSelectedHotels() {
  const endpoint = process.env.BOOKING_TARGETS_URL;
  const token = process.env.BOOKING_TARGETS_TOKEN;
  if (!endpoint || !token) throw new Error("PMS_TARGETS_CONFIG_REQUIRED");
  const url = new URL(endpoint);
  if (url.protocol !== "https:") throw new Error("PMS_TARGETS_HTTPS_REQUIRED");
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(30000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`PMS_TARGETS_HTTP_${response.status}`);
  const data = await response.json();
  if (
    !Array.isArray(data.hotels) ||
    data.hotels.some((h) => typeof h.id !== "string" || typeof h.name !== "string")
  )
    throw new Error("PMS_TARGETS_INVALID");
  return data.hotels;
}
export async function resolveBookingHotel(browser, hotel, stay) {
  // La identidad verificada (dirección pública + id de Booking) la manda el PMS.
  // Si falta, se busca por nombre en la ciudad del alojamiento.
  const configured = bookingUrl(hotel.booking_url ?? "") ?? bookingUrl(hotel.url ?? "");
  if (configured) return { ...hotel, booking_url: configured };
  const context = await browser.newContext({
    locale: "es-AR",
    userAgent: await publicBrowserUserAgent(browser),
  });
  try {
    const page = await context.newPage();
    const searchName = hotel.name
      .replace(/\b(hotel|spa)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    const wanted = normalizeName(hotel.name);
    let urls = [];
    const observed = [];
    const parts = (hotel.address ?? "").split(",").map((p) => p.trim());
    const city =
      parts.map((p) => p.match(/^[A-Z]?\d{4}[A-Z]{0,3}\s+(.+)$/)?.[1]).find(Boolean) ??
      parts.at(-3) ??
      "";
    for (const name of [searchName + " " + city, hotel.name]) {
      await page.goto(buildSearchUrl({ ...stay, name }), {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      });
      try {
        await page.locator('[data-testid="property-card"]').first().waitFor({ timeout: 20000 });
      } catch {
        continue;
      }
      const candidates = await page.locator('[data-testid="property-card"]').evaluateAll((cards) =>
        cards.map((card) => ({
          name: card.querySelector('[data-testid="title"]')?.textContent ?? "",
          url: card.querySelector('[data-testid="title-link"]')?.href ?? "",
          address: card.querySelector('[data-testid="address-link"]')?.textContent ?? "",
        })),
      );
      observed.push(...candidates.map(({ name, address }) => ({ name, address })));
      const matches = candidates.filter(
        (c) =>
          wanted &&
          normalizeName(c.name) === wanted &&
          (!city || normalizeName(c.address).includes(normalizeName(city))) &&
          bookingUrl(c.url),
      );
      urls = [...new Set(matches.map((c) => bookingUrl(c.url)))];
      if (urls.length > 1) throw new Error("BOOKING_HOTEL_AMBIGUOUS");
      if (urls.length === 1) break;
    }
    if (urls.length !== 1) {
      if (false)
        console.log(
          JSON.stringify({ diagnostic: "hotel_identity", hotel: hotel.name, candidates: observed }),
        );
      throw new Error("BOOKING_HOTEL_NOT_RESOLVED");
    }
    return { ...hotel, booking_url: urls[0] };
  } finally {
    await context.close();
  }
}

export async function importQuotes(quotes) {
  const response = await fetch(process.env.BOOKING_TARGETS_URL, {
    method: "POST",
    redirect: "error",
    headers: {
      Authorization: `Bearer ${process.env.BOOKING_TARGETS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ quotes }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`PMS_IMPORT_HTTP_${response.status}`);
  const result = await response.json();
  if (result.errors?.length)
    throw new Error(`PMS_IMPORT_REJECTED: ${JSON.stringify(result.errors)}`);
  return result.imported;
}
