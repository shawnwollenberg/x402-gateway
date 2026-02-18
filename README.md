# x402 Payment Gateway

A pay-per-request API gateway using [x402](https://github.com/coinbase/x402) and USDC on Base. Built with Hono + TypeScript.

The gateway sits in front of multiple backend services and enforces payment before proxying requests. Each route is independently configurable with its own price and backend target.

```
Client → Gateway (port 4020) → Backend A (search)
                               → Backend B (agent)
                               → Backend C (...)
```

## How it works

1. Client sends a request to the gateway
2. Gateway returns **HTTP 402** with a `payment-required` header containing payment instructions (price, network, recipient)
3. Client signs a USDC payment on Base and retries with a `payment-signature` header
4. Gateway verifies the payment via the facilitator, proxies the request to the configured backend, and settles the payment on-chain
5. Client receives the backend response

## Setup

```sh
npm install
cp .env.example .env
```

Edit `.env` with your configuration:

```env
PAY_TO_ADDRESS=0xYourBaseWalletAddress
NETWORK=eip155:84532
FACILITATOR_URL=https://x402.org/facilitator
SEARCH_BACKEND_URL=http://localhost:9200
AGENT_BACKEND_URL=http://localhost:8080
PORT=4020
```

| Variable | Description |
|---|---|
| `PAY_TO_ADDRESS` | Your wallet address that receives USDC payments |
| `NETWORK` | Blockchain network in CAIP-2 format. `eip155:84532` = Base Sepolia (testnet), `eip155:8453` = Base (mainnet) |
| `FACILITATOR_URL` | Service that verifies and settles payments. `https://x402.org/facilitator` for testnet, `https://api.cdp.coinbase.com/platform/v2/x402` for mainnet (requires CDP API key) |

## Run

```sh
npx tsx src/index.ts
```

## Test

Health check (no payment required):

```sh
curl http://localhost:4020/health
# {"status":"ok"}
```

Unpaid request (returns 402 with payment instructions):

```sh
curl -i http://localhost:4020/api/v1/search
# HTTP/1.1 402 Payment Required
# payment-required: <base64-encoded payment instructions>
```

Paid request (requires an x402-compatible client with a funded Base Sepolia wallet):

```sh
npm install @x402/fetch @x402/evm viem
```

```js
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";

const account = privateKeyToAccount("0xYOUR_PRIVATE_KEY");
const client = new x402Client();
registerExactEvmScheme(client, { signer: account });

const fetchWithPayment = wrapFetchWithPayment(fetch, client);
const res = await fetchWithPayment("http://localhost:4020/api/v1/search");
console.log(await res.json());
```

The client wallet needs Base Sepolia USDC (from [Circle faucet](https://faucet.circle.com/) or [Coinbase faucet](https://portal.cdp.coinbase.com/products/faucet)) and a one-time ERC-20 approval of USDC to the Permit2 contract (`0x000000000022D473030F116dDEE9F6B43aC78BA3`).

## Adding routes

Edit `src/gateway-config.ts` to add or modify routes:

```typescript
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
  // Add more routes here
];
```

Each route specifies:

- **`pattern`** — HTTP method + path. Supports exact match (`GET /api/v1/search`) and wildcards (`* /api/v1/data/*`)
- **`backend`** — Base URL of the backend service to proxy to
- **`price`** — USDC price per request (e.g. `"$0.001"`)
- **`description`** — Shown to clients in the 402 payment requirements

## Project structure

```
src/
  index.ts          — Hono app, payment middleware, proxy handler
  gateway-config.ts — Route definitions (pattern → backend + price)
```
