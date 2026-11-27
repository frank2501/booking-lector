import { parseArsPrice, quotedTotal } from "./tax-total.mjs";
export { parseArsPrice, quotedTotal } from "./tax-total.mjs";
import { configuredVatQuote } from "./vat.mjs";
import { MOBILE_DEVICE, searchOffer } from "./mobile.mjs";
/** Public browser only: fail on unverified dates, currency or hotel identity. */
export function uniqueQuotedPrice(texts) {
  const values = [...new Set(texts.filter((text) => text.trim()).map(parseArsPrice))];
  if (values.length !== 1) throw new Error("PRICE_AMBIGUOUS");
  return values[0];
}
export function displayedQuotedPrice(texts, cardText) {
  // Booking can show both a per-night subtotal and a stay price. The explicit
  // accessible “Precio”/“Precio actual” label identifies the displayed offer.
  const labels = [
    ...cardText
      .replace(/\u00a0/g, " ")
      .matchAll(/\bPrecio(?: actual)?\s+((?:ARS|AR\$|\$)\s*[\d.]+(?:,\d{1,2})?)/g),
  ].map((match) => match[1]);
  if (!labels.length) return uniqueQuotedPrice(texts);
  const price = uniqueQuotedPrice(labels);
  const amounts = texts.flatMap((text) =>
    [...text.replace(/\u00a0/g, " ").matchAll(/(?:ARS|AR\$|\$)\s*[\d.]+(?:,\d{1,2})?/g)].map(
      (match) => parseArsPrice(match[0]),
    ),
  );
  if (!amounts.includes(price)) throw new Error("PRICE_AMBIGUOUS");
  return price;
}
/**
 * Noches (y adultos, si los dice) del texto de estadía de una tarjeta.
 * Computadora: «3 noches, 2 adultos». Celular: «Precio para 3 noches:» o
 * «Precio para 1 semana:» (sin adultos). null si no se entiende.
 */
export function parseStayText(text) {
  const t = String(text ?? "").replace(/\s+/g, " ");
  const full = t.match(/(\d+)\s+noches?,\s*(\d+)\s+adultos?/i);
  if (full) return { nights: Number(full[1]), adults: Number(full[2]) };
  const nights = t.match(/precio para\s+(\d+)\s+noches?\b/i);
  if (nights) return { nights: Number(nights[1]), adults: null };
  const weeks = t.match(/precio para\s+(\d+)\s+semanas?\b/i);
  if (weeks) return { nights: Number(weeks[1]) * 7, adults: null };
  return null;
}

export function validateSearchContext(raw, job) {
  const url = new URL(raw);
  if (
    url.hostname !== "www.booking.com" ||
    !/^\/searchresults(?:\.[a-z-]+)?\.html$/.test(url.pathname) ||
    url.searchParams.get("checkin") !== job.check_in ||
    url.searchParams.get("checkout") !== job.check_out ||
    Number(url.searchParams.get("group_adults")) !== job.adults ||
    Number(url.searchParams.get("no_rooms") ?? "1") !== 1 ||
    Number(url.searchParams.get("group_children") ?? "0") !== 0 ||
    (job.hotel_id &&
      (url.searchParams.get("dest_id") !== job.hotel_id ||
        url.searchParams.get("dest_type") !== "hotel"))
  )
    throw new Error("SEARCH_CONTEXT_UNVERIFIED");
}
export function buildSearchUrl(job) {
  for (const value of [job.check_in, job.check_out]) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value
    )
      throw new Error("DATE_INVALID");
  }
  if (job.check_out <= job.check_in) throw new Error("DATE_RANGE_INVALID");
  if (!Number.isInteger(job.adults) || job.adults < 1 || job.adults > 10)
    throw new Error("ADULTS_INVALID");
  if (!job.name?.trim()) throw new Error("HOTEL_NAME_REQUIRED");
  const url = new URL("https://www.booking.com/searchresults.es-ar.html");
  for (const [key, value] of Object.entries({
    ss: job.name,
    checkin: job.check_in,
    checkout: job.check_out,
    group_adults: String(job.adults),
    group_children: "0",
    no_rooms: "1",
    selected_currency: "ARS",
  }))
    url.searchParams.set(key, value);
  if (job.hotel_id) {
    if (!/^[1-9]\d*$/.test(job.hotel_id)) throw new Error("HOTEL_ID_INVALID");
    url.searchParams.set("dest_id", job.hotel_id);
    url.searchParams.set("dest_type", "hotel");
  }
  return url.toString();
}
// Resolve only statements inside the matched hotel's card, never page-wide text.
export function resolveTaxQuote(priceTexts, cardText, taxTexts = []) {
  const price = displayedQuotedPrice(priceTexts, cardText);
  const lines = cardText.split(/\r?\n/).map((text) => text.replace(/\s+/g, " ").trim());
  const taxes = [
    ...new Set([
      ...taxTexts.map((text) => text.replace(/\s+/g, " ").trim()).filter(Boolean),
      ...lines.filter(
        (text) =>
          /^(?:Incluye|Incluidos?) impuestos y (?:otros )?cargos[.]?$/i.test(text) ||
          /^\+.*en impuestos y (?:otros )?cargos[.]?$/i.test(text),
      ),
    ]),
  ];
  if (taxes.length > 1) throw new Error("TAX_TOTAL_UNVERIFIED");
  const description = taxes[0] ?? "";
  return {
    price,
    total: description ? quotedTotal(price, description) : null,
    description,
    status: !description
      ? "not_disclosed"
      : description.startsWith("+")
        ? "additional"
        : "included",
  };
}
/** En celular la tarjeta «sin lugar» no trae enlace al hotel. Sólo se acepta
 * la primera tarjeta si la búsqueda embebida confirma el mismo id, la misma
 * dirección de Booking (pageName) y el mismo nombre que muestra la tarjeta. */
