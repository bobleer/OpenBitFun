// Smooth, CJK-aware streaming text pacer and Markdown-safe reveal boundary
// finder for live AI replies.
//
// Design goals:
// 1. Visual-unit pacing: CJK ideographs and full-width characters carry ~1.75x
//    visual density compared to Latin characters, while whitespace and raw
//    Markdown syntax delimiters weigh less. Pacing by visual units yields a
//    uniform, delicate stream across English, Chinese, mixed code, and lists.
// 2. Continuous velocity across brief SSE gaps: instead of hard-resetting
//    velocity to 0 whenever the reveal cursor catches up to the network buffer
//    for one frame, velocity decays exponentially over idle time and preserves
//    fractional carry across short inter-packet gaps — eliminating the
//    "stop → slow → surge → clump" oscillation.
// 3. Critically-damped backlog tracking: ramps up gently when fast models build
//    a backlog and drains smoothly over a ~260ms horizon, clamping frame dt so
//    a single busy frame never dumps a giant clump.
// 4. Markdown-stability lookahead: avoids stopping mid-grapheme, mid-block
//    prefix (`\n#`, `\n1.`, `\n- `, `\n> `, `\n```lang`), mid-delimiter (`**`,
//    `__`, `~~`), or mid-URL inside `[label](https://...)` so inline layout and
//    heading heights never flicker frame-by-frame.

interface GraphemeSegment {
  index: number;
  segment: string;
}

interface GraphemeSegmenter {
  segment(text: string): Iterable<GraphemeSegment>;
}

type GraphemeSegmenterCtor = new (
  locale?: string | string[],
  options?: { granularity: "grapheme" },
) => GraphemeSegmenter;

let cachedSegmenter: GraphemeSegmenter | null | undefined;

function getGraphemeSegmenter(): GraphemeSegmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter;
  try {
    const Ctor = (Intl as typeof Intl & { Segmenter?: GraphemeSegmenterCtor }).Segmenter;
    cachedSegmenter = Ctor ? new Ctor(undefined, { granularity: "grapheme" }) : null;
  } catch {
    cachedSegmenter = null;
  }
  return cachedSegmenter;
}

/**
 * Approximate visual width of a single UTF-16 code unit in "Latin-char units".
 * CJK / full-width glyphs occupy ~1.75x visual width and semantic density;
 * whitespace and Markdown delimiter punctuation cost less so formatting tokens
 * do not stall visible character flow.
 */
export function visualUnitsOfCodeUnit(code: number): number {
  // Whitespace and common Markdown syntax punctuation.
  if (
    code === 0x20 ||
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0d ||
    code === 0x2a /* * */ ||
    code === 0x5f /* _ */ ||
    code === 0x60 /* ` */ ||
    code === 0x7e /* ~ */
  ) {
    return 0.5;
  }
  // CJK Unified Ideographs, punctuation, Hiragana/Katakana, Hangul, Fullwidth,
  // and leading UTF-16 surrogates (emoji / astral planes).
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xffef) ||
    (code >= 0xd800 && code <= 0xdbff)
  ) {
    return 1.75;
  }
  // Trailing surrogate contributes 0 so a surrogate pair totals 1.75 units.
  if (code >= 0xdc00 && code <= 0xdfff) {
    return 0;
  }
  return 1.0;
}

/** Computes total visual units of `text.slice(from, to)`. */
export function measureVisualUnits(text: string, from = 0, to = text.length): number {
  const start = Math.max(0, from);
  const end = Math.min(text.length, to);
  let total = 0;
  for (let i = start; i < end; i += 1) {
    total += visualUnitsOfCodeUnit(text.charCodeAt(i));
  }
  return total;
}

/**
 * Snaps `requestedEnd` forward to a complete grapheme cluster boundary using
 * `Intl.Segmenter` when available, with an O(1) surrogate/ZWJ/combining fallback.
 */
