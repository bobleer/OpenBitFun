// Verifies CJK-aware visual pacing, continuous 60Hz CJK progress with zero
// skip frames, velocity preservation across SSE gaps, atomic Markdown reveal
// boundaries without freeze stalls, and smooth tail completion.

import { expect, test } from "nsh/test";
import {
  ANSWER_PACER_PROFILE,
  createStreamPacerState,
  findSafeRevealEnd,
  notePacerAppended,
  stepStreamPacer,
  visualUnitsOfCodeUnit,
} from "../src/streamPacer";
import { plainMarkdownExcerpt } from "../src/transcript/projection";

test("visualUnitsOfCodeUnit weights CJK/emoji higher than Latin and whitespace/syntax lower", () => {
  expect(visualUnitsOfCodeUnit("中".charCodeAt(0))).toBeGreaterThan(visualUnitsOfCodeUnit("a".charCodeAt(0)));
  expect(visualUnitsOfCodeUnit("a".charCodeAt(0))).toBeGreaterThan(visualUnitsOfCodeUnit(" ".charCodeAt(0)));
  expect(visualUnitsOfCodeUnit("*".charCodeAt(0))).toBe(0.5);
});

test("60Hz CJK streaming advances on every frame without alternating 0-char skip frames", () => {
  const state = createStreamPacerState();
  const target = "这是一段连续的中文流式输出文本，用来验证在最低巡航速度下每一帧都能稳定推进至少一个汉字，绝不出现跳帧卡顿。";
  notePacerAppended(state, target);

  let revealed = 0;
  let now = 1000;
  const frameDeltas: number[] = [];

  for (let frame = 0; frame < 120 && revealed < target.length; frame += 1) {
    const out = stepStreamPacer(state, target, revealed, now, 16.67, ANSWER_PACER_PROFILE);
    frameDeltas.push(out.nextRevealed - revealed);
    revealed = out.nextRevealed;
    now += 16.67;
  }

  expect(revealed).toBe(target.length);
  // Every single frame while backlog existed must advance at least 1 character (no 30fps 1,0,1,0 stutter).
  expect(frameDeltas.every(delta => delta >= 1)).toBe(true);
});

test("bursty CJK arrivals drain smoothly without per-frame clumps or dropped characters", () => {
  const state = createStreamPacerState();
  const sample = "这是一段用于测试中文流式输出的较长回复内容，用来验证每一帧都不会突然吐出一大坨文字，而是稳定且细腻地向前推进。";
  let target = "";
  let revealed = 0;
  let now = 1000;
  const perFrameSteps: number[] = [];

  // Feed in 3 uneven bursts separated by 60ms SSE gaps (simulating real provider bursts).
  const bursts = [sample.slice(0, 18), sample.slice(18, 36), sample.slice(36)];
  let burstIdx = 0;

  for (let frame = 0; frame < 180 && (burstIdx < bursts.length || revealed < target.length); frame += 1) {
    if (frame === 0 || frame === 4 || frame === 9) {
      if (burstIdx < bursts.length) {
        const chunk = bursts[burstIdx]!;
        target += chunk;
        notePacerAppended(state, chunk);
        burstIdx += 1;
      }
    }
    const out = stepStreamPacer(state, target, revealed, now, 16.67, ANSWER_PACER_PROFILE);
    const delta = out.nextRevealed - revealed;
    if (delta > 0) perFrameSteps.push(delta);
    revealed = out.nextRevealed;
    now += 16.67;
  }

  expect(revealed).toBe(sample.length);
  expect(perFrameSteps.length).toBeGreaterThan(8);
  // Every single frame on normal CJK prose should reveal smoothly, never dumping a huge clump.
  expect(Math.max(...perFrameSteps)).toBeLessThanOrEqual(8);
});

test("velocity decays gently across short SSE pauses instead of hard-resetting to zero", () => {
  const state = createStreamPacerState();
  let target = "Hello streaming world, building momentum across several frames right now, with enough text to accelerate well above cruise speed.";
  notePacerAppended(state, target);
  let revealed = 0;
  let now = 2000;

  while (revealed < target.length) {
    const out = stepStreamPacer(state, target, revealed, now, 16.67, ANSWER_PACER_PROFILE);
    revealed = out.nextRevealed;
    now += 16.67;
  }
  const peakVelocity = state.velocity;
  expect(peakVelocity).toBeGreaterThan(ANSWER_PACER_PROFILE.minUnitsPerSec);

  // Simulate an 80ms gap between SSE packets.
  now += 80;
  const nextChunk = " Continuing smoothly after a brief network gap.";
  target += nextChunk;
  notePacerAppended(state, nextChunk);
  const afterGap = stepStreamPacer(state, target, revealed, now, 16.67, ANSWER_PACER_PROFILE);

  expect(afterGap.advanced).toBe(true);
  // Retained meaningful momentum instead of collapsing to 0.
  expect(state.velocity).toBeGreaterThan(peakVelocity * 0.55);
});

