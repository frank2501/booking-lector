import {
  blocksRemainingDates,
  stopsSourceRequests,
  readWithRetry,
  importWithRetry,
} from "./failures.mjs";
import { runQueue } from "./queue.mjs";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { fetchSelectedHotels, resolveBookingHotel, importQuotes } from "./targets.mjs";
import { readPublicBooking } from "./read.mjs";
import { scheduledJobs } from "./schedule.mjs";
import { addDays, readLongerStay, stayRows } from "./stay.mjs";
// Repo público: el registro muestra sólo totales y códigos de error. Nunca
// hoteles, precios ni ids del PMS (no hay forma de activarlo).
const verbose = false;
const hotels = await fetchSelectedHotels();
const shard = Number(process.env.BOOKING_SHARD ?? 0);
const shardCount = Number(process.env.BOOKING_SHARD_COUNT ?? 3);
const sample = process.env.BOOKING_SAMPLE === "true";
const pending = scheduledJobs(
  sample ? hotels.map((hotel) => ({ ...hotel, readings: [] })) : hotels,
  { shard, shards: shardCount },
);
const sampled = new Set();
const jobs =
  process.env.BOOKING_SAMPLE === "true"
    ? pending.filter((job) => {
        const key = `${job.hotel.property_id}:${job.hotel.id}`;
        if (sampled.has(key)) return false;
        sampled.add(key);
        return true;
      })
    : pending;
