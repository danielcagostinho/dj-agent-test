// Cloudflare Worker entry: wires the proxy to the edge cache and the network.
import { createProxy } from "./proxy.mjs";

const proxy = createProxy({
  fetch: (...a) => fetch(...a),
  cache: caches.default,
});

export default {
  async fetch(request, env, ctx) {
    try {
      return await proxy(request, env, ctx);
    } catch {
      return Response.json(
        {
          error: {
            status: 502,
            reason: "UPSTREAM",
            message: "the upstream service didn't answer",
          },
        },
        { status: 502 },
      );
    }
  },
};
