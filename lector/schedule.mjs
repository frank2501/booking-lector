/** Size date shards for at most 40 queries when the hotel count allows it.
 * Keep the count fixed for a workflow: refreshed quotes must not move pending dates.
 * With more than 40 hotels, one date per shard is the smallest date partition.
 */
export function bookingShardCount(hotelCount, horizon = 60) {
  if (!Number.isInteger(hotelCount) || hotelCount < 0) throw new Error("INVALID_HOTEL_COUNT");
  if (!Number.isInteger(horizon) || horizon < 0) throw new Error("INVALID_HORIZON");
  const datesPerShard = Math.max(1, Math.floor(40 / Math.max(1, hotelCount)));
  return Math.ceil((horizon + 1) / datesPerShard);
}

/** Lecturas por lote: entran holgadas en los 14 minutos de cada lote. */
export const JOBS_PER_SHARD = 36;
/** Cantidad de lotes según las lecturas pendientes de hoy (cada lote paga ~1 min
 * de preparación en GitHub): pocos lotes los días tranquilos. */
export function pendingShardCount(hotels, { now = new Date(), horizon = 60 } = {}) {
  const pending = scheduledJobs(hotels, { now, shard: 0, shards: 1, horizon }).length;
  return Math.min(horizon + 1, Math.max(1, Math.ceil(pending / JOBS_PER_SHARD)));
}

/** Cada cuántos días se relee una noche: las próximas 2 semanas cambian más.
 * Con 12 hoteles y 60 días son ~170 lecturas por día, ~1.550 minutos por mes
 * (dentro de los 2.000 gratis de GitHub Actions). Ninguna noche pasa más de 5
 * días sin leer; el PMS da por buena una lectura de Booking por 7 días. */
export function refreshEveryDays(offset) {
  return offset <= 14 ? 3 : 6;
}

const dayNumber = (isoDate) => Math.round(Date.parse(isoDate + "T12:00:00Z") / 86400000);

/** Cada fecha es una consulta de una noche; nunca se reparte un total mensual. */
export function scheduledJobs(
  hotels,
  { now = new Date(), shard = 0, shards = 3, horizon = 60 } = {},
) {
  if (!Number.isInteger(shards) || shards < 1) throw new Error("INVALID_SHARD_COUNT");
  if (!Number.isInteger(shard) || shard < 0 || shard >= shards) throw new Error("INVALID_SHARD");
  const jobs = [];
  for (let offset = shard; offset <= horizon; offset += shards) {
    for (const hotel of [...hotels].sort((a, b) => Number(b.own) - Number(a.own))) {
      const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: hotel.timezone ?? "America/Argentina/Buenos_Aires",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(now);
      const arrival = new Date(today + "T12:00:00Z");
      arrival.setUTCDate(arrival.getUTCDate() + offset);
      const check_in = arrival.toISOString().slice(0, 10);
      arrival.setUTCDate(arrival.getUTCDate() + 1);
      const check_out = arrival.toISOString().slice(0, 10);
      const previous = hotel.readings?.find((q) => q.date === check_in);
      // Una lectura completa se renueva según la cercanía de la noche. Las noches
      // se reparten entre los días por su fecha, así no se juntan todas el mismo
      // día. Una incompleta se reintenta (con 2 h de espera).
      const age = previous ? now.getTime() - Date.parse(previous.at) : Infinity;
      const capturedDay =
        previous && Number.isFinite(age)
          ? new Intl.DateTimeFormat("en-CA", {
              timeZone: hotel.timezone ?? "America/Argentina/Buenos_Aires",
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(new Date(previous.at))
          : null;
      if (age >= 0 && capturedDay) {
        const every = refreshEveryDays(offset);
        const daysSince = dayNumber(today) - dayNumber(capturedDay);
        const turn = (((dayNumber(today) - dayNumber(check_in)) % every) + every) % every === 0;
        if (previous.complete && daysSince < every && !(turn && daysSince >= 1)) continue;
        if (!previous.complete && daysSince === 0 && age < 2 * 3600000) continue;
      }
      jobs.push({
        hotel,
        check_in,
        check_out,
        offset,
        previousAt: previous?.at ?? null,
        previousComplete: previous?.complete ?? false,
      });
    }
  }
  // Primero fechas sin consultar; después lecturas antiguas. Dentro de cada
  // fecha, el propio hotel antes de sus competidores. Sin repetir fallos en bucle.
  return jobs.sort(
    (a, b) =>
      Number(!!a.previousAt) - Number(!!b.previousAt) ||
      Number(a.previousComplete) - Number(b.previousComplete) ||
      (Date.parse(a.previousAt ?? "") || 0) - (Date.parse(b.previousAt ?? "") || 0) ||
      a.check_in.localeCompare(b.check_in) ||
      Number(b.hotel.own) - Number(a.hotel.own),
  );
}
