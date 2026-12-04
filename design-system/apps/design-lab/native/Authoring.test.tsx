import { expect, open, test } from "nsh/test";
import systemTokens from "@openbitfun/design-tokens/tokens.json";
import themes from "@openbitfun/theme-openbitfun/theme-data.json";
import { messages } from "../src/i18n/messages";
import type { NativeLabBoot } from "../src/nativeLabContract";
import { mockToolCoverage } from "../src/preview/flowChatMockToolsData";

const text = messages["en-US"];
const tokens = Object.fromEntries(Object.entries({ ...systemTokens, ...themes.light }).map(([key, value]) => [key, String(value)]));

function boot(page: NativeLabBoot["page"], hash = "#" + page): NativeLabBoot {
  return { page, hash, url: "https://design.example/", state: {
    text, tokens, locale: "en-US", drafts: 0, appearance: { colorScheme: "light", contrast: "standard", density: "compact" },
  } };
}

test("Foundations opens chapter links and applies spacing controls", async () => {
  const app = await open("App.tsx", { width: 1440, height: 900, host: { handlers: { "lab.load": boot("foundations", "#foundations/space") } } });
  await app.waitFor("id:foundation-space");
  await app.press(`role:tab[${text["foundations.space.stack"]}]`);
  await app.waitFor("role:image[16px between the stacked elements, shown at actual size.]");
  await app.press(`role:switch[${text["foundations.space.guides"]}]`);
  await app.host.send("lab.route", "#foundations/accessibility");
  await app.press(`role:switch[${text["foundations.exampleControl"]}]`);
  expect(app.texts()).toContain(text["foundations.enabled"]);
});

test("Token workbench validates a draft before saving and resets only the selected token", async () => {
  const app = await open("App.tsx", { width: 1440, height: 960, host: { handlers: {
    "lab.load": boot("tokens"), "lab.tokens.status": true, "lab.tokens.update": null, "lab.tokens.download": null,
  } } });
  await app.type("id:token-search", "space.4");
  const input = "id:token-value";
  await app.type(input, "bad");
  await app.waitFor("text:Fix 1 invalid edits before saving.");
  await expect(app.press(`role:button[${text["tokens.saveSource"]}]`)).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.press(`role:button[${text["tokens.export"]}]`);
  expect(app.host.calls().find(call => call.name === "lab.tokens.download")?.data).toEqual({ drafts: { "system:compact:space.4": "16pxbad" } });
  await app.press(`role:button[${text["tokens.inspector.resetToken"]}]`);
  expect(app.host.calls().at(-1)).toEqual({ name: "lab.tokens.update", data: { drafts: {} } });
});

test("Brand gallery selects all motion exhibits and downloads the original asset", async () => {
  const app = await open("App.tsx", { width: 1440, height: 1000, reducedMotion: true, host: { handlers: {
    "lab.load": boot("brand", "#brand/motion"), "lab.brand.download": null,
  } } });
  for (const key of ["brandAssets.characterMotion", "brandAssets.breathe", "brandAssets.flow", "brandAssets.particles"] as const) {
    await app.press(`role:tab[${text[key]}]`);
  }
  await app.waitFor(`text:${text["brandAssets.voiceIdle"]}`);
  await app.press(`role:button[${text["brand.pause"]}]`);
  await app.waitFor(`role:button[${text["brand.play"]}]`);
  await app.press(`role:button[Download ${text["design.appIcon"]} (ICO)]`);
  expect(app.host.calls().at(-1)).toEqual({ name: "lab.brand.download", data: { filename: "openbitfun-app-icon.ico" } });
});

test("Patterns keeps every labelled panel available on a narrow viewport and restores settings", async () => {
  const app = await open("App.tsx", { width: 390, height: 960, host: { handlers: { "lab.load": boot("patterns") } } });
  await app.press(`role:switch[${text["patterns.settings.pointer"]}]`);
  for (const id of ["navigation", "search", "device", "provider", "toolbar", "menu", "settings"] as const) {
    const label = text[`patterns.${id}.title`];
    await app.press(`role:tab[${label}]`);
    await app.waitFor(`role:tabpanel[${label}]`);
  }
  await app.press(`role:tab[${text["patterns.menu.title"]}]`);
  await app.press(`role:button[${text["patterns.menu.open"]}]`);
  await app.press(`role:menuitem[${text["patterns.actions.openFiles"]}]`);
  expect(app.texts()).toContain(text["patterns.menu.lastAction"].replace("{action}", text["patterns.actions.openFiles"]));
});

test("Button workbench uses its loading state and exposes theme details", async () => {
  const app = await open("App.tsx", { width: 1440, height: 960, host: { handlers: { "lab.load": boot("components") } } });
  await app.press(`role:button[${text["design.configure"]}]`);
  await app.press(`role:switch[${text["detail.loading"]}]`);
  await expect(app.press(`role:button[${text["components.preview.session"]}]`)).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.press(`role:tab[${text["detail.inspector.styles"]}]`);
  await app.waitFor(`text:${text["detail.inspector.supportedStates"]}`);
});

