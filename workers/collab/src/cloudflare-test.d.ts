/**
 * Types for the `cloudflare:test` module the workers vitest plugin provides.
 *
 * `Cloudflare.Env` is declared here by hand rather than generated with
 * `wrangler types`, which now emits the whole runtime type surface and wants
 * `@cloudflare/workers-types` removed in exchange. That migration is worth
 * doing on its own terms, not as a side effect of adding a test harness, so
 * this names the one binding the tests reach for.
 */
/// <reference types="@cloudflare/vitest-plugin/types" />

declare namespace Cloudflare {
  interface Env {
    DRAFT: DurableObjectNamespace;
  }
}
