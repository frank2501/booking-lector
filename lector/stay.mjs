/**
 * Estadía mínima. En temporada Booking muestra «sin lugar» al buscar 1 noche
 * aunque el hotel tenga lugar: pide 3 o 7 noches (en enero, muchos
 * alojamientos piden 3 o 7 noches). Ese «sin lugar» no es un hotel
 * lleno. Se vuelve a buscar con más noches y el precio se guarda por noche.
 */

/** Noches con las que se reintenta, en orden. */
export const RETRY_NIGHTS = [3, 7];

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Las noches que cubre una estadía: de la llegada a la última noche. */
export function stayDates(checkIn, nights) {
  return Array.from({ length: nights }, (_, i) => addDays(checkIn, i));
}

/**
 * Las filas a guardar de una lectura. Con precio y varias noches, una por cada
 * noche de la estadía (el PMS divide el total por las noches). Sin lugar, sólo
 * la de la llegada: con más noches es un «sin lugar» confirmado.
 */
export function stayRows(result, nights) {
  const dates = result.availability === "available" ? stayDates(result.check_in, nights) : [result.check_in];
  return dates.map((stay_date) => ({
    ...result,
    stay_date,
    capture_key: captureKeyFor(result.capture_key, nights, stay_date),
  }));
}

/** Clave única por noche guardada (la de 1 noche no cambia). */
export function captureKeyFor(base, nights, stayDate) {
  if (nights === 1) return base;
  // La ficha propia termina en «:room:N»: el sufijo va antes.
  const room = /(:room:[^:]+)$/.exec(base)?.[1] ?? "";
  return `${room ? base.slice(0, -room.length) : base}:n${nights}:${stayDate}${room}`;
}

/**
 * Busca con más noches mientras dé «sin lugar». `read(nights)` hace la lectura.
 * Devuelve la última lectura que se pudo hacer y con cuántas noches. Un error
 * en un reintento no pisa lo que ya se sabía.
 */
export async function readLongerStay(first, read, { canRetry = () => true, onRetry = () => {} } = {}) {
  let best = { quote: first, nights: 1 };
  if (first.availability !== "unavailable") return best;
  for (const nights of RETRY_NIGHTS) {
    if (!canRetry()) break;
    onRetry(nights);
    let quote;
    try {
      quote = await read(nights);
    } catch {
      break;
    }
    best = { quote, nights };
    if (quote.availability === "available") break;
  }
  return best;
}
