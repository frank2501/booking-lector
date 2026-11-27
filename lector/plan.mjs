import { appendFile } from "node:fs/promises";
import { fetchSelectedHotels } from "./targets.mjs";
import { pendingShardCount, scheduledJobs } from "./schedule.mjs";

// Cheap preflight: do not install Chromium when every quote is current.
const hotels = await fetchSelectedHotels();
const shardCount = process.env.BOOKING_SAMPLE === "true" ? 1 : pendingShardCount(hotels);
const shards =
  process.env.BOOKING_SAMPLE === "true" && hotels.length
    ? [0]
    : Array.from({ length: shardCount }, (_, shard) => shard).filter(
        (shard) => scheduledJobs(hotels, { shard, shards: shardCount }).length > 0,
      );
if (process.env.GITHUB_OUTPUT)
  await appendFile(
    process.env.GITHUB_OUTPUT,
    `shard_count=${shardCount}\nshards=${JSON.stringify(shards)}\nhas_work=${shards.length > 0}\n`,
  );
console.log(JSON.stringify({ hotels: hotels.length, shardCount, shards }));
