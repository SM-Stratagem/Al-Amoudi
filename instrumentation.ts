/** Starts the background jobs once per server process. See server/jobs.ts. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.PF_JOBS === "off") return;
  const { getCtx } = await import("./server/ctx.ts");
  const { startJobs } = await import("./server/jobs.ts");
  startJobs(await getCtx());
}
