import { createServer } from "node:http";

const port = parseInt(process.argv[2] || "9200");

createServer((req, res) => {
  console.log(`[mock:${port}] ${req.method} ${req.url}`);

  // Log headers to verify x402 headers are stripped
  console.log(`[mock:${port}] Headers:`, JSON.stringify(req.headers, null, 2));

  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({
    source: `mock-backend:${port}`,
    method: req.method,
    path: req.url,
    timestamp: new Date().toISOString(),
    data: port === 9200
      ? { results: [{ title: "Web3 result", score: 0.95 }] }
      : { response: "Agent completed task successfully" },
  }));
}).listen(port, () => {
  console.log(`Mock backend listening on http://localhost:${port}`);
});