export async function soldOutMobileCard(card, index, slug, stores, job) {
  if (index !== 0) return false;
  const text = await card.innerText();
  if (!/no hay disponibilidad en este alojamiento para las fechas/i.test(text)) return false;
  const title = (
    await card
      .locator('[data-testid="title"]')
      .first()
      .innerText()
      .catch(() => "")
  )
    .replace(/\s+/g, " ")
    .trim();
  for (let waited = 0; waited <= 8000; waited += 500) {
    const offer = searchOffer(await stores(), job);
    if (offer)
      return !!title && offer.pageName === slug && offer.name?.replace(/\s+/g, " ") === title;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}
const userAgents = new WeakMap();
export async function publicBrowserUserAgent(browser) {
  if (userAgents.has(browser)) return userAgents.get(browser);
  const probe = await browser.newContext();
  try {
    const page = await probe.newPage();
    const actual = await page.evaluate(() => navigator.userAgent);
    const userAgent = actual.replace("HeadlessChrome/", "Chrome/");
    userAgents.set(browser, userAgent);
    return userAgent;
  } finally {
    await probe.close();
  }
}
export async function readPublicBooking(browser, job, options = {}) {
  const target = new URL(job.booking_url);
  if (
    target.hostname !== "www.booking.com" ||
    !/^\/hotel\/[a-z]{2}\/[a-z0-9-]+\.[a-z-]+\.html$/.test(target.pathname) ||
    target.search
  )
    throw new Error("BOOKING_URL_INVALID");
  if (!Number.isInteger(job.adults) || job.adults < 1 || job.adults > 10)
    throw new Error("ADULTS_INVALID");
  // Se lee como celular: es el precio que ve la mayoría y el que trae el
  // descuento «solo para celulares» cuando el hotel lo ofrece.
  const desktop = { userAgent: await publicBrowserUserAgent(browser) };
  const context = await browser.newContext({
    ...MOBILE_DEVICE,
    locale: "es-AR",
    timezoneId: "America/Argentina/Buenos_Aires",
  });
  let page;
  try {
    page = await context.newPage();
    page.on("response", (response) => {
      const request = response.request();
      if (request.isNavigationRequest() && request.frame() === page.mainFrame())
        options.onNavigation?.({ status: response.status(), url: response.url() });
    });
    buildSearchUrl(job);
    // Public hotel identity confirmed in previous exact-slug searches. The dated
    // result still must contain that same hotel's URL and match guests/currency.
    let hotelId = /^[1-9]\d*$/.test(String(job.booking_hotel_id ?? ""))
      ? String(job.booking_hotel_id)
      : null;
    if (!hotelId) {
      // La identidad pública del hotel se lee en la ficha de computadora.
      const lookup = await browser.newContext({ ...desktop, locale: "es-AR" });
      try {
        const hotelPage = await lookup.newPage();
        const hotelResponse = await hotelPage.goto(job.booking_url, {
          waitUntil: "domcontentloaded",
          timeout: 45000,
        });
        if (!hotelResponse?.ok()) throw new Error(`BOOKING_HTTP_${hotelResponse?.status() ?? 0}`);
        const identity = hotelPage.locator('input[name="highlighted_hotels"]').first();
        await identity.waitFor({ state: "attached", timeout: 20000 });
        hotelId = await identity.inputValue();
        if (new URL(hotelPage.url()).pathname !== target.pathname || !/^[1-9]\d*$/.test(hotelId))
          throw new Error("HOTEL_ID_UNVERIFIED");
      } finally {
        await lookup.close();
      }
    }
    const searchJob = { ...job, hotel_id: hotelId };
    const response = await page.goto(buildSearchUrl(searchJob), {
      waitUntil: "domcontentloaded",
      timeout: 45000,
    });
    if (!response?.ok()) throw new Error(`BOOKING_HTTP_${response?.status() ?? 0}`);
    const results = page;
    const returned = new URL(results.url());
    if (!returned.searchParams.has("checkin") || !returned.searchParams.has("checkout"))
      throw new Error("BOOKING_DATES_REMOVED_BY_SOURCE");
    validateSearchContext(results.url(), searchJob);
    await results.locator('[data-testid="property-card"]').first().waitFor({ timeout: 20000 });
    validateSearchContext(results.url(), searchJob);
    const slug = target.pathname.split("/").at(-1).split(".")[0];
    const cards = results.locator('[data-testid="property-card"]');
    const embedded = async () =>
      results.locator('script[data-capla-store-data="apollo"]').allTextContents();
    for (let i = 0; i < (await cards.count()); i++) {
      const card = cards.nth(i);
      const links = await card.locator("a[href]").evaluateAll((nodes) => nodes.map((n) => n.href));
      if (
        !(await soldOutMobileCard(card, i, slug, () => embedded(), searchJob)) &&
        !links.some((raw) => {
          try {
            const u = new URL(raw);
            return (
              u.hostname === "www.booking.com" &&
              u.pathname.startsWith(`/hotel/${target.pathname.split("/")[2]}/${slug}.`)
            );
          } catch {
            return false;
          }
        })
      )
        continue;
      const text = await card.innerText();
      if (
        /no (?:est[aá] )?disponible en nuestra p[aá]gina para tus fechas|no hay disponibilidad en este alojamiento para las fechas/i.test(
          text,
        )
      )
        return {
          availability: "unavailable",
          currency: "ARS",
          conditions: text.slice(0, 5000),
          source_url: results.url(),
        };
      if (/precio (?:para miembros|Genius)|descuento Genius|solo para miembros/i.test(text))
        throw new Error("MEMBER_PRICE_NOT_COMPARABLE");
      // Computadora muestra «ARS» arriba; celular no: ahí vale la moneda del
      // precio del hotel en la búsqueda embebida.
      let stores = await embedded();
      let offer = searchOffer(stores, searchJob);
      // En celular la búsqueda embebida (y su precio) llega después de la tarjeta.
      for (let waited = 0; !offer?.currency && waited < 8000; waited += 500) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        stores = await embedded();
        offer = searchOffer(stores, searchJob);
      }
      if (!offer?.currency) {
        // A veces la página de celular llega sin la búsqueda embebida: una recarga.
        const again = await results.reload({ waitUntil: "domcontentloaded", timeout: 45000 });
        if (!again?.ok()) throw new Error(`BOOKING_HTTP_${again?.status() ?? 0}`);
        validateSearchContext(results.url(), searchJob);
        await results.locator('[data-testid="property-card"]').first().waitFor({ timeout: 20000 });
        stores = await embedded();
        offer = searchOffer(stores, searchJob);
      }
      const currency = await results.locator("body").innerText();
      if (!/\bARS\b/.test(currency.slice(0, 300)) && offer?.currency !== "ARS")
        throw new Error("CURRENCY_UNVERIFIED");
      // En celular la tarjeta no dice «1 noche, 2 adultos»: se confirma con la
      // búsqueda embebida (fechas, adultos, 1 habitación y este hotel).
      const stay = await card
        .locator('[data-testid="price-for-x-nights"]')
        .innerText({ timeout: 1000 })
        .catch(() => "");
      if (stay) {
        const read = parseStayText(stay);
        const nights = (Date.parse(job.check_out) - Date.parse(job.check_in)) / 86400000;
        if (
          !read ||
          read.nights !== nights ||
          // Celular dice «Precio para 3 noches:» sin adultos: los confirma la búsqueda embebida.
          (read.adults === null ? !offer : read.adults !== job.adults)
        )
          throw new Error("QUOTE_OCCUPANCY_UNVERIFIED");
      } else if (!offer) throw new Error("QUOTE_OCCUPANCY_UNVERIFIED");
      const priceElements = card.locator('[data-testid="price-and-discounted-price"]');
      await priceElements.first().waitFor({ state: "attached", timeout: 5000 });
      // Read price and taxes atomically: Booking can hydrate them after the card
      // appears. Waiting merely for an attached/visible empty tax node is insufficient.
      const deadline = Date.now() + 8000;
      let snapshot;
      let quote;
      do {
        snapshot = await card.evaluate((element) => ({
          text: element.innerText,
          prices: [...element.querySelectorAll('[data-testid="price-and-discounted-price"]')].map(
            (node) => node.innerText,
          ),
          taxes: [...element.querySelectorAll('[data-testid="taxes-and-charges"]')].map(
            (node) => node.innerText,
          ),
        }));
        try {
          quote = resolveTaxQuote(snapshot.prices, snapshot.text, snapshot.taxes);
        } catch (error) {
          // Hydration can temporarily mix the old and current prices/tax labels.
          // Retry the complete snapshot, but never accept a still ambiguous offer.
          if (Date.now() >= deadline) throw error;
          await new Promise((resolve) => setTimeout(resolve, 250));
          continue;
        }
        if (quote.total !== null || Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      } while (true);
      let { price: basePrice, total: totalPrice, description: taxes, status: taxStatus } = quote;
      const price = basePrice;
      const shown = await card
        .locator('[data-testid="recommended-units"], [data-testid="recommended-unit"]')
        .first()
        .innerText({ timeout: 1000 })
        .catch(() => "");
      // Celular: la habitación ofrecida sale de la búsqueda embebida (una sola).
      const room = shown.trim() ? shown : offer?.rooms.length === 1 ? offer.rooms[0] : "";
      if (!room.trim()) throw new Error("ROOM_DESCRIPTION_UNVERIFIED");
      if (totalPrice === null) {
        const href = await card
          .locator('[data-testid="availability-cta-btn"]')
          .getAttribute("href", { timeout: 1000 })
          .catch(() => null);
        const block = href
          ? new URL(href, results.url()).searchParams.get("matching_block_id")
          : null;
        const calculated = configuredVatQuote(stores, searchJob, basePrice, room, block);
        if (!calculated && options.onIncomplete) {
          // Public offer fields only: no cookies, page HTML or session URLs.
          const evidence = [];
          for (const raw of stores) {
            try {
              const queries = JSON.parse(raw)?.ROOT_QUERY?.searchQueries ?? {};
              for (const [key, value] of Object.entries(queries)) {
                if (!key.startsWith("search(")) continue;
                const input = JSON.parse(key.slice(7, -1)).input;
                for (const result of value?.results ?? []) {
                  if (String(result.basicPropertyData?.id) !== hotelId) continue;
                  evidence.push({
                    input: {
                      dates: input?.dates,
                      adults: input?.nbAdults,
                      rooms: input?.nbRooms,
                      children: input?.nbChildren,
                      location: input?.location,
                    },
                    rooms: result.matchingUnitConfigurations?.unitConfigurations?.map(
                      (u) => u.name,
                    ),
                    blocks: result.blocks?.map((b) => b.blockId),
                    price: result.priceDisplayInfoIrene,
                  });
                }
              }
            } catch {
              /* Diagnostics must not interrupt imports. */
            }
          }
          await options.onIncomplete({
            hotel: job.name,
            date: job.check_in,
            price: basePrice,
            room,
            block,
            evidence,
          });
        }
        if (calculated) {
          totalPrice = calculated.total;
          taxes = calculated.description;
          taxStatus = calculated.status;
        }
      }

      return {
        availability: "available",
        price,
        base_price: basePrice,
        total_price: totalPrice,
        tax_status: taxStatus,
        currency: "ARS",
        room_description: room,
        tax_description: taxes,
        conditions: snapshot.text.slice(0, 5000),
        source_url: results.url(),
      };
    }
    // Absence in results is not proof of sold-out status.
    throw new Error("TARGET_HOTEL_NOT_VERIFIED");
  } catch (error) {
    if (page && options.onFailure) await options.onFailure(page, error).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}
