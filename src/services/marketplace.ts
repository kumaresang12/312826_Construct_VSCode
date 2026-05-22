/**
 * Marketplace client for fetching agent and tool assets from the Integration Hub.
 *
 * Extracted from ExtensionsViewProvider to keep view providers focused on UI.
 *
 * @module services/marketplace
 */

import { hubFetch } from '../transport/hub-fetch';

/** Shape returned by the Hub's marketplace/assets endpoint. */
export interface MarketplaceAssets {
  agents: unknown[];
  tools: unknown[];
}

/**
 * Fetches agents and tools from the Integration Hub's marketplace endpoint.
 *
 * @param backendUrl - Base URL of the Integration Hub
 * @returns Parsed marketplace assets
 * @throws {Error} When the request fails or returns a non-OK status
 */
export async function fetchMarketplaceAssets(backendUrl: string): Promise<MarketplaceAssets> {
  const resp = await hubFetch(`${backendUrl}/marketplace/assets`);
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  return (await resp.json()) as MarketplaceAssets;
}
