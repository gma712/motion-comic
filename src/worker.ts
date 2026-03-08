import { processNextQueuedJob } from "./worker-core";

const intervalMs = Number(process.env.WORKER_INTERVAL_MS ?? 3000);

async function tick(): Promise<void> {
  try {
    const processedJobId = await processNextQueuedJob();
    if (processedJobId) {
      // eslint-disable-next-line no-console
      console.log(`[worker] processed job ${processedJobId}`);
    }
  } catch (error) {
    // eslint-disable-next-line no-console
    console.error("[worker] unexpected error", error);
  }
}

// eslint-disable-next-line no-console
console.log(`[worker] started (interval=${intervalMs}ms)`);
void tick();
setInterval(() => {
  void tick();
}, intervalMs);
