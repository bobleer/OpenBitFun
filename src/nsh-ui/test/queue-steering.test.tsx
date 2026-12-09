import { expect, open, test } from "nsh/test";
import { createBackend, openSession } from "./support";

const desktop = { width: 1440, height: 900, platform: "macos" as const };
const queueCommand = "manage_dialog_queue";
const firstSession = "session-1";
const secondSession = "session-2";
const failureNotice = "This device did not promote that message";

type Request = {
  sessionId: string;
  action: string;
  queueEpoch?: string;
  expectedActiveTurnId?: string | null;
  turnId?: string;
};

function steeringBackend() {
  const backend = createBackend({ hostQueue: true });
  const invoke = backend.handlers["openbitfun.invoke"];
  const active = new Map<string, string>();
  const replies: { request: Request; error?: string }[] = [];
  backend.handlers["openbitfun.invoke"] = async args => {
    const call = args as { action?: string; request?: Request };
    if (call.action !== queueCommand || !call.request) return invoke(args);
    const { request } = call;
    const { sessionId } = request;
    const queueEpoch = `epoch-for-${sessionId}`;
    const activeTurnId = active.get(sessionId) ?? null;
    const list = { ...call, request: { ...request, action: "list" } };
    const response = await invoke(list) as {
      ok: true;
      value: { items: { turnId: string; status: string }[] };
    };
    const reply = { request, error: undefined as string | undefined };
    replies.push(reply);
    const snapshot = { ...response.value, queueEpoch, activeTurnId };
    if (request.action === "list") return { ...response, value: snapshot };
    if (request.action !== "promote") return invoke(args);
    if (request.queueEpoch !== queueEpoch) {
      reply.error = "queue_scope_expired: refresh the host queue; do not automatically resend";
    } else if (request.expectedActiveTurnId !== activeTurnId) {
      reply.error = "queue_conflict: active turn changed";
    }
    if (reply.error) return { ok: false, error: reply.error };
    return { ...response, value: { ...snapshot, items: snapshot.items.map(item =>
      item.turnId === request.turnId ? { ...item, status: "steering_pending" } : item,
    ) } };
  };
  return {
    backend,
    replies,
    run(sessionId: string, turnId: string) {
      backend.setRunningTurn(sessionId, turnId);
      active.set(sessionId, turnId);
    },
  };
}

type TestApp = Awaited<ReturnType<typeof open>>;

async function showRunning(app: TestApp, sessionId: string, turnId: string) {
  await app.host.send("openbitfun.event", {
    event: "agentic://dialog-turn-started",
    payload: { sessionId, turnId },
  });
}

async function queueMessage(app: TestApp, content: string) {
  await app.waitFor("Queue follow-up…");
  await app.type("composer", content);
  await app.press("Send");
  await app.waitFor(content);
}

test("Send now keeps the active session's epoch after a background queue refresh", async () => {
  const { backend, replies, run } = steeringBackend();
  const app = await open("../App.tsx", { ...desktop, host: { handlers: backend.handlers } });

  await openSession(app, "Terminal migration");
  run(secondSession, "b-running");
  await showRunning(app, secondSession, "b-running");
  await queueMessage(app, "B queued message");

  await openSession(app, "NSH skeleton");
  run(firstSession, "a-running");
  await showRunning(app, firstSession, "a-running");
  await queueMessage(app, "A queued message");
  await app.waitUntil(() => replies.at(-1)?.request.sessionId === firstSession &&
    replies.filter(reply => reply.request.sessionId === firstSession).length >= 2);

  run(secondSession, "b-next");
  await showRunning(app, secondSession, "b-next");
  await app.waitUntil(() => replies.at(-1)?.request.sessionId === secondSession);
  await app.press("label:queued-panel >> label:Send now");
  const promotion = replies.find(reply => reply.request.action === "promote");
  expect(promotion?.request.expectedActiveTurnId).toBe("a-running");
  expect(promotion?.request.queueEpoch).toBe("epoch-for-session-1");
  expect(promotion?.error).toBeUndefined();
  await app.waitFor("Steering");
  expect(app.shows(failureNotice)).toBe(false);
});

test("a successful Send now retry clears the earlier refusal", async () => {
  const { backend, replies, run } = steeringBackend();
  const app = await open("../App.tsx", { ...desktop, host: { handlers: backend.handlers } });
  await openSession(app, "NSH skeleton");
  run(firstSession, "a-running");
  await showRunning(app, firstSession, "a-running");
  await queueMessage(app, "A queued message");
  await app.waitUntil(() => replies.filter(reply => reply.request.sessionId === firstSession).length >= 2);
  run(firstSession, "a-next");
  await app.press("label:queued-panel >> label:Send now");
  await app.waitFor(failureNotice);
  await app.waitFor("A queued message");
  expect(replies.at(-1)).toMatchObject({
    request: { queueEpoch: "epoch-for-session-1", expectedActiveTurnId: "a-running" },
    error: "queue_conflict: active turn changed",
  });
  expect(app.shows("Steering")).toBe(false);

  await showRunning(app, firstSession, "a-next");
  await app.waitUntil(() => replies.at(-1)?.request.action === "list");
  await app.press("label:queued-panel >> label:Send now");
  await app.waitFor("Steering");
  expect(app.shows(failureNotice)).toBe(false);
  expect(app.enabled("label:queued-panel >> label:Send now")).toBe(false);
});
