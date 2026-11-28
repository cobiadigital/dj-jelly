<script lang="ts">
  import { untrack } from 'svelte';
  import { getSet, touch } from '../lib/sets.svelte';
  import { layout } from '../lib/timeline';
  import { analyses, nearestBeat, ensureAnalysis } from '../lib/analysis.svelte';
  import { transport, play, audition, stop } from '../lib/engine.svelte';
  import { precise } from '../lib/format';
  import { href } from '../lib/router.svelte';
  import type { FadeCurve } from '../lib/types';
  import Icon from '../components/Icon.svelte';
  import MixView, { type DragTarget } from '../components/MixView.svelte';

  /** Edits the transition into clip `clipId` (song B) from the clip before it (song A). */
  let { setId, clipId }: { setId: string; clipId: string } = $props();

  const set = $derived(getSet(setId));
  const index = $derived(set ? set.clips.findIndex((c) => c.id === clipId) : -1);
  const b = $derived(set?.clips[index]);
  const a = $derived(set && index > 0 ? set.clips[index - 1] : undefined);
  const items = $derived(set ? layout(set).items : []);
  const pb = $derived(items[index]);
  const pa = $derived(items[index - 1]);
  const ana = $derived(a ? analyses[a.track.key] : undefined);
  const anb = $derived(b ? analyses[b.track.key] : undefined);
  const fade = $derived(pb?.fadeIn ?? 0);
  const mixBpm = $derived(ana?.bpm ?? anb?.bpm);
  const aDur = $derived(ana?.duration || a?.track.duration || Infinity);
  const prevMix = $derived(set && index > 1 ? set.clips[index - 1] : undefined);
  const nextMix = $derived(set?.clips[index + 1]);

  $effect(() => {
    if (a) void ensureAnalysis(a.track);
    if (b) void ensureAnalysis(b.track);
  });

  // ---------- listening ----------

  const LEADS = [4, 8, 16, 32];
  let lead = $state(Number(localStorage.getItem('dj.lead')) || 8);
  let loop = $state(false);
  let mine = $state(false); // whether the current playback was started here
  const TAIL = 4;

  $effect(() => {
    try {
      localStorage.setItem('dj.lead', String(lead));
    } catch {}
  });

  function playMix() {
    if (!set || !pb) return;
    mine = true;
    play(set.id, set, Math.max(0, pb.at - lead), pb.at + fade + TAIL);
  }

  // Loop: replay with the latest edits each time a pass ends on its own.
  $effect(() => {
    const { ended, playing } = transport;
    untrack(() => {
      if (ended && mine && loop) playMix();
      else if (!playing) mine = false;
    });
  });

  /** Seconds since the mix started (negative during the lead-in), from whichever song is playing. */
  const mixTime = $derived.by(() => {
    if (!a || !b) return null;
    const va = transport.voices.find((v) => v.clipId === a.id);
    if (va) return va.time - (a.end - fade);
    const vb = transport.voices.find((v) => v.clipId === b.id);
    return vb ? vb.time - b.start : null;
  });
  const aNow = $derived(transport.voices.find((v) => v.clipId === a?.id)?.time ?? null);
  const bNow = $derived(transport.voices.find((v) => v.clipId === b?.id)?.time ?? null);

  // ---------- editing ----------

  function save() {
    if (set) touch(set);
  }

  function setAEnd(t: number) {
    if (!a) return;
    a.end = Math.max(a.start + 1, Math.min(aDur, t));
    save();
  }
  function setBStart(t: number) {
    if (!b) return;
    b.start = Math.max(0, Math.min(b.end - 1, t));
    save();
  }

  /** While song A plays: make the mix begin at what you're hearing now. */
  function startMixHere() {
    if (aNow != null) setAEnd(aNow + fade);
  }

  let orig = { aEnd: 0, bStart: 0, aOut: 0, bIn: 0 };
  function onDrag(target: DragTarget, phase: 'start' | 'move', d: number) {
    if (!a || !b || !pa || !pb) return;
    if (phase === 'start') orig = { aEnd: a.end, bStart: b.start, aOut: pa.gainOut, bIn: pb.gainIn };
    else if (target === 'a') setAEnd(orig.aEnd + d);
    else if (target === 'b') setBStart(orig.bStart + d);
    // The fade handles only change volume: the songs stay where they are.
    else if (target === 'aFade') {
      a.outLen = Math.max(0, Math.min(pa.len - pa.gainIn, orig.aOut - d));
      save();
    } else {
      b.inLen = Math.max(0, Math.min(pb.len - pb.gainOut, orig.bIn + d));
      save();
    }
  }

  /** Both fades span the whole overlap again. */
  function matchMix() {
    if (!a || !b) return;
    delete a.outLen;
    delete b.inLen;
    save();
  }

  /** While song B plays: make B start from what you're hearing now. */
  function startBHere() {
    if (bNow != null) setBStart(bNow);
  }

  function setFadeBeats(n: number) {
    if (!b || !mixBpm) return;
    b.fadeIn = (n * 60) / mixBpm;
    save();
  }

  /** Puts the start of the mix on a beat in both songs. */
  function alignBeats() {
    if (!a || !b || !ana || !anb) return;
    const tA = a.end - fade;
    let beat = nearestBeat(ana, tA);
    // Never past the end of the song: use the beat before instead.
    if (beat + fade > aDur) beat -= 60 / ana.bpm;
    setAEnd(a.end + (beat - tA));
    setBStart(nearestBeat(anb, b.start));
  }

  const curves: { value: FadeCurve; label: string }[] = [
    { value: 'equal', label: 'Smooth' },
    { value: 'linear', label: 'Linear' },
  ];
  const beatA = $derived(ana ? 60 / ana.bpm : 0);
  const beatB = $derived(anb ? 60 / anb.bpm : 0);
  const tempoDiff = $derived(ana && anb ? ((anb.bpm - ana.bpm) / ana.bpm) * 100 : null);
