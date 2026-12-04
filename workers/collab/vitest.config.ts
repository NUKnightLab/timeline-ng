import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

/**
 * Tests that run inside workerd, against real Durable Objects.
 *
 * The rest of this worker's tests are pure functions and needed nothing but
 * vitest. The room is not: what it enforces, it enforces inside a socket
 * message handler on a stateful object, and no plain function can be asked
 * whether a read-only collaborator's edit was dropped.
 *
 * The bindings, migrations and vars come from wrangler.jsonc rather than
 * being restated here, so a test room is the same room `wrangler dev` runs.
 */
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
});
