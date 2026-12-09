/**
 * Types for the `cloudflare:test` module the workers vitest plugin provides.
 *
 * `Cloudflare.Env` is declared here by hand rather than generated with
 * `wrangler types`, which now emits the whole runtime type surface and wants
 * `@cloudflare/workers-types` removed in exchange. That migration is worth
 * doing on its own terms, not as a side effect of adding a test harness, so
 * this names the bindings the tests reach for, and nothing else.
 *
 * The vars are here because a test that asserts the DID document matches the
 * environment has to read the environment to do it — asserting against a
 * literal would pass in every environment, including the one publishing the
 * wrong identity, which is the failure those tests exist for.
 */
/// <reference types="@cloudflare/vitest-plugin/types" />

declare namespace Cloudflare {
  interface Env {
    DRAFT: DurableObjectNamespace;
    SERVICE_DID: string;
    SERVICE_LXM: string;
    ALLOWED_ORIGINS: string;
    /** Simulated by the plugin from wrangler.jsonc; the unshare tests read it
        directly to prove the bucket is empty afterwards. */
    MEDIA: R2Bucket;
  }
}
