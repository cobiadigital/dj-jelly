import type { Clip, DjSet, FadeCurve } from './types';

/**
 * Where each clip sits in the set (from the overlaps) and how its volume fades (from the
 * overlaps, or the clip's own fade lengths). Overlaps are clamped so fades never cross.
 */
export interface Placed {
  clip: Clip;
  index: number;
  /** set time the clip starts */
  at: number;
  len: number;
  /** overlap with the previous clip (or fade from silence for the first) */
  fadeIn: number;
  /** overlap with the next clip (or the set's final fade) */
  fadeOut: number;
  /** length of the volume fade in, seconds from the clip's start */
  gainIn: number;
  /** length of the volume fade out, seconds before the clip's end */
  gainOut: number;
  /** alternate decks so overlapping clips sit on different lanes */
  deck: 0 | 1;
}

export function clipLength(c: Clip) {
  const end = c.end > c.start ? c.end : (c.track.duration || 240);
  return Math.max(1, end - c.start);
}

export function layout(set: Pick<DjSet, 'clips' | 'fadeOut'>): { items: Placed[]; total: number } {
  const clips = set.clips;
  const len = clips.map(clipLength);
  const fin = clips.map((c, i) => Math.max(0, Math.min(c.fadeIn, len[i], i ? len[i - 1] : Infinity)));
  // Each clip must fit its fade in and fade out.
  for (let i = 0; i < clips.length; i++) {
    const next = i + 1 < clips.length ? fin[i + 1] : 0;
    if (fin[i] + next > len[i] && i + 1 < clips.length) fin[i + 1] = Math.max(0, len[i] - fin[i]);
  }
  const items: Placed[] = [];
  let at = 0;
  for (let i = 0; i < clips.length; i++) {
    if (i) at += len[i - 1] - fin[i];
    const last = i + 1 === clips.length;
    const fadeOut = last ? Math.max(0, Math.min(set.fadeOut, len[i] - fin[i])) : fin[i + 1];
    const gainIn = Math.max(0, Math.min(len[i], i ? (clips[i].inLen ?? fin[i]) : fin[i]));
    const gainOut = Math.max(0, Math.min(len[i] - gainIn, last ? fadeOut : (clips[i].outLen ?? fadeOut)));
    items.push({ clip: clips[i], index: i, at, len: len[i], fadeIn: fin[i], fadeOut, gainIn, gainOut, deck: (i % 2) as 0 | 1 });
  }
  const last = items.at(-1);
  return { items, total: last ? last.at + last.len : 0 };
}

/** Fade-in gain for progress x (0..1). A fade-out uses shape(1 - x). */
export function shape(curve: FadeCurve, x: number) {
  x = Math.min(1, Math.max(0, x));
  return curve === 'equal' ? Math.sin((x * Math.PI) / 2) : x;
}

/** Gain of a placed clip at time u seconds into the clip. */
export function gainAt(p: Placed, u: number, nextCurve: FadeCurve = p.clip.curve) {
  let g = 1;
  if (p.gainIn > 0 && u < p.gainIn) g *= shape(p.clip.curve, u / p.gainIn);
  const outStart = p.len - p.gainOut;
  if (p.gainOut > 0 && u > outStart) g *= shape(nextCurve, 1 - (u - outStart) / p.gainOut);
  return g;
}
