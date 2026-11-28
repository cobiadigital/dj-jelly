<script lang="ts" module>
  export type DragTarget = 'a' | 'b' | 'aFade' | 'bFade';
</script>

<script lang="ts">
  import { prep, peaks, beats } from '../lib/draw';
  import { shape } from '../lib/timeline';
  import type { Analysis, FadeCurve } from '../lib/types';

  /**
   * One transition: the outgoing song (A) on top, the incoming one (B) below, lined up in
   * set time so their beat ticks can be matched by eye.
   *  - drag a lane sideways: change which part of that song plays during the mix
   *  - drag A's handle (grip on the top strip): where A starts fading out
   *  - drag B's handle (grip on the bottom strip): where B reaches full volume
   *    The handles only shape the volume; they never move the songs.
   *  - zoom with the buttons; when zoomed, drag the top strip to scroll
   * Positions are measured from the end of the overlap (A's out point).
   */
  let {
    a,
    b,
    aEnd,
    bStart,
    fade,
    aOut,
    bIn,
    curveIn,
    curveOut,
    playhead = null,
    lead = 0,
    height = 176,
    ondrag,
  }: {
    a?: Analysis;
    b?: Analysis;
    /** outgoing clip's out point */
    aEnd: number;
    /** incoming clip's in point */
    bStart: number;
    /** overlap: B starts this long before A ends */
    fade: number;
    /** length of A's fade out (ends at A's out point) */
    aOut: number;
    /** length of B's fade in (starts at B's in point) */
    bIn: number;
    curveIn: FadeCurve;
    curveOut: FadeCurve;
    /** seconds since the mix started, if playing */
    playhead?: number | null;
    /** seconds of song A to show before the mix starts */
    lead?: number;
    height?: number;
    /**
     * Lanes: delta is how far the song's material should move in time (content follows the finger).
     * Fade handles: delta is how far the handle moved, in seconds (right is positive).
     * Nothing snaps.
     */
    ondrag: (target: DragTarget, phase: 'start' | 'move', deltaSec: number) => void;
  } = $props();

  const RULER = 22;
  const FOOT = 22;
  const ZOOMS = [1, 2, 4, 8];
  let canvas: HTMLCanvasElement;
  let w = $state(0);
  let zoom = $state(1);
  /** centre of the view when zoomed, in seconds from the end of the fade */
  let center = $state<number | null>(null);
  /** view held still while a fade handle is dragged, so the handle follows the finger */
  let frozen = $state<[number, number] | null>(null);

  const pad = $derived(Math.max(4, fade * 0.35));
  const full = $derived<[number, number]>([-fade - Math.max(pad, lead + 0.5), pad]);
  const view = $derived.by<[number, number]>(() => {
    if (frozen) return frozen;
    if (zoom === 1) return full;
    const span = (full[1] - full[0]) / zoom;
    const c = Math.max(full[0] + span / 2, Math.min(full[1] - span / 2, center ?? -fade));
    return [c - span / 2, c + span / 2];
  });
  const ex = (e: number) => ((e - view[0]) / (view[1] - view[0])) * w;
  const secPerPx = $derived(w ? (view[1] - view[0]) / w : 0);

  function setZoom(z: number) {
    if (z === zoom) return;
    if (zoom === 1 || center == null) center = -fade; // first zoom: centre on where B comes in
    else center = (view[0] + view[1]) / 2;
    zoom = z;
  }

  $effect(() => {
    if (!w || !canvas) return;
    const H = height;
    const g = prep(canvas, w, H);
    const top = RULER;
    const lane = (H - top - FOOT) / 2;
    const [e0, e1] = view;
    g.fillStyle = '#1a2027';
    g.fillRect(0, 0, w, H);
    // Ruler / scroll strip.
    g.fillStyle = '#232b34';
    g.fillRect(0, 0, w, top);
    g.fillRect(0, H - FOOT, w, FOOT);
    g.fillStyle = '#9aa4ae';
    g.font = '10px system-ui';
    const step = niceStep((e1 - e0) / 6);
    for (let s = Math.ceil((e0 + fade) / step) * step; s - fade <= e1; s += step) {
      const x = ex(s - fade);
      g.fillRect(Math.round(x), top - 5, 1, 5);
      g.fillText(`${s > 0 ? '+' : ''}${+s.toFixed(2)}s`, x + 3, 13);
    }
    // Mix region.
    const xs = ex(-fade);
    const xe = ex(0);
    g.fillStyle = 'rgb(170 92 195 / 0.14)';
    g.fillRect(xs, top, xe - xs, H - top - FOOT);
    // Song time at e (seconds from the end of the fade): A = aEnd + e, B = bStart + fade + e.
    const bOff = bStart + fade;
    if (a) {
      peaks(g, a, aEnd + e0, aEnd + e1, 0, w, top + 10, lane - 14, (t) => (t <= aEnd ? '#4fc3f7' : '#2f3a44'));
      beats(g, a, aEnd + e0, aEnd + e1, 0, w, top + 2, lane - 4);
    }
    if (b) {
      peaks(g, b, bOff + e0, bOff + e1, 0, w, top + lane + 4, lane - 14, (t) => (t >= bStart ? '#ce93d8' : '#2f3a44'));
      beats(g, b, bOff + e0, bOff + e1, 0, w, top + lane + 2, lane - 4);
    }
    g.fillStyle = '#333d48';
    g.fillRect(0, top + lane - 0.5, w, 1);
    // Volume: A fades out over aOut before its end, B fades in over bIn from its start.
    const env = (y0: number, gain: (e: number) => number) => {
      g.strokeStyle = 'rgb(255 255 255 / 0.6)';
      g.lineWidth = 2;
      g.beginPath();
      const y = (v: number) => y0 + lane - 4 - v * (lane - 10);
      for (let x = 0; x <= w; x += 2) {
        const v = y(gain(e0 + (x / w) * (e1 - e0)));
        if (x) g.lineTo(x, v);
        else g.moveTo(x, v);
      }
      g.stroke();
    };
    env(top, (e) => (e >= 0 ? 0 : aOut > 0 && e > -aOut ? shape(curveOut, -e / aOut) : 1));
    env(top + lane, (e) => (e < -fade ? 0 : bIn > 0 && e < -fade + bIn ? shape(curveIn, (e + fade) / bIn) : 1));
    g.fillStyle = '#9aa4ae';
    g.font = '11px system-ui';
    g.fillText('A', 6, top + 13);
    g.fillText('B', 6, top + lane + 14);
    // Handles: A's in its lane with a grip on the top strip, B's in its lane with a grip on the bottom strip.
    const xa = ex(-aOut);
    const xb = ex(-fade + bIn);
    const handle = (x: number, y0: number, y1: number, gy: number) => {
      g.fillStyle = '#aa5cc3';
      g.fillRect(Math.round(x) - 1, y0, 3, y1 - y0);
      g.beginPath();
      g.roundRect(x - 11, gy + 1, 22, RULER - 2, 5);
      g.fill();
      g.fillStyle = '#f3e5f5';
      for (const d of [-4, 0, 4]) g.fillRect(Math.round(x + d), gy + 6, 1, RULER - 12);
    };
    handle(xa, top, top + lane, 0);
    handle(xb, top + lane, H - FOOT, H - FOOT);
    if (playhead != null) {
      const x = ex(playhead - fade);
      if (x >= 0 && x <= w) {
        g.fillStyle = '#ef5350';
        g.fillRect(Math.round(x) - 1, 0, 2, H);
      }
    }
  });

  function niceStep(s: number) {
    for (const n of [0.25, 0.5, 1, 2, 5, 10, 15, 30]) if (n >= s) return n;
    return 60;
  }

  let mode: DragTarget | 'pan' | null = null;
  let downX = 0;
  let downCenter = 0;

  function grab(target: DragTarget) {
    mode = target;
    ondrag(target, 'start', 0);
  }

  function down(e: PointerEvent) {
    const x = e.offsetX;
    const y = e.offsetY;
    downX = x;
    const inA = y < RULER + (height - RULER - FOOT) / 2;
    const handleX = inA ? ex(-aOut) : ex(-fade + bIn);
    if (Math.abs(x - handleX) < 22) {
      frozen = [...view];
      canvas.setPointerCapture(e.pointerId);
      grab(inA ? 'aFade' : 'bFade');
      return;
    }
    if (y < RULER) {
      if (zoom === 1) return;
      mode = 'pan';
      downCenter = (view[0] + view[1]) / 2;
    } else if (y > height - FOOT) return;
    else grab(inA ? 'a' : 'b');
    canvas.setPointerCapture(e.pointerId);
  }

  function move(e: PointerEvent) {
    if (!mode) return;
    const sec = (e.offsetX - downX) * secPerPx;
    if (mode === 'pan') center = downCenter - sec;
    else if (mode === 'aFade' || mode === 'bFade') ondrag(mode, 'move', sec);
    else ondrag(mode, 'move', -sec);
  }

  function up() {
    mode = null;
    frozen = null;
  }
</script>

<div class="mixview" bind:clientWidth={w}>
  <canvas bind:this={canvas} style="height: {height}px" onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up}></canvas>
</div>
<div class="row zoom">
  <span class="muted small">Zoom</span>
  {#each ZOOMS as z (z)}
    <button class="chip" class:on={zoom === z} onclick={() => setZoom(z)}>{z === 1 ? 'Fit' : `×${z}`}</button>
  {/each}
  {#if zoom > 1}<span class="muted small">Drag the top strip to scroll</span>{/if}
</div>

<style>
  .mixview {
    border-radius: var(--radius);
    overflow: hidden;
  }
  canvas {
    display: block;
    width: 100%;
    touch-action: pan-y;
  }
  .zoom {
    flex-wrap: wrap;
    margin-top: 8px;
  }
  .small {
    font-size: 0.8rem;
  }
</style>
