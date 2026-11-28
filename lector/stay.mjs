/**
 * Restricciones de Booking. En temporada Booking muestra «sin lugar» al buscar
 * 1 noche aunque el hotel tenga lugar:
 *   - estadía mínima: pide 3, 7 o más noches (en enero, casi todos);
 *   - no admite llegada ese día (por ejemplo, no se entra los sábados): ninguna
 *     estadía que EMPIECE ese día aparece, del largo que sea.
 * Ese «sin lugar» no es un hotel lleno. Se vuelve a buscar con más noches y,
 * si sigue igual, con una estadía que llega antes y pasa por esa noche. El
 * precio se guarda por noche (el PMS divide el total por las noches).
 */

/** Noches con las que se reintenta desde la misma fecha, en orden. */
export const RETRY_NIGHTS = [3, 7, 14];
/** Estadía que llega antes (días antes, noches) para cuando no se puede llegar ese día. */
export const EARLIER_ARRIVAL = { daysBefore: 1, nights: 7 };
/** Lo más largo que se busca (y que acepta el PMS). */
export const MAX_NIGHTS = 14;

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Las noches que cubre una estadía: de la llegada a la última noche. */
export function stayDates(checkIn, nights) {
  return Array.from({ length: nights }, (_, i) => addDays(checkIn, i));
}

/**
 * Las filas a guardar de una lectura. Con precio y varias noches, una por cada
 * noche de la estadía desde `from` (no se guardan noches anteriores a la que se
 * buscaba). Sin lugar, sólo la noche buscada: con más noches es un «sin lugar»
 * confirmado.
 */
export function stayRows(result, nights, from = result.check_in) {
  const dates =
    result.availability === "available"
      ? stayDates(result.check_in, nights).filter((d) => d >= from)
      : [from];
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
 * Busca con más noches mientras dé «sin lugar» y, al final, con una llegada
 * anterior. `read(checkIn, nights)` hace la lectura. Devuelve la última lectura
 * que se pudo hacer, con su llegada y sus noches. Un error en un reintento no
 * pisa lo que ya se sabía. `today` evita buscar llegadas en el pasado.
 */
export async function readLongerStay(
  first,
  checkIn,
  read,
  { canRetry = () => true, onRetry = () => {}, today = checkIn } = {},
) {
  let best = { quote: first, nights: 1, checkIn };
  if (first.availability !== "unavailable") return best;
  const tries = RETRY_NIGHTS.map((nights) => ({ checkIn, nights }));
  const earlier = addDays(checkIn, -EARLIER_ARRIVAL.daysBefore);
  if (earlier >= today) tries.push({ checkIn: earlier, nights: EARLIER_ARRIVAL.nights });
  for (const attempt of tries) {
    if (!canRetry()) break;
    onRetry(attempt.nights);
    let quote;
    try {
      quote = await read(attempt.checkIn, attempt.nights);
    } catch {
      break;
    }
    // Una llegada anterior sin lugar no confirma nada de esta noche.
    if (quote.availability !== "available" && attempt.checkIn !== checkIn) break;
    best = { quote, ...attempt };
    if (quote.availability === "available") break;
  }
  return best;
}
