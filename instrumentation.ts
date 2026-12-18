/**
 * Runs once when a Next.js server instance starts. Validating the
 * environment here makes a misconfigured deployment fail at boot with a
 * clear list of missing or invalid variables, instead of on first use.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { getServerEnv } = await import("@/server/env");
    getServerEnv();
  }
}
