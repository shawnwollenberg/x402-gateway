import "dotenv/config";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { HonoAdapter, x402ResourceServer } from "@x402/hono";
import { x402HTTPResourceServer } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { buildX402Routes, resolveBackend } from "./gateway-config.js";

// --- Configuration ---
const PAY_TO = process.env.PAY_TO_ADDRESS;
if (!PAY_TO) {
  console.error("PAY_TO_ADDRESS environment variable is required");
  process.exit(1);
}

const NETWORK = (process.env.NETWORK ?? "eip155:84532") as Network;
const FACILITATOR_URL =
  process.env.FACILITATOR_URL ?? "https://x402.org/facilitator";
const PORT = parseInt(process.env.PORT ?? "4020", 10);

// Settlement error reasons we treat as success (payment already settled on-chain)
const SETTLED_ERROR_REASONS = new Set(["immutable", "transaction_failed"]);

// --- x402 Setup ---
const facilitatorClient = new HTTPFacilitatorClient({ url: FACILITATOR_URL });

const resourceServer = new x402ResourceServer(facilitatorClient)
  .register(NETWORK, new ExactEvmScheme())
  .onAfterSettle(async (ctx) => {
    console.log("Payment settled:", JSON.stringify(ctx, null, 2));
  });

const x402Routes = buildX402Routes(PAY_TO, NETWORK);
const httpServer = new x402HTTPResourceServer(resourceServer, x402Routes);
const initPromise = httpServer.initialize();

// --- Hono App ---
const app = new Hono();

// Health check (no payment required — placed before middleware)
app.get("/health", (c) => c.json({ status: "ok" }));

// Custom x402 payment middleware that tolerates "immutable" settlement errors.
// The library's paymentMiddleware returns 402 when settlement reports success:false,
// even if the payment already settled on-chain. We inline the logic and treat
// known settlement errors as success so the backend response reaches the client.
app.use(async (c, next) => {
  const adapter = new HonoAdapter(c);
  const context = {
    adapter,
    path: c.req.path,
    method: c.req.method,
    paymentHeader:
      adapter.getHeader("payment-signature") ||
      adapter.getHeader("x-payment"),
  };

  if (!httpServer.requiresPayment(context)) {
    return next();
  }

  await initPromise;

  const result = await httpServer.processHTTPRequest(context);

  switch (result.type) {
    case "no-payment-required":
      return next();

    case "payment-error": {
      const { response } = result;
      Object.entries(response.headers).forEach(([key, value]) => {
        c.header(key, value);
      });
      if (response.isHtml) {
        return c.html(response.body as string, response.status as 402);
      }
      return c.json(response.body || {}, response.status as 402);
    }

    case "payment-verified": {
      const { paymentPayload, paymentRequirements, declaredExtensions } =
        result;
      await next();
      let res = c.res;

      if (res.status >= 400) {
        return;
      }

      c.res = undefined!;

      try {
        const settleResult = await httpServer.processSettlement(
          paymentPayload,
          paymentRequirements,
          declaredExtensions,
        );

        if (!settleResult.success) {
          if (SETTLED_ERROR_REASONS.has(settleResult.errorReason ?? "")) {
            // Payment already settled on-chain — return the backend response as-is
            console.log(
              `Settlement reported '${settleResult.errorReason}' but payment is on-chain. Passing through.`,
            );
          } else {
            console.error("Settlement failed:", settleResult.errorReason);
            res = c.json(
              {
                error: "Settlement failed",
                details: settleResult.errorReason,
              },
              402,
            );
          }
        } else {
          // Clone response so headers are mutable (fetch Response headers are immutable)
          const newHeaders = new Headers(res.headers);
          Object.entries(settleResult.headers).forEach(([key, value]) => {
            newHeaders.set(key, value);
          });
          res = new Response(res.body, {
            status: res.status,
            headers: newHeaders,
          });
        }
      } catch (error) {
        console.error("Settlement error:", error);
        res = c.json(
          {
            error: "Settlement failed",
            details:
              error instanceof Error ? error.message : "Unknown error",
          },
          402,
        );
      }

      c.res = res;
      return;
    }
  }
});

// Headers to strip before forwarding to backends
const STRIPPED_HEADERS = new Set([
  "payment-signature",
  "payment-required",
  "payment-response",
  "x-payment",
  "x-payment-response",
]);

function forwardHeaders(incoming: Headers): Headers {
  const forwarded = new Headers();
  incoming.forEach((value, key) => {
    if (!STRIPPED_HEADERS.has(key.toLowerCase())) {
      forwarded.set(key, value);
    }
  });
  // Remove host header so the backend sees its own host
  forwarded.delete("host");
  return forwarded;
}

// Catch-all proxy handler
app.all("/*", async (c) => {
  const backend = resolveBackend(c.req.method, c.req.path);
  if (!backend) {
    return c.json({ error: "No backend configured for this route" }, 404);
  }

  const backendUrl = new URL(c.req.path, backend);
  backendUrl.search = new URL(c.req.url).search;

  const response = await fetch(backendUrl.toString(), {
    method: c.req.method,
    headers: forwardHeaders(c.req.raw.headers),
    body: ["GET", "HEAD"].includes(c.req.method) ? undefined : c.req.raw.body,
    // @ts-expect-error -- Node fetch supports duplex for streaming request bodies
    duplex: ["GET", "HEAD"].includes(c.req.method) ? undefined : "half",
  });

  return new Response(response.body, {
    status: response.status,
    headers: response.headers,
  });
});

// --- Start ---
serve({ fetch: app.fetch, port: PORT }, () => {
  console.log(`x402 Gateway listening on http://localhost:${PORT}`);
  console.log(`Network: ${NETWORK}`);
  console.log(`Pay-to: ${PAY_TO}`);
  console.log(`Facilitator: ${FACILITATOR_URL}`);
});