const start = Date.now();
// Con reintentos por restricciones un lote tarda más: hasta 28 min (el job corta a 35).
const budget = 28 * 60_000;
const browser = await chromium.launch({ headless: true });
const identities = new Map();
const failures = new Map();
const outcomes = [];
const diagnosed = new Set();
let imported = 0;
// Reintentos con más noches (estadía mínima): con tope, para no gastar minutos.
const maxRetries = Number(process.env.BOOKING_MAX_RETRIES ?? 600);
let retries = 0;
// Noches ya guardadas por una lectura de varias noches: no se vuelven a buscar.
const covered = new Set();
let incompleteRun = false;
let sourceStopped = false;
function sanitizedUrl(raw) {
  const u = new URL(raw);
  for (const k of [...u.searchParams.keys()])
    if (
      ![
        "checkin",
        "checkout",
        "group_adults",
        "group_children",
        "no_rooms",
        "dest_id",
        "dest_type",
      ].includes(k)
    )
      u.searchParams.delete(k);
  return u.toString();
}
try {
  await runQueue(
    jobs,
    async (job) => {
      const selected = job.hotel;
      const key = `${selected.property_id}:${selected.id}`;
      if ((failures.get(key) ?? 0) >= 2) return;
      if (covered.has(`${key}|${job.check_in}`)) {
        outcomes.push({ hotel: selected.name, date: job.check_in, status: "covered" });
        return;
      }
      const retryOptions = {
        canRetry: () => retries < maxRetries && !sourceStopped && Date.now() - start < budget,
        onRetry: () => retries++,
      };
      const adults = selected.adults;
      let result;
      try {
        if (!identities.has(key))
          identities.set(
            key,
            resolveBookingHotel(browser, selected, { ...job, adults }).catch((error) => {
              identities.delete(key);
              throw error;
            }),
          );
        const hotel = await identities.get(key);
        const captureKey = `github:${process.env.GITHUB_RUN_ID ?? start}:${process.env.GITHUB_RUN_ATTEMPT ?? 1}:${job.check_in}:${key}`;
        // El propio se lee igual que cada competidor: el primer precio del
        // buscador de Booking (su habitación más barata), como celular.
        const readStay = (check_in, check_out) =>
          readWithRetry(() =>
          readPublicBooking(
            browser,
            {
              ...hotel,
              check_in,
              check_out,
              adults,
            },
            {
              onIncomplete: async (evidence) => {
                if (!verbose || diagnosed.has(key)) return;
                diagnosed.add(key);
                console.log(JSON.stringify({ diagnostic: "incomplete_offer", ...evidence }));
              },
            },
          ),
          );
        const longer = await readLongerStay(
          await readStay(job.check_in, job.check_out),
          job.check_in,
          (check_in, n) => readStay(check_in, addDays(check_in, n)),
          { ...retryOptions, today: addDays(job.check_in, -(job.offset ?? 0)) },
        );
        const quote = longer.quote;
        const nights = longer.nights;
        result = {
          hotel: selected.name,
          hotel_id: selected.id,
          property_id: selected.property_id,
          own: selected.own,
          adults,
          capture_key: captureKey,
          status: "verified",
          // La estadía que se leyó (puede llegar antes, si no se podía llegar ese día).
          check_in: longer.checkIn,
          check_out: addDays(longer.checkIn, nights),
          nights,
          availability: quote.availability,
          price: quote.price,
          total_price: quote.total_price,
          tax_status: quote.tax_status ?? "not_disclosed",
          currency: quote.currency,
          room: quote.room_description,
          taxes: quote.tax_description,
          source_url: sanitizedUrl(quote.source_url),
        };
        // Guardar cada lectura inmediatamente: un fallo posterior no pierde el lote.
        const rows = stayRows(result, nights, job.check_in);
        if (quote.availability === "available")
          for (const row of rows) covered.add(`${key}|${row.stay_date}`);
        const saved = await importWithRetry(() => importQuotes(rows));
        imported += saved;
        failures.delete(key);
      } catch (e) {
        if (stopsSourceRequests(e instanceof Error ? e.message : String(e))) sourceStopped = true;
        if (blocksRemainingDates(e instanceof Error ? e.message : String(e)))
          failures.set(key, (failures.get(key) ?? 0) + 1);
        result = {
          hotel: selected.name,
          date: job.check_in,
          status: "failed",
          error: e instanceof Error ? e.message : String(e),
        };
      }
      outcomes.push(result);
      if (verbose) console.log(JSON.stringify(result));
      await new Promise((resolve) => setTimeout(resolve, 2000));
    },
    { concurrency: 1, canStart: () => !sourceStopped && Date.now() - start < budget },
  );
} finally {
  await browser.close();
  const directory = process.env.BOOKING_PILOT_DIAGNOSTICS_DIR ?? "/tmp/booking-evidence";
  await mkdir(directory, { recursive: true });
  if (verbose) await writeFile(join(directory, "outcomes.json"), JSON.stringify(outcomes, null, 2));
  const summary = {
    shard,
    shardCount,
    sourceStopped,
    sample: process.env.BOOKING_SAMPLE === "true",
    scheduled: jobs.length,
    attempted: outcomes.length,
    unattempted: jobs.length - outcomes.length,
    imported,
    retries,
    covered: outcomes.filter((q) => q.status === "covered").length,
    failed: outcomes.filter((q) => q.status === "failed").length,
    // Sólo el código (p. ej. PRICE_AMBIGUOUS): nunca el texto, que puede traer URLs o datos.
    errors: outcomes
      .filter((q) => q.status === "failed")
      .reduce((count, q) => {
        const code = /^[A-Z][A-Z0-9_]{2,60}\b/.exec(String(q.error))?.[0] ?? "OTHER";
        count[code] = (count[code] ?? 0) + 1;
        return count;
      }, {}),
    incomplete: outcomes.filter(
      (q) => q.status === "verified" && q.availability === "available" && q.total_price == null,
    ).length,
  };
  incompleteRun = summary.unattempted > 0 || summary.failed > 0 || summary.incomplete > 0;
  await writeFile(
    join(directory, "summary.json"),
    JSON.stringify({ ...summary, complete: !incompleteRun }, null, 2),
  );
  console.log(JSON.stringify(summary));
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(
      process.env.GITHUB_STEP_SUMMARY,
      `## ${summary.sample ? "Muestra de diagnóstico" : "Cobertura Booking"}, lote ${shard + 1}/${shardCount}\n\n${JSON.stringify(summary)}\n\nHorizonte: hoy a +60 días. Consultas de una noche, para los adultos configurados; si Booking pide estadía mínima, se reintenta con 3 y 7 noches y se guarda el precio por noche. Los datos incompletos no generan sugerencias. Corre todas las mañanas y relee todas las noches; lo pendiente se retoma al día siguiente.\n`,
    );
}
// A green run means all scheduled dates were verified, not merely one import.
if (incompleteRun || (outcomes.length && !imported)) process.exitCode = 1;