test("Setup Wizard retains the name when returning to a step in the narrow layout", async () => {
  const app = await open("App.tsx", { width: 390, height: 960, host: { handlers: {
    "lab.load": boot("component", "#component/setupwizard"),
  } } });
  await app.waitFor("id:setup-wizard-surface");
  await app.type("id:setup-workflow-name", "Inspection");
  await app.press(`role:button[${text["setupWizard.next"]}]`);
  await app.waitFor("id:setup-workflow-rules");
  await app.press(`role:button[${text["setupWizard.back"]}]`);
  await app.waitFor("id:setup-workflow-name");
  expect(app.value("id:setup-workflow-name")).toBe("Inspection");
  await app.press(`role:button[${text["setupWizard.next"]}]`);
  await app.press(`role:button[${text["setupWizard.next"]}]`);
  await app.press(`role:button[${text["setupWizard.finish"]}]`);
  await app.waitFor(`text:${text["setupWizard.complete"]}`);
});

test("Conversation keeps queued follow-ups and the draft through stop and fullscreen", async () => {
  const app = await open("App.tsx", { width: 1440, height: 1000, host: { handlers: {
    "lab.load": boot("flow-chat-mock"), "lab.fullscreen": null,
  } } });
  await app.press(`role:tab[${text["flowChat.mock.variant.running"]}]`);
  const input = "id:conversation-preview-input";
  await app.type(input, "queued follow-up");
  await app.press(`role:button[${text["flowChat.mock.enqueue"]}]`);
  await app.waitFor("text:queued follow-up");
  await expect(app.press(`role:button[${text["flowChat.mock.sendQueued"]}]`)).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.type(input, "draft survives");
  await app.press(`role:button[${text["flowChat.mock.enterFullscreen"]}]`);
  await app.press(`role:button[${text["flowChat.mock.exitFullscreen"]}]`);
  await app.press(`role:button[${text["flowChat.mock.stop"]}]`);
  await app.press(`role:button[${text["flowChat.mock.sendQueued"]}]`);
  await app.press(`role:button[${text["flowChat.mock.send"]}]`);
  await app.waitFor("text:draft survives");
  await app.waitFor(`text:${text["flowChat.mock.localReply"]}`);
});

test("Conversation respects the diagnosis-only branch and derives the catalogue from binding coverage", async () => {
  const app = await open("App.tsx", { width: 390, height: 960, host: { handlers: { "lab.load": boot("flow-chat-mock") } } });
  await app.press(`role:tab[${text["flowChat.mock.variant.question"]}]`);
  await app.press(`role:radio[${text["flowChat.mock.inspect"]}]`);
  await app.press(`role:button[${text["flowChat.mock.confirm"]}]`);
  await app.waitFor(`text:${text["flowChat.mock.result.analysis"]}`);
  expect(app.texts()).not.toContain("src/pages/LoginPage.test.tsx");
  const count = mockToolCoverage.length;
  await app.press(`role:tab[${text["flowChat.mock.allTools"].replace("{count}", String(count))}]`);
  await app.waitFor(`text:${count} of ${count} standard tool bindings`);
});

test("Conversation applies the chosen fix and replays the same references", async () => {
  const app = await open("App.tsx", { width: 1440, height: 1000, host: { handlers: { "lab.load": boot("flow-chat-mock") } } });
  const next = `role:button[${text["flowChat.scenario.next"]}]`;
  const thinking = `role:button[${text["flowChat.scenario.thinking"]}]`;
  await app.press(`role:tab[${text["flowChat.mock.variant.question"]}]`);
  await expect(app.press(next)).rejects.toMatchObject({ code: "ERR_NSH_TEST_DISABLED" });
  await app.press(`role:radio[${text["flowChat.mock.frontend"]}]`);
  await app.press(`role:button[${text["flowChat.mock.confirm"]}]`);
  await app.waitFor(`text:${text["flowChat.mock.applied"]}`);
  expect(app.texts()).toContain("src/pages/LoginPage.test.tsx");
  await app.press(`role:button[${text["flowChat.scenario.reset"]}]`);
  await app.waitFor(`text:${text["flowChat.mock.reasoning"]}`);
  await app.press(thinking);
  await app.press(next);
  expect(app.texts()).not.toContain(text["flowChat.mock.reasoning"]);
  await app.press(`role:button[${text["flowChat.scenario.reset"]}]`);
  await app.waitFor(`text:${text["flowChat.mock.reasoning"]}`);
});

test("Conversation handles external fullscreen exit and clears unfinished state on scenario change", async () => {
  const app = await open("App.tsx", { width: 1440, height: 1000, host: { handlers: {
    "lab.load": boot("flow-chat-mock"), "lab.fullscreen": null,
  } } });
  const enter = `role:button[${text["flowChat.mock.enterFullscreen"]}]`;
  const exit = `role:button[${text["flowChat.mock.exitFullscreen"]}]`;
  const input = "id:conversation-preview-input";
  await app.press(`role:tab[${text["flowChat.mock.variant.running"]}]`);
  await app.type(input, "queued and removed");
  await app.press(`role:button[${text["flowChat.mock.enqueue"]}]`);
  await app.press(`role:button[${text["flowChat.mock.deleteQueued"]}]`);
  expect(app.texts()).not.toContain("queued and removed");
  await app.type(input, "unfinished draft");
  await app.press(enter);
  await app.waitFor(exit);
  await app.host.send("lab.exit-fullscreen", null);
  await app.waitFor(enter);
  await app.press(`role:tab[${text["flowChat.mock.variant.error"]}]`);
  expect(app.texts()).not.toContain("unfinished draft");
  await app.press(enter);
  await app.host.send("lab.route", "#foundations");
  expect(app.host.calls().filter(call => call.name === "lab.fullscreen").at(-1)?.data).toEqual({ fullscreen: false });
});
