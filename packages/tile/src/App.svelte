<script lang="ts">
  import { onMount } from 'svelte';
  import { SlidePlayer } from '@knight-lab/timeline-ng';
  import '@knight-lab/timeline-ng/styles.css';
  import type { TLTimeline } from '@knight-lab/timeline-ng-core';

  /*
   * A tile cannot reach the network, so the timeline is not loaded from a
   * `src` the way the embed does it: build-tile.mjs writes it next to this
   * page as /data.json, and a tile may fetch its own files.
   *
   * No autofocus: a tile is rendered inside someone else's post or chat, and
   * focus belongs to the host until the visitor interacts with the tile.
   */
  let timeline = $state<TLTimeline | null>(null);
  let failed = $state(false);

  onMount(() => {
    fetch('/data.json')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((t: TLTimeline) => {
        timeline = t;
        document.title = t.title?.text?.headline?.replace(/<[^>]*>/g, '') || document.title;
      })
      .catch(() => { failed = true; });
  });

  const settings = $derived({
    language: 'en',
    theme: 'auto' as const,
    reverseOrder: false,
    ...(timeline?.settings ?? {}),
  });
</script>

{#if timeline}
  <SlidePlayer
    {timeline}
    initialIndex={settings.initialIndex ?? 0}
    language={settings.language}
    theme={settings.theme}
    highContrast={settings.highContrast}
    fontPairing={settings.fontPairing}
    reverseOrder={settings.reverseOrder}
  />
{:else if failed}
  <p style="font-family: system-ui, sans-serif; padding: 1rem">Could not load this timeline.</p>
{/if}
