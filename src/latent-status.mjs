// Card A5: is the latent runtime the ledger would use answering? The MCP adapter lists
// the latent tools only when it is, and asks through GET /api/latent/status, because
// LATENT_URL is read here, in the ledger, not in the MCP process.

/** The runtime's answer to GET /latent/mappers, which needs no model loaded. */
export async function latentStatus({ latentUrl, fetchImpl = fetch, timeoutMs = 1000 } = {}) {
  try {
    const response = await fetchImpl(`${latentUrl}/latent/mappers`, {
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
    await response.body?.cancel().catch(() => {});
    return { runtime: response.ok ? 'running' : 'stopped' };
  } catch {
    return { runtime: 'stopped' };
  }
}
