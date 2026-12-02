// Split-pane swap and Pane 0 close/promotion must transfer already-loaded
// transcripts, live streaming slots, and UI states in place with zero redundant
// transcript reloads, while still finishing any in-flight initial load or
// turn settlement on its new pane.

import { expect, open, test } from "nsh/test";
import { createBackend, fleetDeviceRow, fleetObpHost, fleetSessionRow, openSession } from "./support";

const DESKTOP = { width: 1440, height: 900, platform: "macos" as const };
const PRIMARY = "id:primary-session-pane";
const SECONDARY = "id:secondary-session-pane";

test("swapping loaded split panes performs zero transcript or mailbox reloads and flips pane focus", async () => {
  const backend = createBackend();
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });

  await openSession(app, "NSH skeleton");
  await app.waitFor(`${PRIMARY} >> text:Port the session list.`);
  await app.press("id:session-split-toggle");
  await app.waitFor(`${SECONDARY} >> text:Port the terminal.`);
  await app.waitFor("id:secondary-pane-active-indicator");

  const transcriptCallsBefore = backend.calls.filter(c => c.action === "get_session_transcript_view").length;
  const mailboxCallsBefore = backend.calls.filter(c => c.action === "get_session_interaction_mailbox").length;

  await app.hover("id:split-divider-proximity-left");
  await app.press("split-divider-swap");

  await app.waitFor(`${PRIMARY} >> text:Port the terminal.`);
  await app.waitFor(`${SECONDARY} >> text:Port the session list.`);
  await app.waitFor("id:primary-pane-active-indicator");
  expect(app.shows("id:secondary-pane-active-indicator")).toBe(false);
  expect(backend.calls.filter(c => c.action === "get_session_transcript_view").length).toBe(transcriptCallsBefore);
  expect(backend.calls.filter(c => c.action === "get_session_interaction_mailbox").length).toBe(mailboxCallsBefore);

  // Swapping back again also stays completely local with zero reloads.
  await app.hover("id:split-divider-proximity-left");
  await app.press("split-divider-swap");
  await app.waitFor(`${PRIMARY} >> text:Port the session list.`);
  await app.waitFor(`${SECONDARY} >> text:Port the terminal.`);
  await app.waitFor("id:secondary-pane-active-indicator");
  expect(backend.calls.filter(c => c.action === "get_session_transcript_view").length).toBe(transcriptCallsBefore);
  expect(backend.calls.filter(c => c.action === "get_session_interaction_mailbox").length).toBe(mailboxCallsBefore);
});

test("closing the left split pane promotes the right pane in place without reloading", async () => {
  const backend = createBackend();
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });

  await openSession(app, "NSH skeleton");
  await app.waitFor(`${PRIMARY} >> text:Port the session list.`);
  await app.press("id:session-split-toggle");
  await app.waitFor(`${SECONDARY} >> text:Port the terminal.`);

  const transcriptCallsBefore = backend.calls.filter(c => c.action === "get_session_transcript_view").length;

  await app.press("session-pane-close-0");
  await app.waitFor(SECONDARY, { state: "gone" });
  await app.waitFor(`${PRIMARY} >> text:Port the terminal.`);
  expect(backend.calls.filter(c => c.action === "get_session_transcript_view").length).toBe(transcriptCallsBefore);
});

function withTurns(backend: ReturnType<typeof createBackend>, turnsBySession: Record<string, unknown[]>): void {
  const base = backend.handlers["openbitfun.invoke"];
  backend.handlers["openbitfun.invoke"] = (data: unknown) => {
    const args = (data ?? {}) as { action?: string; request?: Record<string, unknown> };
    const sessionId = String(args.request?.session_id ?? args.request?.sessionId ?? "");
    if (args.action === "load_session_turns" && Object.prototype.hasOwnProperty.call(turnsBySession, sessionId)) {
      return { ok: true, value: turnsBySession[sessionId], transport: "dev" };
    }
    return base(data);
  };
}

