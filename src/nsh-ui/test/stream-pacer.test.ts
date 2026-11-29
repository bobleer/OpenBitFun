// Verifies CJK-aware visual pacing, continuous velocity across SSE gaps,
// Markdown-safe reveal boundaries, and zero-loss tail completion.

import { expect, test } from "nsh/test";
import {
  ANSWER_PACER_PROFILE,
  createStreamPacerState,
  findSafeRevealEnd,
  notePacerAppended,
  stepStreamPacer,
  visualUnitsOfCodeUnit,
} from "../src/streamPacer";

test("visualUnitsOfCodeUnit weights CJK/emoji higher than Latin and whitespace/syntax lower", () => {
  expect(visualUnitsOfCodeUnit("中".charCodeAt(0))).toBeGreaterThan(visualUnitsOfCodeUnit("a".charCodeAt(0)));
  expect(visualUnitsOfCodeUnit("a".charCodeAt(0))).toBeGreaterThan(visualUnitsOfCodeUnit(" ".charCodeAt(0)));
  expect(visualUnitsOfCodeUnit("*".charCodeAt(0))).toBe(0.5);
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
  // Every single frame on normal CJK prose should reveal at most 5–6 chars, never a 10+ char clump.
  expect(Math.max(...perFrameSteps)).toBeLessThanOrEqual(6);
});

test("velocity decays gently across short SSE pauses instead of hard-resetting to zero", () => {
  const state = createStreamPacerState();
  let target = "Hello streaming world, building momentum across several frames right now.";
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
  expect(out.nextRevealed).toBeLessThanOrEqual(5);
});

test("findSafeRevealEnd protects grapheme clusters, block prefixes, links, and fenced code openers", () => {
  // Never split a ZWJ family emoji cluster.
  const emojiText = "Hi 👨‍👩‍👧‍👦 ok";
  const emojiBoundary = findSafeRevealEnd(emojiText, 4, 0, 0, false);
  expect(emojiText.slice(0, emojiBoundary.end)).toBe("Hi 👨‍👩‍👧‍👦");

  // Hold incomplete heading prefix `\n## ` briefly when waiting for its title char.
  const pendingHeading = "Intro\n## ";
  const heldHeading = findSafeRevealEnd(pendingHeading, pendingHeading.length, 6, 20, false);
  expect(heldHeading.heldForSyntax).toBe(true);
  expect(heldHeading.end).toBe(6);

  // Once hold budget expires or finishing, release cleanly so stream never stalls.
  const releasedHeading = findSafeRevealEnd(pendingHeading, pendingHeading.length, 6, 200, false);
  expect(releasedHeading.heldForSyntax).toBe(false);
  expect(releasedHeading.end).toBe(pendingHeading.length);

  // Buffered Markdown link snaps atomically past closing `)` rather than exposing raw URL.
  const linkText = "See [Architecture Guide](https://example.com/docs/arch) next";
  const midUrl = linkText.indexOf("example.com") + 4;
  const snappedLink = findSafeRevealEnd(linkText, midUrl, linkText.indexOf("["), 0, false);
  expect(linkText.slice(0, snappedLink.end)).toBe("See [Architecture Guide](https://example.com/docs/arch)");

  // Fenced code opener stays atomic through its newline.
  const codeText = "Code:\n```typescript\nconst x = 1;\n```";
  const midFence = codeText.indexOf("```") + 2;
  const snappedFence = findSafeRevealEnd(codeText, midFence, codeText.indexOf("```"), 0, false);
  expect(codeText.slice(0, snappedFence.end)).toBe("Code:\n```typescript\n");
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