test("a single slow 120ms display frame is clamped and never dumps a huge burst", () => {
  const state = createStreamPacerState();
  const target = "一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥";
  notePacerAppended(state, target);
  const out = stepStreamPacer(state, target, 0, 1000, 120, ANSWER_PACER_PROFILE);
  expect(out.nextRevealed).toBeGreaterThan(0);
  expect(out.nextRevealed).toBeLessThanOrEqual(8);
});

test("findSafeRevealEnd protects grapheme clusters, buffered links, and fenced code openers without stalling on unarrived text", () => {
  // Never split a ZWJ family emoji cluster.
  const emojiText = "Hi 👨‍👩‍👧‍👦 ok";
  const emojiBoundary = findSafeRevealEnd(emojiText, 4, 0);
  expect(emojiText.slice(0, emojiBoundary)).toBe("Hi 👨‍👩‍👧‍👦");

  // Never freeze waiting for unarrived bytes after a heading prefix.
  const pendingHeading = "Intro\n## ";
  const headingBoundary = findSafeRevealEnd(pendingHeading, pendingHeading.length, 6);
  expect(headingBoundary).toBe(pendingHeading.length);

  // A window starting in the middle of a long line is not a new fence opener.
  const prefix = "x".repeat(4096);
  const falseFence = prefix + "```ts\n";
  expect(findSafeRevealEnd(falseFence, prefix.length + 1, prefix.length)).toBe(prefix.length + 3);
  const longLink = prefix + "[a](" + "z".repeat(220) + ") tail";
  const middle = prefix.length + 90;
  expect(findSafeRevealEnd(longLink, middle, middle - 1)).toBe(middle);

  // Buffered Markdown link snaps atomically past closing `)` rather than exposing raw URL.
  const linkText = "See [Architecture Guide](https://example.com/docs/arch) next";
  const midUrl = linkText.indexOf("example.com") + 4;
  const snappedLink = findSafeRevealEnd(linkText, midUrl, linkText.indexOf("["));
  expect(linkText.slice(0, snappedLink)).toBe("See [Architecture Guide](https://example.com/docs/arch)");

  // Fenced code opener stays atomic through its newline when buffered.
  const codeText = "Code:\n```typescript\nconst x = 1;\n```";
  const midFence = codeText.indexOf("```") + 2;
  const snappedFence = findSafeRevealEnd(codeText, midFence, codeText.indexOf("```"));
  expect(codeText.slice(0, snappedFence)).toBe("Code:\n```typescript\n");
});

test("finishing mode accelerates remaining tail smoothly to exact completion", () => {
  const state = createStreamPacerState();
  const target = "Final paragraph concluding the response cleanly without snapping abruptly.";
  notePacerAppended(state, target);
  state.finishing = true;

  let revealed = 0;
  let now = 500;
  let frames = 0;
  while (revealed < target.length && frames < 40) {
    const out = stepStreamPacer(state, target, revealed, now, 16.67, ANSWER_PACER_PROFILE);
    revealed = out.nextRevealed;
    now += 16.67;
    frames += 1;
  }

  expect(revealed).toBe(target.length);
  // Smooth multi-frame glide (not 1-frame snap, not sluggish).
  expect(frames).toBeGreaterThanOrEqual(2);
  expect(frames).toBeLessThanOrEqual(20);
});

test("plainMarkdownExcerpt strips raw Markdown syntax cleanly for TurnJumpRail previews", () => {
  const md = "### Response Overview\n\n1. **Finish persona tuning** — refine `SOUL.md` and [docs](https://example.com).\n- *Check* `agentEvents.ts`\n```ts\nconst x = 1;\n```";
  const excerpt = plainMarkdownExcerpt(md, 140);
  expect(excerpt).toBe("Response Overview 1. Finish persona tuning — refine SOUL.md and docs. Check agentEvents.ts const x = 1;");
  expect(excerpt).not.toContain("**");
  expect(excerpt).not.toContain("`");
  expect(excerpt).not.toContain("###");
  expect(excerpt).not.toContain("https://example.com");
});