test("cross-device fleet swap preserves both loaded transcripts and keeps live streaming uninterrupted", async () => {
  const backend = createBackend();
  const turnsBySession: Record<string, unknown[]> = {
    "s-a1": [
      {
        turnId: "turn-a1",
        userMessage: { id: "ua1", content: "Entry history prompt" },
        modelRounds: [{ textItems: [{ id: "ta1", content: "Entry history reply." }] }],
      },
    ],
    "s-b1": [
      {
        turnId: "turn-b1",
        userMessage: { id: "ub1", content: "Owner history prompt" },
        modelRounds: [{ textItems: [{ id: "tb1", content: "Owner history reply." }] }],
      },
    ],
  };
  withTurns(backend, turnsBySession);
  const host = fleetObpHost(backend, {
    fleet: { protocol: 1, cursorState: {}, deviceId: "dev-a" },
    navigator: {
      revision: 1,
      full: true,
      removedDeviceIds: [],
      devices: [
        fleetDeviceRow(
          "dev-a",
          "Device A",
          [{ workspaceId: "ws-a", name: "Workspace A", rootPath: "/ws-a", sessions: [fleetSessionRow("dev-a", "ws-a", "s-a1", "Session A")] }],
          { isClientDevice: true },
        ),
        fleetDeviceRow(
          "dev-b",
          "Device B",
          [{ workspaceId: "ws-b", name: "Workspace B", rootPath: "/ws-b", sessions: [fleetSessionRow("dev-b", "ws-b", "s-b1", "Session B")] }],
        ),
      ],
    },
  });
  const app = await open("./fixtures/obpApp.tsx", { ...DESKTOP, platform: "web", host: { handlers: host.handlers } });

  await app.press("id:sidebar-session-s-a1");
  await app.waitFor(`${PRIMARY} >> text:Entry history reply.`);
  await app.press("id:session-split-toggle");
  await app.waitFor(SECONDARY);
  await app.press("id:sidebar-session-s-b1");
  await app.waitFor(`${SECONDARY} >> text:Owner history reply.`);

  let seq = 1;
  const emit = (origin: string, event: string, payload: Record<string, unknown>) =>
    app.host.send("openbitfun.obpFrames", [
      JSON.stringify({ jsonrpc: "2.0", method: "event", params: { seq: seq++, origin, event, payload } }),
    ]);

  // Start a live streaming turn on Device B (currently in Pane 1).
  await emit("dev-b", "agentic://dialog-turn-started", {
    sessionId: "s-b1",
    turnId: "turn-b2",
    userInput: "Stream across swap",
  });
  await emit("dev-b", "agentic://text-chunk", {
    sessionId: "s-b1",
    turnId: "turn-b2",
    roundId: "r-b2",
    contentType: "text",
    text: "First streaming half ",
  });
  await app.waitFor(`${SECONDARY} >> text:First streaming half`);

  const transcriptCallsBefore = host.fleetCalls.filter(c => c.command === "get_session_transcript_view").length;

  // Swap cross-device panes mid-stream.
  await app.hover("id:split-divider-proximity-left");
  await app.press("split-divider-swap");

  // Both panes swap immediately with zero transcript reloads and full streaming text preserved.
  await app.waitFor(`${PRIMARY} >> text:Owner history reply.`);
  await app.waitFor(`${PRIMARY} >> text:First streaming half`);
  await app.waitFor(`${SECONDARY} >> text:Entry history reply.`);
  expect(host.fleetCalls.filter(c => c.command === "get_session_transcript_view").length).toBe(transcriptCallsBefore);

  // Subsequent chunks continue routing to Pane 0 (now hosting Device B's session).
  await emit("dev-b", "agentic://text-chunk", {
    sessionId: "s-b1",
    turnId: "turn-b2",
    roundId: "r-b2",
    contentType: "text",
    text: "and second streaming half.",
  });
  await app.waitFor(`${PRIMARY} >> text:First streaming half and second streaming half.`);
  expect(host.fleetCalls.filter(c => c.command === "get_session_transcript_view").length).toBe(transcriptCallsBefore);

  // When the turn completes and persists on disk, it settles cleanly on its new pane (Pane 0).
  turnsBySession["s-b1"] = [
    ...turnsBySession["s-b1"]!,
    {
      turnId: "turn-b2",
      userMessage: { id: "ub2", content: "Stream across swap" },
      modelRounds: [{ textItems: [{ id: "tb2", content: "Settled persisted reply on new pane." }] }],
    },
  ];
  await emit("dev-b", "agentic://dialog-turn-completed", { sessionId: "s-b1", turnId: "turn-b2" });
  await emit("dev-b", "agentic://session-history-changed", { sessionId: "s-b1", settledTurnId: "turn-b2" });
  await app.waitFor(`${PRIMARY} >> text:Settled persisted reply on new pane.`);
});