</script>

{#snippet nudges(fn: (d: number) => void, beat: number)}
  <div class="row wrap">
    {#if beat}<button class="chip" onclick={() => fn(-beat)}>−1 beat</button>{/if}
    <button class="chip" onclick={() => fn(-0.1)}>−0.1s</button>
    <button class="chip" onclick={() => fn(0.1)}>+0.1s</button>
    {#if beat}<button class="chip" onclick={() => fn(beat)}>+1 beat</button>{/if}
  </div>
{/snippet}

{#if !set || !a || !b || !pb || !pa}
  <main class="page"><p class="muted">This transition doesn't exist anymore. <a href={href('set', setId)}>Back to the set</a></p></main>
{:else}
  <main class="page">
    <header class="row head">
      <a class="icon-btn" href={href('set', setId)} aria-label="Back to set"><Icon name="back" /></a>
      <span class="muted grow">Transition {index} of {set.clips.length - 1}</span>
      <a class="icon-btn" class:off={!prevMix} href={prevMix ? href('set', setId, 'mix', prevMix.id) : undefined} aria-label="Previous transition"><Icon name="left" /></a>
      <a class="icon-btn" class:off={!nextMix} href={nextMix ? href('set', setId, 'mix', nextMix.id) : undefined} aria-label="Next transition"><Icon name="right" /></a>
    </header>

    <div class="songs">
      <a class="song a" href={href('set', setId, 'clip', a.id)}>
        <span class="tag">A</span>
        <span class="grow ellipsis"><b>{a.track.title}</b><br /><span class="muted">{a.track.artist}</span></span>
        {#if ana}<span class="muted tabular">{ana.bpm.toFixed(1)}</span>{/if}
      </a>
      <a class="song b" href={href('set', setId, 'clip', b.id)}>
        <span class="tag">B</span>
        <span class="grow ellipsis"><b>{b.track.title}</b><br /><span class="muted">{b.track.artist}</span></span>
        {#if anb}<span class="muted tabular">{anb.bpm.toFixed(1)}</span>{/if}
      </a>
      {#if tempoDiff != null && Math.abs(tempoDiff) >= 1}
        <p class="muted small">B is {Math.abs(tempoDiff).toFixed(1)}% {tempoDiff > 0 ? 'faster' : 'slower'}, so beats drift apart during a long mix.</p>
      {/if}
    </div>

    <MixView a={ana} b={anb} aEnd={a.end} bStart={b.start} {fade} aOut={pa.gainOut} bIn={pb.gainIn} curveIn={b.curve} curveOut={b.curve} playhead={mixTime} {lead} height={250} ondrag={onDrag} />
    <p class="muted hint">Drag either song sideways to line up the beat ticks. Purple handles shape the volume only: A's (top) sets where A starts fading out, B's (bottom) where B reaches full volume. Edits are heard on the next play.</p>

    <section class="card listen">
      <div class="row wrap">
        {#if transport.playing && mine}
          <button class="btn primary" onclick={stop}><Icon name="stop" />Stop</button>
        {:else}
          <button class="btn primary" onclick={playMix}><Icon name="play" />Play transition</button>
        {/if}
        <button class="chip" class:on={loop} onclick={() => (loop = !loop)}>Loop</button>
      </div>
      <div class="row wrap">
        <span class="muted small">Lead-in from A</span>
        {#each LEADS as s (s)}
          <button class="chip" class:on={lead === s} onclick={() => (lead = s)}>{s}s</button>
        {/each}
      </div>
    </section>

    <section class="card">
      <div class="row"><span class="tag">A</span><b class="grow">End of {a.track.title}</b><span class="tabular">{precise(a.end)}</span></div>
      {@render nudges((d) => setAEnd(a.end + d), beatA)}
      <div class="row wrap">
        <button class="chip" class:on={aNow != null} onclick={startMixHere} disabled={aNow == null}>Start mix here</button>
        <button class="chip" onclick={() => audition(a, Math.max(a.start, a.end - fade - lead), a.end)}><Icon name="play" size={16} />Hear A's ending</button>
      </div>
      <p class="muted small">"Start mix here" works while A is playing: the mix will begin at the spot you hear.</p>
    </section>

    <section class="card">
      <div class="row"><span class="tag b">B</span><b class="grow">Start of {b.track.title}</b><span class="tabular">{precise(b.start)}</span></div>
      {@render nudges((d) => setBStart(b.start + d), beatB)}
      <div class="row wrap">
        <button class="chip" class:on={bNow != null} onclick={startBHere} disabled={bNow == null}>Start B here</button>
        <button class="chip" onclick={() => setBStart(0)}>From the top</button>
        <button class="chip" onclick={() => audition(b, b.start, Math.min(b.end, b.start + fade + lead))}><Icon name="play" size={16} />Hear B's intro</button>
      </div>
      <p class="muted small">"Start B here" works while B is playing: B will start from the spot you hear.</p>
    </section>

    <section class="card">
      <div class="row"><b class="grow">Mix</b><span class="tabular">{fade.toFixed(1)}s{mixBpm ? ` · ${Math.round((fade * mixBpm) / 60)} beats` : ''}</span></div>
      {#if fade + 0.05 < b.fadeIn}<p class="muted small">Limited by the length of one of the clips.</p>{/if}
      <input type="range" min="0" max="64" step="0.1" bind:value={b.fadeIn} oninput={save} aria-label="Mix length in seconds" />
      {#if mixBpm}
        <div class="row wrap">
          {#each [0, 4, 8, 16, 32, 64] as n (n)}
            <button class="chip" onclick={() => setFadeBeats(n)}>{n ? `${n} beats` : 'Cut'}</button>
          {/each}
        </div>
      {/if}
      <div class="row wrap fades">
        <span class="muted small tabular">A fades out over {pa.gainOut.toFixed(1)}s · B fades in over {pb.gainIn.toFixed(1)}s</span>
        {#if a.outLen != null || b.inLen != null}<button class="chip" onclick={matchMix}>Match mix</button>{/if}
      </div>
      <div class="row wrap curve">
        <span class="muted small">Curve</span>
        {#each curves as c (c.value)}
          <button class="chip" class:on={b.curve === c.value} onclick={() => ((b.curve = c.value), save())}>{c.label}</button>
        {/each}
        <span class="grow"></span>
        <button class="chip" onclick={alignBeats} disabled={!ana || !anb}>Align beats</button>
      </div>
    </section>
  </main>
{/if}

<style>
  .head {
    margin: 0 -8px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .off {
    opacity: 0.3;
    pointer-events: none;
  }
  .wrap {
    flex-wrap: wrap;
  }
  .songs {
    display: grid;
    gap: 6px;
    margin: 8px 0 12px;
  }
  .song {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 44px;
  }
  .tag {
    display: inline-grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 6px;
    font-weight: 700;
    font-size: 0.85rem;
    background: #4fc3f7;
    color: #001c27;
    flex: none;
  }
  .song.b .tag,
  .tag.b {
    background: #ce93d8;
    color: #1d0b22;
  }
  .small {
    font-size: 0.8rem;
  }
  .hint {
    font-size: 0.8rem;
    margin: 6px 0 12px;
  }
  section {
    display: grid;
    gap: 10px;
    margin-bottom: 12px;
  }
  .listen .chip {
    min-height: 36px;
  }
  p {
    margin: 0;
  }
  .curve {
    align-items: center;
  }
</style>
