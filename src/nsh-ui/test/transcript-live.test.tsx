// Wave 5 transcript work: the Task card lists its subagent's steps from the
// transcript view, and a turn that was already running when this surface opened
// the session is hydrated from the view's `runningTurn` snapshot.
import { expect, open, test } from "nsh/test";
import { createBackend, openSession } from "./support";

const DESKTOP = { width: 1440, height: 900, platform: "macos" as const };

type Backend = ReturnType<typeof createBackend>;

/** Answers `load_session_turns` (which the fake view projects) with custom turns. */
function withTurns(backend: Backend, turnsBySession: Record<string, unknown[]>): void {
  const base = backend.handlers["openbitfun.invoke"];
  backend.handlers["openbitfun.invoke"] = (data: unknown) => {
    const args = (data ?? {}) as { action?: string; request?: Record<string, unknown> };
    const sessionId = typeof args.request?.session_id === "string" ? args.request.session_id : "";
    if (args.action === "load_session_turns" && sessionId in turnsBySession) {
      return { ok: true, value: turnsBySession[sessionId], transport: "dev" };
    }
    return base(data);
  };
}

/** Adds a `runningTurn` snapshot to the view reads of one session. */
function withRunningTurn(backend: Backend, sessionId: string, snapshot: Record<string, unknown>): void {
  const base = backend.handlers["openbitfun.invoke"];
  backend.handlers["openbitfun.invoke"] = (data: unknown) => {
    const result = base(data) as { ok: boolean; value?: Record<string, unknown> };
    const args = (data ?? {}) as { action?: string; request?: Record<string, unknown> };
    if (args.action === "get_session_transcript_view" && args.request?.session_id === sessionId && result.ok) {
      return { ...result, value: { ...result.value, runningTurn: snapshot } };
    }
    return result;
  };
}

test("a Task card lists the subagent's steps from the transcript view", async () => {
  const backend = createBackend();
  const steps = Array.from({ length: 10 }, (_, index) => ({
    id: `sub-read-${index}`,
    toolName: "Read",
    toolCall: { input: { file_path: `/repo/src/module-${index}.ts` } },
    toolResult: { result: "ok", success: true },
    isSubagentItem: true,
    parentTaskToolId: "task-1",
  }));
  withTurns(backend, {
    "session-1": [
      {
        turnId: "turn-task",
        userMessage: { id: "u1", content: "Survey the modules" },
        modelRounds: [
          {
            toolItems: [
              {
                id: "task-1",
                toolName: "Task",
                toolCall: { input: { description: "Survey modules", prompt: "Read every module and report.", subagent_type: "Explore" } },
                toolResult: { result: "All modules read.", success: true },
              },
              ...steps,
            ],
            textItems: [
              { id: "sub-text", content: "Every module is small.", isSubagentItem: true, parentTaskToolId: "task-1" },
              { id: "main-text", content: "The survey is done." },
            ],
          },
        ],
      },
    ],
  });
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "NSH skeleton");
  await app.waitFor("The survey is done.");
  // The subagent's own answer belongs to the card, not the transcript.
  expect(app.texts()).not.toContain("Every module is small.");

  await app.press("label:explore-group-explore:tool:task-1");
  await app.press("tool-card-Task");
  await app.waitFor("11 steps");
  // Only the latest steps show at first; the rest are one press away.
  expect(app.texts()).toContain("module-9.ts");
  expect(app.texts().join("\n")).not.toContain("module-0.ts");
  await app.press("label:subagent-steps-all-explore:tool:task-1|task-1");
  await app.waitFor("module-0.ts");
  expect(app.texts()).toContain("Every module is small.");
});