test("swapping while the right pane is still loading finishes loading on the left without reloading the already-loaded pane", async () => {
  const backend = createBackend();
  const baseInvoke = backend.handlers["openbitfun.invoke"];
  const pendingSecondaryLoads: Array<() => void> = [];
  let holdNextSession2 = true;
  backend.handlers["openbitfun.invoke"] = data => {
    const payload = data as { action?: string; request?: { session_id?: string } };
    if (payload.action === "get_session_transcript_view" && payload.request?.session_id === "session-2" && holdNextSession2) {
      holdNextSession2 = false;
      const result = baseInvoke(data);
      return new Promise(resolve => {
        pendingSecondaryLoads.push(() => resolve(result));
      });
    }
    return baseInvoke(data);
  };
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });

  await openSession(app, "NSH skeleton");
  await app.waitFor(`${PRIMARY} >> text:Port the session list.`);
  const session1ReadsBefore = backend.calls.filter(
    c => c.action === "get_session_transcript_view" && (c.request as { session_id?: string })?.session_id === "session-1",
  ).length;

  const openSplit = app.press("id:session-split-toggle");
  await app.waitUntil(() => pendingSecondaryLoads.length === 1);

  // Swap while session-2 is still loading.
  await app.hover("id:split-divider-proximity-left");
  await app.press("split-divider-swap");

  // session-1 moved to Pane 1 immediately without reloading; session-2 finishes loading on Pane 0.
  await app.waitFor(`${SECONDARY} >> text:Port the session list.`);
  await app.waitFor(`${PRIMARY} >> text:Port the terminal.`);
  const session1ReadsAfter = backend.calls.filter(
    c => c.action === "get_session_transcript_view" && (c.request as { session_id?: string })?.session_id === "session-1",
  ).length;
  expect(session1ReadsAfter).toBe(session1ReadsBefore);

  // Resolving the stale pre-swap request must not overwrite Pane 1.
  pendingSecondaryLoads[0]!();
  await openSplit;
  await app.waitFor(`${SECONDARY} >> text:Port the session list.`);
});

test("swapping while a completed turn is settling completes the handoff on its new pane", async () => {
  const backend = createBackend();
  const baseInvoke = backend.handlers["openbitfun.invoke"];
  let holdSettleRead = false;
  let releaseStaleSettle: (() => void) | null = null;
  let turnPersisted = false;
  backend.handlers["openbitfun.invoke"] = data => {
    const args = (data ?? {}) as { action?: string; request?: { session_id?: string } };
    if (args.action === "load_session_turns" && args.request?.session_id === "session-2" && turnPersisted) {
      const base = baseInvoke(data) as { ok: boolean; value?: unknown[] };
      return {
        ...base,
        value: [
          ...(Array.isArray(base.value) ? base.value : []),
          {
            turnId: "turn-settle-2",
            userMessage: { id: "u-settle-2", content: "Finish settling after swap" },
            modelRounds: [{ textItems: [{ id: "t-settle-2", content: "Persisted after swap." }] }],
          },
        ],
      };
    }
    if (args.action === "get_session_transcript_view" && args.request?.session_id === "session-2" && holdSettleRead) {
      holdSettleRead = false;
      const result = baseInvoke(data);
      return new Promise(resolve => {
        releaseStaleSettle = () => resolve(result);
      });
    }
    return baseInvoke(data);
  };
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });

  await openSession(app, "NSH skeleton");
  await app.waitFor(`${PRIMARY} >> text:Port the session list.`);
  await app.press("id:session-split-toggle");
  await app.waitFor(`${SECONDARY} >> text:Port the terminal.`);

  await app.host.send("openbitfun.event", {
    event: "agentic://dialog-turn-started",
    payload: { sessionId: "session-2", turnId: "turn-settle-2", userInput: "Finish settling after swap" },
  });
  await app.host.send("openbitfun.event", {
    event: "agentic://text-chunk",
    payload: { sessionId: "session-2", turnId: "turn-settle-2", roundId: "r-settle-2", contentType: "text", text: "Streaming before settle." },
  });
  await app.waitFor(`${SECONDARY} >> text:Streaming before settle.`);

  // Mark persisted and trigger completion, holding Pane 1's settle read in flight.
  turnPersisted = true;
  holdSettleRead = true;
  const completeEvent = app.host.send("openbitfun.event", {
    event: "agentic://dialog-turn-completed",
    payload: { sessionId: "session-2", turnId: "turn-settle-2" },
  });
  await app.waitUntil(() => releaseStaleSettle !== null);

  // Swap before Pane 1's settle read returns: Pane 0 resumes settlement and commits persisted turn.
  await app.hover("id:split-divider-proximity-left");
  await app.press("split-divider-swap");
  await app.waitFor(`${PRIMARY} >> text:Persisted after swap.`);
  await app.waitFor(`${SECONDARY} >> text:Port the session list.`);

  releaseStaleSettle!();
  await completeEvent;
  expect(app.shows(`${PRIMARY} >> text:Persisted after swap.`)).toBe(true);
});
