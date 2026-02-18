import type { Network } from "@x402/core/types";
import type { RoutesConfig } from "@x402/core/server";

type PriceFn = (method: string, path: string) => string | Promise<string>;

interface GatewayRoute {
  /** x402 route key, e.g. "GET /api/v1/search" or "POST /api/v1/agent" */
  pattern: string;
  /** Backend base URL to proxy to */
  backend: string;
  /** Fixed price string ("$0.001") or dynamic function */
  price: string | PriceFn;
  /** Human-readable description for the 402 response */
  description: string;
}

export const gatewayRoutes: GatewayRoute[] = [
  {
    pattern: "GET /api/v1/search",
    backend: process.env.SEARCH_BACKEND_URL ?? "http://localhost:9200",
    price: "$0.001",
    description: "Search indexed web3 data",
  },
  {
    pattern: "POST /api/v1/agent",
    backend: process.env.AGENT_BACKEND_URL ?? "http://localhost:8080",
    price: "$0.01",
    description: "Agent query",
  },
];

/**
 * Build x402 RoutesConfig from gateway routes.
 * Strips backend info and produces the payment config the middleware expects.
 */
export function buildX402Routes(payTo: string, network: Network): RoutesConfig {
  const routes: RoutesConfig = {};

  for (const route of gatewayRoutes) {
    routes[route.pattern] = {
      accepts: {
        scheme: "exact",
        price: typeof route.price === "function" ? "$0.001" : route.price,
        network,
        payTo,
      },
      description: route.description,
      mimeType: "application/json",
    };
  }

  return routes;
}

/**
 * Resolve the backend URL for a given request method + path.
 * Returns undefined if no route matches.
 */
export function resolveBackend(
  method: string,
  path: string,
): string | undefined {
  for (const route of gatewayRoutes) {
    const [routeMethod, routePath] = route.pattern.split(" ", 2);

    // Check method match (* matches all)
    if (routeMethod !== "*" && routeMethod !== method.toUpperCase()) {
      continue;
    }

    // Exact path match
    if (routePath === path) {
      return route.backend;
    }

    // Wildcard path match: "POST /api/v1/agent/*" matches "/api/v1/agent/foo/bar"
    if (routePath.endsWith("/*")) {
      const prefix = routePath.slice(0, -2);
      if (path === prefix || path.startsWith(prefix + "/")) {
        return route.backend;
      }
    }
  }

  return undefined;
}