test("a turn already running when the session opens is hydrated from the view", async () => {
  const backend = createBackend();
  const stream = "stream-a";
  const cursorOf = (cursor: number) => ({
    __openbitfunRuntimeStreamId: stream,
    __openbitfunRuntimeEventCursor: cursor,
  });
  withRunningTurn(backend, "session-1", {
    sessionId: "session-1",
    streamId: stream,
    cursor: 10,
    activeTurnId: "turn-run",
    events: [
      {
        eventName: "agentic://dialog-turn-started",
        payload: { sessionId: "session-1", turnId: "turn-run", turnIndex: 2, userInput: "Is it still running?" },
      },
      {
        eventName: "agentic://text-chunk",
        payload: { sessionId: "session-1", turnId: "turn-run", roundId: "r1", text: "Half of the answer" },
      },
      {
        eventName: "agentic://tool-event",
        payload: {
          sessionId: "session-1",
          turnId: "turn-run",
          roundId: "r1",
          toolEvent: { event_type: "Started", tool_id: "t-run", tool_name: "ExecCommand", params: { cmd: "cargo test" } },
        },
      },
    ],
  });
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "NSH skeleton");
  await app.waitFor("Half of the answer");
  expect(app.texts()).toContain("Is it still running?");
  await app.waitFor("label:explore-group-explore:tool:t-run");
  expect(app.texts().join("")).toContain("1 command");
  await app.press("label:explore-group-explore:tool:t-run");
  await app.waitFor("cargo test");
  // The surface knows the turn runs: the composer offers Stop.
  await app.waitFor("Stop");

  const send = (event: string, payload: Record<string, unknown>) =>
    app.host.send("openbitfun.event", { event, payload: { sessionId: "session-1", turnId: "turn-run", ...payload } });
  // A late delivery the snapshot already covered is dropped.
  await send("agentic://text-chunk", { roundId: "r2", text: "Already covered.", ...cursorOf(9) });
  // What follows the snapshot continues the turn.
  await send("agentic://text-chunk", { roundId: "r2", text: "Tests pass.", ...cursorOf(11) });
  await app.waitFor("Tests pass.");
  expect(app.texts().join("\n")).not.toContain("Already covered.");
  // A merged chunk that straddles the snapshot keeps only the new part.
  await send("agentic://text-chunk", {
    roundId: "r3",
    text: "OLD new tail.",
    ...cursorOf(12),
    __openbitfunChunkSpans: [
      [10, 4],
      [12, 13],
    ],
  });
  await app.waitFor("new tail.");
  expect(app.texts().join("\n")).not.toContain("OLD");
});

test("a turn this surface followed from its start is not replayed again", async () => {
  const backend = createBackend();
  withRunningTurn(backend, "session-1", {
    sessionId: "session-1",
    streamId: "stream-b",
    cursor: 5,
    activeTurnId: "turn-live",
    events: [
      {
        eventName: "agentic://dialog-turn-started",
        payload: { sessionId: "session-1", turnId: "turn-live", userInput: "Go" },
      },
      {
        eventName: "agentic://text-chunk",
        payload: { sessionId: "session-1", turnId: "turn-live", roundId: "r1", text: "Snapshot text" },
      },
    ],
  });
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "NSH skeleton");
  await app.waitFor("Snapshot text");
  await app.host.send("openbitfun.event", {
    event: "agentic://text-chunk",
    payload: { sessionId: "session-1", turnId: "turn-live", roundId: "r1", text: " and live text." },
  });
  await app.waitFor("Snapshot text and live text.");
  // Switching away and back re-reads the view; the followed turn keeps its stream.
  await openSession(app, "Terminal migration");
  await app.waitFor("Port the terminal.");
  await openSession(app, "NSH skeleton");
  await app.waitFor("Snapshot text and live text.");
});

test("a Mermaid reply keeps its source while streaming and uses the shared block when settled", async () => {
  const backend = createBackend();
  const history: Record<string, unknown[]> = { "session-1": [] };
  withTurns(backend, history);
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "NSH skeleton");
  const turnId = "diagram-turn";
  const source = "flowchart LR\n  Draft --> Review";
  const markdown = `Here is the workflow.\n\n\`\`\`mermaid\n${source}\n\`\`\``;
  const send = (event: string, payload: Record<string, unknown> = {}) =>
    app.host.send("openbitfun.event", { event, payload: { sessionId: "session-1", turnId, ...payload } });
  backend.setRunningTurn("session-1", turnId);
  await send("agentic://dialog-turn-started", { userInput: "Show the workflow" });
  await send("agentic://text-chunk", { roundId: "r1", text: markdown });
  await app.waitFor("Here is the workflow.");
  expect(app.shows("doc-mermaid-copy-source")).toBe(false);
  history["session-1"] = [{
    turnId, userMessage: { id: "diagram-user", content: "Show the workflow" },
    modelRounds: [{ textItems: [{ id: "workflow-reply", content: markdown }] }],
  }];
  backend.setRunningTurn("session-1", null);
  await send("agentic://dialog-turn-completed");
  await app.waitFor("doc-mermaid-source");
  await app.press("doc-mermaid-copy-source");
  expect(app.clipboard()?.trim()).toBe(source);
});

