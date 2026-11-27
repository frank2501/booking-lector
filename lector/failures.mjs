// A date-specific quote problem must not cancel the other 60 nights.
const DATE_ERRORS = new Set([
  "PRICE_AMBIGUOUS",
  "PRICE_UNREADABLE",
  "PRICE_INVALID",
  "TAX_TOTAL_UNVERIFIED",
  "QUOTE_OCCUPANCY_UNVERIFIED",
  "ROOM_DESCRIPTION_UNVERIFIED",
  "MEMBER_PRICE_NOT_COMPARABLE",
  "TARGET_HOTEL_NOT_VERIFIED",
]);
export function blocksRemainingDates(message) {
  return !DATE_ERRORS.has(message);
}

// Respect source throttling across all hotels, not only the current destination.
export function stopsSourceRequests(message) {
  return /^BOOKING_HTTP_(429|403)$/.test(message);
}

/** One delayed retry for transient server failures or an unrendered result list. */
export async function readWithRetry(
  read,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  try {
    return await read();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const transient =
      /^BOOKING_HTTP_50[234]$/.test(message) ||
      (message.includes("Timeout") && message.includes('data-testid="property-card"'));
    if (!transient || /chal_t=/.test(message)) throw error;
    await wait(15000);
    return read();
  }
}

/** Reuse the same capture key: the PMS import is idempotent. */
export async function importWithRetry(
  save,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await save();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempt >= 2 || !/^PMS_IMPORT_HTTP_50[234]$/.test(message)) throw error;
      await wait(5000 * (attempt + 1));
    }
  }
}