export function snapGraphemeEnd(target: string, requestedEnd: number, knownBoundary: number): number {
  const len = target.length;
  if (requestedEnd >= len) return len;
  const segmenter = getGraphemeSegmenter();
  if (segmenter) {
    const windowEnd = Math.min(len, requestedEnd + 32);
    const slice = target.slice(knownBoundary, windowEnd);
    const localTarget = requestedEnd - knownBoundary;
    for (const part of segmenter.segment(slice)) {
      const partEnd = part.index + part.segment.length;
      if (partEnd >= localTarget) {
        return Math.min(len, knownBoundary + partEnd);
      }
    }
    return Math.min(len, windowEnd);
  }

  let end = requestedEnd;
  const prev = target.charCodeAt(end - 1);
  if (prev >= 0xd800 && prev <= 0xdbff && end < len) {
    end += 1;
  }
  while (end < len) {
    const next = target.charCodeAt(end);
    if (next === 0x200d) {
      end += 1;
      if (end < len) {
        const joined = target.charCodeAt(end);
        end += joined >= 0xd800 && joined <= 0xdbff && end + 1 < len ? 2 : 1;
      }
      continue;
    }
    if ((next >= 0xfe00 && next <= 0xfe0f) || (next >= 0x0300 && next <= 0x036f)) {
      end += 1;
      continue;
    }
    break;
  }
  return Math.min(len, end);
}

/** Maximum time (ms) a reveal boundary may hold back an incomplete syntax prefix waiting for the next SSE packet. */
const SYNTAX_HOLD_MAX_MS = 140;
/** Maximum time (ms) an incomplete Markdown link URL `](...` may hold before revealing. */
const LINK_HOLD_MAX_MS = 220;
/** Maximum lookahead chars to close a buffered Markdown link atomically. */
const LINK_SNAP_LOOKAHEAD = 200;
/** Maximum lookahead chars to reveal a short inline code span cleanly when landing on its opening backtick. */
const INLINE_CODE_SNAP_LOOKAHEAD = 28;

/**
 * Checks if `target.slice(lineStart, end)` is an incomplete Markdown block
 * opening prefix (such as `#`, `## `, `- `, `1.`, `> `, `---`, ```` ``` ````)
 * with no visible content character after it yet.
 */