test("streaming ParamsPartial chunks resolve semantic targets without leaking raw JSON fragments", async () => {
  const backend = createBackend();
  withTurns(backend, { "session-1": [] });
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "NSH skeleton");
  const turnId = "partial-turn";
  const send = (event: string, payload: Record<string, unknown> = {}) =>
    app.host.send("openbitfun.event", { event, payload: { sessionId: "session-1", turnId, ...payload } });
  backend.setRunningTurn("session-1", turnId);
  await send("agentic://dialog-turn-started", { userInput: "Survey architecture" });

  // Stream a Task call chunk by chunk: partial key must not leak raw JSON syntax.
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: { event_type: "EarlyDetected", tool_id: "t-task", tool_name: "Task" },
  });
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: { event_type: "ParamsPartial", tool_id: "t-task", tool_name: "Task", params: '{"pro' },
  });
  await app.press("label:explore-group-explore:tool:t-task");
  await app.waitFor("tool-card-Task");
  expect(app.texts().join("\n")).not.toContain('{"pro');

  // Prompt streams first: only its clean first line surfaces, never raw escapes.
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: {
      event_type: "ParamsPartial",
      tool_id: "t-task",
      tool_name: "Task",
      params: 'mpt": "Inspect core architecture\\nDo not over-read", ',
    },
  });
  await app.waitFor("Inspect core architecture");
  expect(app.texts().join("\n")).not.toContain("Do not over-read");

  // Once description streams in, it supersedes the prompt fallback cleanly.
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: {
      event_type: "ParamsPartial",
      tool_id: "t-task",
      tool_name: "Task",
      params: '"description": "Survey architecture"}',
    },
  });
  await app.waitFor("Survey architecture");

  // Un-anchored orphan fragments (e.g. missed opening brace) never leak into the card.
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: { event_type: "EarlyDetected", tool_id: "t-orphan", tool_name: "Task" },
  });
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: {
      event_type: "ParamsPartial",
      tool_id: "t-orphan",
      tool_name: "Task",
      params: "ntrollers.rs, do not over-read",
    },
  });
  // ExecCommand accumulates partial cmd chunks cleanly.
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: { event_type: "EarlyDetected", tool_id: "t-exec", tool_name: "ExecCommand" },
  });
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: { event_type: "ParamsPartial", tool_id: "t-exec", tool_name: "ExecCommand", params: '{"cmd": "git status' },
  });
  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: { event_type: "ParamsPartial", tool_id: "t-exec", tool_name: "ExecCommand", params: ' --short"}' },
  });
  await app.waitFor("git status --short");
  expect(app.texts().join("\n")).not.toContain("ntrollers.rs");
});

