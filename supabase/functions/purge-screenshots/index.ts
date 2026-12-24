// The purge-screenshots edge function's entry point (CAL-177 Contract Block
// 2). All behaviour is in handler.ts, tested there; this only wires the
// runtime in.

import { handlePurgeScreenshots } from "./handler.ts";

const env = (name: string) => Deno.env.get(name);

Deno.serve((req) =>
  handlePurgeScreenshots(req, { fetch, env, log: console.error })
);
