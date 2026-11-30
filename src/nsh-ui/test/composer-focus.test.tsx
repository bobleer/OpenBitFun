import { expect, open, test } from "nsh/test";
import { clearComposer, composerValue, openSession } from "./support";

test("skill selection and deletion keep the same keyboard target", async () => {
  const app = await open("./fixtures/composerApp.tsx", { width: 1440, height: 900, platform: "macos" });
  await openSession(app, "NSH skeleton");
  await app.type("composer", "/");
  for (const method of ["pointer", "keyboard"]) {
    await app.waitFor("slash-skill-probe");
    if (method === "pointer") await app.press("slash-skill-probe");
    else {
      await app.keyboard.press("up");
      expect(app.accessibility("slash-skill-probe")?.selected).toBe(true);
      await app.keyboard.press("enter");
    }
    await app.waitFor("composer-prompt-reference-skill-probe");
    // No selector between actions: typing must use the current first responder.
    await app.keyboard.press("x");
    expect(composerValue(app)).toBe("[$probe] x");
    await app.keyboard.press("mod+a");
    await app.keyboard.press("backspace");
    await app.waitFor("composer-prompt-reference-skill-probe", { state: "gone" });
    await app.keyboard.press("/");
    await app.waitFor("slash-command-compact");
    await app.keyboard.press("down");
    expect(app.accessibility("slash-command-init")?.selected).toBe(true);
    await app.keyboard.press("backspace");
    await app.waitFor("slash-command-compact", { state: "gone" });
    await app.keyboard.press("/");
  }
  await app.keyboard.press("escape");
  await app.waitFor("slash-command-compact", { state: "gone" });
});

test("switching sessions isolates undo and closing a split releases the editor keyboard", async () => {
  const app = await open("./fixtures/composerApp.tsx", { width: 1440, height: 900, platform: "macos" });
  await openSession(app, "NSH skeleton");
  await app.type("composer", "private draft");
  await openSession(app, "Terminal migration");
  await app.type("composer", "x");
  await app.keyboard.press("mod+z");
  expect(composerValue(app)).toBe("");
  await app.keyboard.press("mod+z");
  expect(composerValue(app)).toBe("");
  await openSession(app, "NSH skeleton");
  expect(composerValue(app)).toBe("private draft");

  await app.press("thread-actions-trigger");
  await app.press("session-split-open");
  await app.type("secondary-composer", "/probe");
  await app.waitFor("secondary-slash-skill-probe");
  await app.keyboard.press("enter");
  await app.waitFor("secondary-composer-prompt-reference-skill-probe");
  await app.press("session-pane-close-1");
  await app.waitFor("secondary-composer", { state: "gone" });
  await app.type("composer", "x");
  await app.keyboard.press("backspace");
  expect(composerValue(app)).toBe("private draft");
  await app.keyboard.press("enter");
  await app.waitUntil(() => composerValue(app) === "");
});

test("typed skill tokens become editable atoms and a picked skill can be undone", async () => {
  const app = await open("./fixtures/composerApp.tsx", { width: 1440, height: 900, platform: "macos" });
  await openSession(app, "NSH skeleton");
  await app.type("composer", "查😀 [$probe]");
  await app.waitFor("composer-prompt-reference-skill-probe");
  await app.keyboard.press("backspace");
  expect(composerValue(app)).toBe("查😀 ");
  await clearComposer(app);
  await app.type("composer", "/pr");
  await app.waitFor("slash-skill-probe");
  await app.press("slash-skill-probe");
  await app.waitFor("composer-prompt-reference-skill-probe");
  await app.keyboard.press("mod+z");
  expect(composerValue(app)).toBe("/pr");
});

test("unmounting a focused editor releases editing keys to an ordinary input", async () => {
  const app = await open("./fixtures/editorUnmount.tsx", { width: 800, height: 600, platform: "macos" });
  await app.waitFor("edit");
  await app.type("edit", "done");
  await app.waitFor("done");
  await app.keyboard.press("enter");
  await app.waitFor("edit", { state: "gone" });
  await app.type("next-field", "ab");
  await app.keyboard.press("backspace");
  expect(app.value("next-field")).toBe("a");
  await app.keyboard.press("enter");
  await app.waitFor("Submitted ordinary input");
});
