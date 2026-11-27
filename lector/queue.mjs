/** Cola acotada: al vencer el presupuesto termina las lecturas abiertas y guarda sus resultados. */
export async function runQueue(jobs, run, { concurrency = 2, canStart = () => true } = {}) {
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length && canStart()) {
      const job = jobs[cursor++];
      await run(job);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
}