function isIncompleteBlockPrefix(linePrefix: string): boolean {
  if (!linePrefix) return false;
  // Leading indentation up to 3 spaces followed by a block marker with no content yet.
  return /^ {0,3}(?:#{1,6} ?|[-*+] ?|\d{1,3}\. ?|> ?|-{1,3}|`{1,3}[^\n`]{0,24})$/.test(linePrefix);
}

/**
 * Finds the end of a block prefix at `lineStart` plus its first visible content
 * character, or `-1` if `target` has not received a visible character on that line yet.
 */
function completeBlockPrefixEnd(target: string, lineStart: number): number {
  const len = target.length;
  let pos = lineStart;
  while (pos < len && target.charCodeAt(pos) === 0x20 && pos - lineStart < 3) pos += 1;
  if (pos >= len) return -1;
  const ch = target.charCodeAt(pos);

  // Heading: `#`..`######` + space + first char
  if (ch === 35 /* # */) {
    let hashes = 0;
    while (pos < len && target.charCodeAt(pos) === 35 && hashes < 6) {
      pos += 1;
      hashes += 1;
    }
    if (pos < len && target.charCodeAt(pos) === 0x20) {
      pos += 1;
      if (pos < len && target.charCodeAt(pos) !== 0x0a) {
        return snapGraphemeEnd(target, pos + 1, lineStart);
      }
    }
    return -1;
  }

  // Fenced code opener: ```` ```lang\n ````
  if (ch === 96 /* ` */) {
    let ticks = 0;
    while (pos < len && target.charCodeAt(pos) === 96) {
      pos += 1;
      ticks += 1;
    }
    if (ticks >= 3) {
      const nl = target.indexOf("\n", pos);
      if (nl !== -1 && nl - pos <= 28) return nl + 1;
    }
    return -1;
  }

  // Blockquote: `> ` + first char
  if (ch === 62 /* > */) {
    pos += 1;
    if (pos < len && target.charCodeAt(pos) === 0x20) pos += 1;
    if (pos < len && target.charCodeAt(pos) !== 0x0a) {
      return snapGraphemeEnd(target, pos + 1, lineStart);
    }
    return -1;
  }

  // Unordered list or thematic break: `- `, `* `, `+ `, `---\n`
  if (ch === 45 /* - */ || ch === 42 /* * */ || ch === 43 /* + */) {
    if (ch === 45 && target.startsWith("---", pos)) {
      const nl = target.indexOf("\n", pos + 3);
      return nl !== -1 && nl - pos <= 6 ? nl + 1 : -1;
    }
    pos += 1;
    if (pos < len && target.charCodeAt(pos) === 0x20) {
      pos += 1;
      if (pos < len && target.charCodeAt(pos) !== 0x0a) {
        return snapGraphemeEnd(target, pos + 1, lineStart);
      }
    }
    return -1;
  }

  // Ordered list: `1. ` + first char
  if (ch >= 48 && ch <= 57) {
    let digits = 0;
    while (pos < len && target.charCodeAt(pos) >= 48 && target.charCodeAt(pos) <= 57 && digits < 4) {
      pos += 1;
      digits += 1;
    }
    if (pos < len && target.charCodeAt(pos) === 46 /* . */) {
      pos += 1;
      if (pos < len && target.charCodeAt(pos) === 0x20) {
        pos += 1;
        if (pos < len && target.charCodeAt(pos) !== 0x0a) {
          return snapGraphemeEnd(target, pos + 1, lineStart);
        }
      }
    }
    return -1;
  }

  return -1;
}

/**
 * Checks whether `end` lands inside an unclosed Markdown link destination
 * `](url...` on the current line. Returns `{ holdAt, snapTo }` when detected.
 */
function inspectLinkUrlBoundary(
  target: string,
  knownBoundary: number,
  end: number,
): { holdAt: number; snapTo: number } | null {
  const lineStart = target.lastIndexOf("\n", end - 1) + 1;
  const searchFrom = Math.max(lineStart, end - LINK_SNAP_LOOKAHEAD);
  const openUrl = target.lastIndexOf("](", end - 1);
  if (openUrl < searchFrom) return null;
  // Make sure the link wasn't already closed before `end`.
  const closedBefore = target.indexOf(")", openUrl + 2);
  if (closedBefore !== -1 && closedBefore < end) return null;
  // Look ahead for the closing `)` on the same line within lookahead budget.
  const limit = Math.min(target.length, openUrl + LINK_SNAP_LOOKAHEAD);
  const nl = target.indexOf("\n", openUrl + 2);
  const bound = nl !== -1 ? Math.min(limit, nl) : limit;
  const closePos = target.indexOf(")", openUrl + 2);
  if (closePos !== -1 && closePos < bound) {
    return { holdAt: Math.max(knownBoundary, openUrl), snapTo: closePos + 1 };
  }
  // Link destination hasn't finished arriving from the network yet.
  // Hold at `openUrl` (if we haven't already revealed past it) so the raw URL
  // does not flash and wrap across lines before collapsing into a link.
  if (openUrl >= knownBoundary) {
    return { holdAt: openUrl, snapTo: -1 };
  }
  return null;
}

export interface SafeRevealResult {
  /** UTF-16 index to reveal up to (`=== knownBoundary` means hold briefly for syntax stability). */
  end: number;
  /** True when the pacer intentionally paused for an incomplete syntax marker. */
  heldForSyntax: boolean;
}

/**
 * Computes a Markdown- and grapheme-safe reveal offset from `knownBoundary`
 * targeting `requestedEnd`.
 */
export function findSafeRevealEnd(
  target: string,
  requestedEnd: number,
  knownBoundary: number,
  syntaxHoldElapsedMs: number,
  finishing: boolean,
): SafeRevealResult {
  const len = target.length;
  if (knownBoundary >= len) return { end: len, heldForSyntax: false };
  const clamped = Math.max(knownBoundary + 1, Math.min(len, Math.floor(requestedEnd)));
  let end = snapGraphemeEnd(target, clamped, knownBoundary);

  // 1. Protect block-opening syntax at the start of a line (`\n## `, `\n1. `, `\n> `, `\n```lang\n`).
  const lineStart = target.lastIndexOf("\n", end - 1) + 1;
  if (lineStart >= knownBoundary) {
    const linePrefix = target.slice(lineStart, end);
    if (isIncompleteBlockPrefix(linePrefix)) {
      const completed = completeBlockPrefixEnd(target, lineStart);
      if (completed !== -1) {
        end = Math.max(end, completed);
      } else if (!finishing && syntaxHoldElapsedMs < SYNTAX_HOLD_MAX_MS && lineStart >= knownBoundary) {
        // Hold right before the incomplete marker (keeping any text before the newline revealed).
        const holdEnd = lineStart > knownBoundary ? lineStart - 1 : knownBoundary;
        if (holdEnd > knownBoundary) {
          return { end: holdEnd, heldForSyntax: false };
        }
        return { end: knownBoundary, heldForSyntax: true };
      }
    }
  }

  // 2. Protect Markdown link destinations `[label](url)` from exposing raw URLs mid-stream.
  const linkCheck = inspectLinkUrlBoundary(target, knownBoundary, end);
  if (linkCheck) {
    if (linkCheck.snapTo !== -1) {
      end = linkCheck.snapTo;
    } else if (!finishing && syntaxHoldElapsedMs < LINK_HOLD_MAX_MS) {
      if (linkCheck.holdAt > knownBoundary) {
        return { end: linkCheck.holdAt, heldForSyntax: false };
      }
      return { end: knownBoundary, heldForSyntax: true };
    }
  }

  if (end >= len) return { end: len, heldForSyntax: false };

  // 3. Keep atomic inline delimiters (`**`, `__`, `~~`, `\x`, ```` ```lang\n ````, opening `` ` ``).
  const lastChar = target.charCodeAt(end - 1);
  if (lastChar === 96 /* ` */) {
    if (target.charCodeAt(end) === 96) {
      let ticks = 1;
      while (end < len && target.charCodeAt(end) === 96 && ticks < 3) {
        end += 1;
        ticks += 1;
      }
      if (ticks >= 3) {
        const nlIdx = target.indexOf("\n", end);
        if (nlIdx !== -1 && nlIdx - end <= 28) {
          end = nlIdx + 1;
        }
      }
    } else {
      // Landed right on an opening inline backtick: avoid a 1-frame empty pill flash.
      const closeTick = target.indexOf("`", end);
      const nl = target.indexOf("\n", end);
      if (closeTick !== -1 && (nl === -1 || closeTick < nl) && closeTick - end <= INLINE_CODE_SNAP_LOOKAHEAD) {
        // Short inline token already in buffer — reveal cleanly past its closing backtick?
        // Only snap past the first few characters if it's longer than ~10 chars so long
        // inline code still glides smoothly instead of popping a huge pill at once.
        if (closeTick - end <= 12) {
          end = closeTick + 1;
        } else {
          end = snapGraphemeEnd(target, Math.min(len, end + 3), knownBoundary);
        }
      } else if (end < len && target.charCodeAt(end) !== 0x0a) {
        end = snapGraphemeEnd(target, Math.min(len, end + 2), knownBoundary);
      }
    }
  } else if (lastChar === 92 /* \ */) {
    end = snapGraphemeEnd(target, Math.min(len, end + 1), knownBoundary);
  } else if (
    (lastChar === 42 /* * */ || lastChar === 95 /* _ */ || lastChar === 126 /* ~ */) &&
    target.charCodeAt(end) === lastChar
  ) {
    end = Math.min(len, end + 1);
  }

  return { end: Math.max(knownBoundary + 1, Math.min(len, end)), heldForSyntax: false };
}

/** Pacing profile for a single streaming channel (answer prose vs thinking notes). */
export interface StreamPacerProfile {
  /** Calm base visual rate (visual units/sec) when backlog is small. */
  minUnitsPerSec: number;
  /** Target drain horizon (seconds): larger backlog scales rate to catch up smoothly over this horizon. */
  drainHorizonSec: number;
  /** Soft cap during normal streaming (visual units/sec). */
  softMaxUnitsPerSec: number;
  /** Hard ceiling when a very fast model builds a deep backlog (visual units/sec). */
  hardMaxUnitsPerSec: number;
  /** Backlog threshold (visual units) above which rate scales smoothly past `softMaxUnitsPerSec`. */
  heavyBacklogUnits: number;
  /** Smoothing time constant (ms) when ramping velocity UP. */
  tauUpMs: number;
  /** Smoothing time constant (ms) when decaying velocity DOWN. */
  tauDownMs: number;
  /** Idle velocity decay time constant (ms) during brief gaps between SSE packets. */
  idleDecayTauMs: number;
  /** Maximum idle gap (ms) across which fractional unit carry is preserved. */
  carryRetentionMs: number;
  /** Hard per-frame advance ceiling (visual units) during normal backlog so no single frame clumps. */
  maxUnitsPerFrameNormal: number;
  /** Hard per-frame advance ceiling (visual units) during heavy backlog. */
  maxUnitsPerFrameHeavy: number;
}

export const ANSWER_PACER_PROFILE: Readonly<StreamPacerProfile> = Object.freeze({
  minUnitsPerSec: 54,
  drainHorizonSec: 0.28,
  softMaxUnitsPerSec: 460,
  hardMaxUnitsPerSec: 1800,
  heavyBacklogUnits: 320,
  tauUpMs: 135,
  tauDownMs: 260,
  idleDecayTauMs: 320,
  carryRetentionMs: 180,
  maxUnitsPerFrameNormal: 8.5,
  maxUnitsPerFrameHeavy: 48,
});

export const THINKING_PACER_PROFILE: Readonly<StreamPacerProfile> = Object.freeze({
  minUnitsPerSec: 96,
  drainHorizonSec: 0.22,
  softMaxUnitsPerSec: 720,
  hardMaxUnitsPerSec: 2400,
  heavyBacklogUnits: 420,
  tauUpMs: 110,
  tauDownMs: 220,
  idleDecayTauMs: 280,
  carryRetentionMs: 160,
  maxUnitsPerFrameNormal: 14,
  maxUnitsPerFrameHeavy: 72,
});

/** Clamps frame delta so one busy display frame never dumps a 4x clump. */
const MIN_STEP_DT_MS = 4;
const MAX_STEP_DT_MS = 24;

/** Mutable pacing state for one streaming channel (owned by `agentEvents`). */
export interface StreamPacerState {
  /** Total accumulated visual units in `target` (maintained incrementally on append). */
  targetUnits: number;
  /** Total visual units revealed up to `revealed` offset. */
  revealedUnits: number;
  /** Current smoothed display rate (visual units/sec); decays gently when idle instead of zeroing. */
  velocity: number;
  /** Fractional visual-unit carry across frames. */
  carry: number;
  /** Timestamp (ms) of the last reveal commit on this channel, for continuous idle decay. */
  lastActiveMs: number | null;
  /** Timestamp (ms) when we began holding for an incomplete syntax prefix, or null. */
  syntaxHoldSinceMs: number | null;
  /** True after `dialog-turn-completed` so any small remaining tail glides to completion swiftly. */
  finishing: boolean;
}

export function createStreamPacerState(): StreamPacerState {
  return {
    targetUnits: 0,
    revealedUnits: 0,
    velocity: 0,
    carry: 0,
    lastActiveMs: null,
    syntaxHoldSinceMs: null,
    finishing: false,
  };
}

export function resetStreamPacerState(state: StreamPacerState): void {
  state.targetUnits = 0;
  state.revealedUnits = 0;
  state.velocity = 0;
  state.carry = 0;
  state.lastActiveMs = null;
  state.syntaxHoldSinceMs = null;
  state.finishing = false;
}

export function notePacerAppended(state: StreamPacerState, appendedChunk: string): void {
  state.targetUnits += measureVisualUnits(appendedChunk);
}

export function notePacerSyncedToTarget(state: StreamPacerState, target: string): void {
  const total = measureVisualUnits(target);
  state.targetUnits = total;
  state.revealedUnits = total;
  state.carry = 0;
  state.syntaxHoldSinceMs = null;
  state.finishing = false;
}

export interface PacerStepOutcome {
  /** New UTF-16 reveal offset (`>= revealed`). */
  nextRevealed: number;
  /** True when the visible text actually advanced. */
  advanced: boolean;
  /** True when more buffered text still awaits future frames (including a brief syntax hold). */
  hasRemaining: boolean;
}

/**
 * Advances one display frame of smooth visual-unit reveal without mutating
 * any external signals. Pure with respect to `target` + `state` + `nowMs`.
 */
export function stepStreamPacer(
  state: StreamPacerState,
  target: string,
  revealed: number,
  nowMs: number,
  dtMs: number,
  profile: StreamPacerProfile,
): PacerStepOutcome {
  const targetLen = target.length;
  if (revealed >= targetLen) {
    state.revealedUnits = state.targetUnits;
    state.syntaxHoldSinceMs = null;
    // Decay velocity gently across idle time instead of slamming to 0 on every gap.
    if (state.lastActiveMs !== null && state.velocity > 0) {
      const idleMs = Math.max(0, nowMs - state.lastActiveMs);
      if (idleMs > profile.carryRetentionMs) {
        state.carry = 0;
      }
      if (idleMs > 1200) {
        state.velocity = 0;
      }
    }
    return { nextRevealed: targetLen, advanced: false, hasRemaining: false };
  }

  // Account for any idle pause since the previous frame: decay velocity smoothly
  // rather than resetting to 0 so bursty SSE streams keep a steady visual tempo.
  if (state.lastActiveMs !== null) {
    const gapMs = Math.max(0, nowMs - state.lastActiveMs);
    if (gapMs > 32) {
      const decay = Math.exp(-gapMs / profile.idleDecayTauMs);
      state.velocity *= decay;
      if (gapMs > profile.carryRetentionMs) {
        state.carry = 0;
      }
    }
  }

  const clampedDt = Math.max(MIN_STEP_DT_MS, Math.min(MAX_STEP_DT_MS, dtMs));
  const backlogUnits = Math.max(0.5, state.targetUnits - state.revealedUnits);

  // Compute desired rate from backlog horizon; accelerate smoothly when finishing a completed turn.
  const horizonSec = state.finishing ? 0.11 : profile.drainHorizonSec;
  let desiredRate = Math.max(profile.minUnitsPerSec, backlogUnits / horizonSec);
  if (backlogUnits <= profile.heavyBacklogUnits && !state.finishing) {
    // Soft compression toward `softMaxUnitsPerSec` so normal bursts feel fluid, not choppy.
    desiredRate = Math.min(profile.softMaxUnitsPerSec, desiredRate);
  } else {
    desiredRate = Math.min(profile.hardMaxUnitsPerSec, desiredRate);
  }

  if (state.velocity <= 0) {
    // Warm start proportionally so the first CJK/Latin token reveals without an
    // idle stall frame while still staying smooth and clamped on large bursts.
    state.velocity = Math.min(desiredRate, Math.max(profile.minUnitsPerSec * 1.25, desiredRate * 0.45));
  } else {
    const tau = state.finishing
      ? 45
      : desiredRate > state.velocity
        ? profile.tauUpMs
        : profile.tauDownMs;
    const alpha = 1 - Math.exp(-clampedDt / tau);
    state.velocity += (desiredRate - state.velocity) * alpha;
  }

  const maxFrameUnits =
    backlogUnits > profile.heavyBacklogUnits || state.finishing
      ? Math.min(profile.maxUnitsPerFrameHeavy, Math.max(profile.maxUnitsPerFrameNormal, backlogUnits / 5))
      : profile.maxUnitsPerFrameNormal;

  const addedUnits = (state.velocity * clampedDt) / 1000;
  state.carry = Math.min(backlogUnits + maxFrameUnits, state.carry + addedUnits);
  const budgetUnits = Math.min(backlogUnits, state.carry, maxFrameUnits);

  // Wait until we have accumulated enough visual budget to advance at least the next code unit.
  const firstUnitCost = Math.max(0.5, visualUnitsOfCodeUnit(target.charCodeAt(revealed)));
  if (budgetUnits < firstUnitCost) {
    state.lastActiveMs = nowMs;
    return { nextRevealed: revealed, advanced: false, hasRemaining: true };
  }

  // Convert visual-unit budget to UTF-16 code units in O(step).
  let consumedUnits = 0;
  let rawEnd = revealed;
  while (rawEnd < targetLen) {
    const cost = visualUnitsOfCodeUnit(target.charCodeAt(rawEnd));
    if (rawEnd > revealed && consumedUnits + cost > budgetUnits) break;
    consumedUnits += cost;
    rawEnd += 1;
  }

  const holdElapsed = state.syntaxHoldSinceMs !== null ? Math.max(0, nowMs - state.syntaxHoldSinceMs) : 0;
  const safe = findSafeRevealEnd(target, rawEnd, revealed, holdElapsed, state.finishing);

  if (safe.heldForSyntax || safe.end <= revealed) {
    if (state.syntaxHoldSinceMs === null) state.syntaxHoldSinceMs = nowMs;
    state.lastActiveMs = nowMs;
    return { nextRevealed: revealed, advanced: false, hasRemaining: true };
  }

  state.syntaxHoldSinceMs = null;
  const actualUnits = measureVisualUnits(target, revealed, safe.end);
  state.revealedUnits = Math.min(state.targetUnits, state.revealedUnits + actualUnits);
  state.carry = Math.max(0, state.carry - actualUnits);
  state.lastActiveMs = nowMs;

  return {
    nextRevealed: safe.end,
    advanced: safe.end > revealed,
    hasRemaining: safe.end < targetLen,
  };
}