test("waiting hands off cleanly to live thinking and SmoothDisclosure toggles without stale content", async () => {
  const backend = createBackend({
    sessions: [
      {
        sessionId: "session-flow",
        sessionName: "Flow test",
        lastUpdated: 1763150000000,
        messageCount: 0,
        agentType: "Standard",
      },
    ],
  });
  withTurns(backend, { "session-flow": [] });
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "Flow test");
  const turnId = "flow-turn";
  const send = (event: string, payload: Record<string, unknown> = {}) =>
    app.host.send("openbitfun.event", { event, payload: { sessionId: "session-flow", turnId, ...payload } });

  backend.setRunningTurn("session-flow", turnId);
  await send("agentic://dialog-turn-started", { userInput: "Explain the pipeline" });
  await app.waitFor("label:turn-waiting-indicator");

  // First thinking chunk hands off from TurnWaitingIndicator to ThinkingBlock in place.
  await send("agentic://text-chunk", { roundId: "r1", contentType: "thinking", text: "Tracing event pipeline carefully." });
  await app.waitUntil(() => !app.shows("label:turn-waiting-indicator"));
  expect(app.texts()).toContain("Thinking…");
  expect(app.texts().join("\n")).not.toContain("Tracing event pipeline carefully.");

  // SmoothDisclosure opens to show reasoning, then collapses cleanly.
  await app.press("Thinking…");
  await app.waitFor("Tracing event pipeline carefully.");
  await app.press("Thinking…");
  await app.waitUntil(() => !app.texts().join("\n").includes("Tracing event pipeline carefully."));

  // Streaming answer text settles thinking and renders cleanly.
  await send("agentic://text-chunk", { roundId: "r1", contentType: "thinking", isThinkingEnd: true });
  await send("agentic://text-chunk", { roundId: "r1", text: "The pipeline routes events through OBP." });
  await app.waitFor("The pipeline routes events through OBP.");
  expect(app.texts()).toContain("Thinking");
  expect(app.texts()).not.toContain("Thinking…");
});

test("live-to-settled handoff keeps unified cells, TurnJumpRail geometry, and answer position steady with zero jump", async () => {
  const turns: unknown[] = [
    {
      turnId: "turn-1",
      turnIndex: 0,
      status: "completed",
      userMessage: { content: "First prompt before live turn", timestamp: 1763150000000 },
      modelRounds: [
        {
          id: "r0",
          textItems: [{ id: "t0", content: "First persisted answer." }],
        },
      ],
    },
  ];
  const backend = createBackend({
    sessions: [
      {
        sessionId: "session-handoff",
        sessionName: "Handoff test",
        lastUpdated: 1763150000000,
        messageCount: 1,
        agentType: "Standard",
      },
    ],
  });
  withTurns(backend, { "session-handoff": turns });
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "Handoff test");
  await app.waitFor("First persisted answer.");
  // Only 1 persisted turn so far: TurnJumpRail is not shown yet.
  expect(app.shows("turn-jump-rail")).toBe(false);

  const turnId = "turn-2";
  const send = (event: string, payload: Record<string, unknown> = {}) =>
    app.host.send("openbitfun.event", { event, payload: { sessionId: "session-handoff", turnId, ...payload } });

  backend.setRunningTurn("session-handoff", turnId);
  await send("agentic://dialog-turn-started", { userInput: "Second prompt streaming live" });
  await app.waitFor("Second prompt streaming live");

  // TurnJumpRail already accounts for the live turn #2 so settling causes zero paddingLeft shift.
  await app.waitFor("turn-jump-rail");
  expect(app.shows("turn-jump-1")).toBe(true);
  expect(app.shows("turn-jump-2")).toBe(true);

  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: { event_type: "Started", tool_id: "tool-live-1", tool_name: "ExecCommand", params: { cmd: "cargo check" } },
  });
  await app.waitFor("label:explore-group-explore:tool:tool-live-1");
  expect(app.texts()).toContain("Thinking…");
  expect(app.texts()).not.toContain("Running");

  await send("agentic://tool-event", {
    roundId: "r1",
    toolEvent: {
      event_type: "Completed",
      tool_id: "tool-live-1",
      tool_name: "ExecCommand",
      result: { output: "ok", exit_code: 0 },
    },
  });
  await send("agentic://text-chunk", {
    roundId: "r2",
    text: "Unified live and settled answer line.",
  });
  await app.waitFor("Unified live and settled answer line.");

  // Expand the folded tool group while live; it must remain expanded after settle.
  await app.press("label:explore-group-explore:tool:tool-live-1");
  await app.waitFor("cargo check");

  const answerBefore = app.layout("Unified live and settled answer line.");
  const groupBefore = app.layout("label:explore-group-explore:tool:tool-live-1");
  expect(answerBefore).not.toBeNull();
  expect(groupBefore).not.toBeNull();

  // Persist turn #2 (same round order: r1 tool, r2 text) and settle atomically.
  turns.push({
    turnId,
    turnIndex: 1,
    status: "completed",
    userMessage: { content: "Second prompt streaming live", timestamp: 1763150005000 },
    modelRounds: [
      {
        id: "r1",
        toolItems: [
          {
            id: "tool-live-1",
            toolName: "ExecCommand",
            toolCall: { input: { cmd: "cargo check" } },
            toolResult: { result: { output: "ok", exit_code: 0 }, success: true },
          },
        ],
      },
      {
        id: "r2",
        textItems: [{ id: "t1", content: "Unified live and settled answer line." }],
      },
    ],
  });
  backend.setRunningTurn("session-handoff", null);
  await send("agentic://dialog-turn-completed", { success: true });
  await app.host.send("openbitfun.event", {
    event: "agentic://session-history-changed",
    payload: { sessionId: "session-handoff", settledTurnId: turnId },
  });
  await app.waitFor(`label:turn-footer-${turnId}`);

  // Answer text & expanded tool row stayed continuously rendered at identical x and y.
  expect(app.shows("Unified live and settled answer line.")).toBe(true);
  expect(app.shows("cargo check")).toBe(true);
  const answerAfter = app.layout("Unified live and settled answer line.");
  const groupAfter = app.layout("label:explore-group-explore:tool:tool-live-1");
  expect(answerAfter?.x).toBe(answerBefore?.x);
  expect(answerAfter?.y).toBe(answerBefore?.y);
  expect(groupAfter?.x).toBe(groupBefore?.x);
  expect(groupAfter?.y).toBe(groupBefore?.y);
});

