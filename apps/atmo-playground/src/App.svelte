<script lang="ts">
  import { SlidePlayer } from '@knight-lab/timeline-ng';
  import '@knight-lab/timeline-ng/styles.css';
  import { validateTimeline } from '@knight-lab/timeline-ng-core';
  import type { TLTimeline } from '@knight-lab/timeline-ng-core';
  import { describeRepo, listAll, resolveIdentity, sourceLink } from './atproto.ts';
  import { ADAPTERS } from './adapters/index.ts';
  import type { Adapter, Candidate, SourceContext } from './types.ts';

  /* Known-good starting points found while scoping this page. */
  const EXAMPLES = [
    { label: 'A Sifa profile (positions as spans)', value: 'did:plc:45uheisi25szrjvjurfpritx' },
    { label: 'Conference events (AtmosphereConf)', value: 'did:plc:3xewinw4wtimo2lqfy5fm5sw' },
  ];

  interface Section {
    adapter: Adapter;
    candidates: Candidate[];
  }

  let input = $state('');
  let status = $state<'idle' | 'loading' | 'done' | 'error'>('idle');
  let message = $state('');
  let source = $state<SourceContext | null>(null);
  let sections = $state<Section[]>([]);
  let unmatched = $state<string[]>([]);
  let checked = $state<Record<string, boolean>>({});
  let title = $state('');
  let copied = $state(false);

  async function load(value = input) {
    input = value;
    status = 'loading';
    message = '';
    sections = [];
    checked = {};
    try {
      const ctx = await resolveIdentity(value);
      source = ctx;
      const have = new Set(await describeRepo(ctx));
      const found: Section[] = [];
      for (const adapter of ADAPTERS) {
        const cols = adapter.collections.filter(c => have.has(c));
        if (!cols.length) continue;
        const records = (await Promise.all(cols.map(c => listAll(ctx, c)))).flat();
        const candidates = adapter.toCandidates(records, ctx);
        if (candidates.length) found.push({ adapter, candidates });
      }
      sections = found;
      for (const s of found) for (const c of s.candidates) checked[c.id] = true;
      title = `${ctx.handle ?? ctx.did} on the atmosphere`;
      unmatched = [...have].filter(c => !ADAPTERS.some(a => a.collections.includes(c)) && !c.startsWith('app.bsky.'));
      status = 'done';
      if (!found.length) message = 'This repo has no records the available adapters can turn into slides.';
    } catch (e) {
      status = 'error';
      message = e instanceof Error ? e.message : String(e);
    }
  }

  const selected = $derived(
    sections
      .flatMap(s => s.candidates)
      .filter(c => checked[c.id])
      .sort((a, b) => a.sortMs - b.sortMs),
  );

  const timeline = $derived<TLTimeline>({
    title: { text: { headline: title || 'Untitled timeline' } },
    events: selected.map(c => c.event),
  });

  const json = $derived(JSON.stringify(timeline, null, 2));
  const validation = $derived(validateTimeline(timeline));

  function setAll(section: Section, on: boolean) {
    for (const c of section.candidates) checked[c.id] = on;
  }

  function dateLabel(c: Candidate): string {
    const d = c.event.start_date!;
    const parts = [d.year, d.month && String(d.month).padStart(2, '0'), d.day && String(d.day).padStart(2, '0')];
    return parts.filter(Boolean).join('-');
  }

  /* Only label rows by group where a section mixes several (Sifa: Work + Education). */
  function multiGroup(section: Section): boolean {
    return new Set(section.candidates.map(c => c.event.group)).size > 1;
  }

  function plain(html: string | undefined): string {
    return (html ?? '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }

  function download() {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(source?.handle ?? 'timeline').replace(/[^a-z0-9.-]/gi, '-')}.timeline.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copy() {
    await navigator.clipboard.writeText(json);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

<main>
  <header>
    <h1>Atmosphere playground</h1>
    <p>
      Build the shell of a timeline from public records in anyone's AT Protocol repo. Download the JSON and
      import it into the authoring tool. Nothing here signs in or writes anywhere.
    </p>
  </header>

  <form onsubmit={e => { e.preventDefault(); void load(); }}>
    <label for="who">Handle or DID</label>
    <div class="row">
      <input id="who" bind:value={input} placeholder="alice.bsky.social or did:plc:…" autocomplete="off" spellcheck="false" />
      <button type="submit" disabled={status === 'loading'}>{status === 'loading' ? 'Loading…' : 'Load'}</button>
    </div>
    <p class="examples">
      Try:
      {#each EXAMPLES as ex}
        <button type="button" class="link" onclick={() => load(ex.value)}>{ex.label}</button>
      {/each}
    </p>
  </form>

  {#if message}
    <p class="message" class:error={status === 'error'} role={status === 'error' ? 'alert' : 'status'}>{message}</p>
  {/if}

  {#if status === 'done' && sections.length}
    <section>
      <h2>Records</h2>
      <label for="title">Title slide</label>
      <input id="title" bind:value={title} />

      {#each sections as section}
        <fieldset>
          <legend>{section.adapter.label} ({section.candidates.length})</legend>
          <p class="bulk">
            <button type="button" class="link" onclick={() => setAll(section, true)}>All</button> ·
            <button type="button" class="link" onclick={() => setAll(section, false)}>None</button>
          </p>
          <ul>
            {#each section.candidates as c (c.id)}
              <li>
                <label>
                  <input type="checkbox" bind:checked={checked[c.id]} />
                  <span class="date">{dateLabel(c)}{c.event.end_date ? ' →' : ''}</span>
                  <span>{plain(c.event.text?.headline)}</span>
                  {#if multiGroup(section) && c.event.group}<span class="tag">{c.event.group}</span>{/if}
                </label>
                <a class="src" href={sourceLink(c.id)} target="_blank" rel="noreferrer" aria-label="View source record for {plain(c.event.text?.headline)}">record</a>
              </li>
            {/each}
          </ul>
        </fieldset>
      {/each}

      {#if unmatched.length}
        <details>
          <summary>{unmatched.length} other collections in this repo have no adapter yet</summary>
          <p class="collections">{unmatched.join(', ')}</p>
        </details>
      {/if}
    </section>

    <section>
      <h2>Output <span class="count">{selected.length} slides</span></h2>
      {#if !validation.valid}
        <ul class="invalid">
          {#each validation.errors as err}<li>{err.path}: {err.message}</li>{/each}
        </ul>
      {/if}
      <div class="row">
        <button type="button" onclick={download} disabled={!selected.length}>Download JSON</button>
        <button type="button" onclick={copy} disabled={!selected.length}>{copied ? 'Copied' : 'Copy JSON'}</button>
      </div>

      <ol class="steps">
        <li>Download the JSON (or copy it).</li>
        <li>In the authoring tool, choose <strong>Make a timeline → From file</strong> and pick the JSON file.</li>
        <li>Polish it there: fix dates and wording, add or remove slides, add alt text. Imported images are loaded from the source repo's PDS, so re-upload any you want to keep.</li>
      </ol>

      {#if selected.length}
        <div class="preview">
          {#key json}
            <SlidePlayer {timeline} language="en" theme="auto" />
          {/key}
        </div>
      {/if}
    </section>
  {/if}
</main>

<style>
  :global(body) { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: #1c1c1c; background: #fafafa; }
  main { max-width: 56rem; margin: 0 auto; padding: 2rem 1rem 4rem; }
  h1 { margin: 0 0 0.25rem; }
  h2 { margin: 2rem 0 0.5rem; }
  header p { margin: 0 0 1.5rem; color: #555; }
  label { display: block; font-weight: 600; margin: 0.75rem 0 0.25rem; }
  input:not([type='checkbox']) { flex: 1; width: 100%; box-sizing: border-box; padding: 0.5rem 0.6rem; font: inherit; border: 1px solid #999; border-radius: 4px; }
  button { font: inherit; padding: 0.5rem 1rem; border: 1px solid #1c1c1c; background: #1c1c1c; color: #fff; border-radius: 4px; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  button.link { padding: 0; border: 0; background: none; color: #0b57d0; text-decoration: underline; }
  .row { display: flex; gap: 0.5rem; }
  .examples { margin: 0.5rem 0 0; font-size: 0.9rem; color: #555; }
  .examples .link { margin-left: 0.75rem; }
  .message { padding: 0.6rem 0.8rem; background: #eef; border-radius: 4px; }
  .message.error { background: #fee; color: #900; }
  fieldset { margin: 1rem 0; border: 1px solid #ccc; border-radius: 4px; padding: 0.5rem 1rem 1rem; }
  legend { font-weight: 600; padding: 0 0.4rem; }
  fieldset ul { list-style: none; margin: 0; padding: 0; max-height: 22rem; overflow: auto; }
  fieldset li { display: flex; align-items: baseline; gap: 0.6rem; }
  fieldset li label { flex: 1; display: flex; gap: 0.6rem; align-items: baseline; font-weight: 400; margin: 0.15rem 0; }
  .tag { font-size: 0.75rem; padding: 0 0.4rem; border: 1px solid #bbb; border-radius: 3px; color: #555; }
  .src { font-size: 0.8rem; color: #0b57d0; }
  .date { font-variant-numeric: tabular-nums; color: #555; min-width: 7rem; }
  .bulk { margin: 0 0 0.5rem; font-size: 0.9rem; }
  .count { font-size: 0.9rem; font-weight: 400; color: #555; }
  .steps { margin: 0.75rem 0 0; padding-left: 1.25rem; font-size: 0.9rem; color: #555; }
  .invalid { color: #900; }
  .collections { font-size: 0.85rem; color: #555; word-break: break-word; }
  .preview { margin-top: 1rem; height: 36rem; border: 1px solid #ccc; border-radius: 4px; overflow: hidden; position: relative; }
</style>