test("navigating upward during active streaming detaches auto-follow without fighting and Latest re-engages", async () => {
  const turns = Array.from({ length: 14 }, (_, idx) => ({
    turnId: `hist-${idx + 1}`,
    turnIndex: idx,
    status: "completed",
    userMessage: { content: `History prompt number ${idx + 1}`, timestamp: 1763150000000 + idx * 1000 },
    modelRounds: [
      {
        id: `hr-${idx}`,
        textItems: [
          {
            id: `ht-${idx}`,
            content: `History reply ${idx + 1} with several lines of explanation.\n\nLine two of reply ${idx + 1}.\n\nLine three of reply ${idx + 1}.`,
          },
        ],
      },
    ],
  }));
  const backend = createBackend({
    sessions: [
      {
        sessionId: "session-scroll-detach",
        sessionName: "Scroll detach",
        lastUpdated: 1763150050000,
        messageCount: turns.length,
        agentType: "Standard",
      },
    ],
  });
  withTurns(backend, { "session-scroll-detach": turns });
  const app = await open("../App.tsx", { ...DESKTOP, host: { handlers: backend.handlers } });
  await openSession(app, "Scroll detach");
  await app.waitFor("History prompt number 14");

  const turnId = "live-scroll-turn";
  const send = (event: string, payload: Record<string, unknown> = {}) =>
    app.host.send("openbitfun.event", { event, payload: { sessionId: "session-scroll-detach", turnId, ...payload } });

  backend.setRunningTurn("session-scroll-detach", turnId);
  await send("agentic://dialog-turn-started", { userInput: "Stream a long explanation" });
  await send("agentic://text-chunk", { roundId: "r1", text: "Streaming start paragraph." });
  await app.waitFor("Streaming start paragraph.");

  // Jump up to history turn #1 while streaming is active.
  await app.waitFor("turn-jump-1");
  await app.press("turn-jump-1");
  await app.waitFor("History prompt number 1");
  await app.waitFor("Latest");

  // Stream more chunks: auto-follow must stay detached and NEVER yank the user back down.
  for (let i = 1; i <= 6; i += 1) {
    await send("agentic://text-chunk", {
      roundId: "r1",
      text: `\n\nAdditional streamed paragraph ${i} while reader inspects turn 1.`,
    });
  }
  expect(app.shows("Latest")).toBe(true);
  expect(app.shows("History prompt number 1")).toBe(true);

  // Pressing Latest re-locks follow and jumps straight to the newest streamed paragraph.
  await app.press("Latest");
  await app.waitFor("Additional streamed paragraph 6 while reader inspects turn 1.");
  await app.waitUntil(() => !app.shows("Latest"));
});
