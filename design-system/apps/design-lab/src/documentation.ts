import type { MessageKey } from "./i18n/messages";

export const guideSteps = [
  { icon: "layers", title: "gettingStarted.stepContractTitle", description: "gettingStarted.stepContractDescription" },
  { icon: "palette", title: "gettingStarted.stepThemeTitle", description: "gettingStarted.stepThemeDescription" },
  { icon: "blocks", title: "gettingStarted.stepComponentTitle", description: "gettingStarted.stepComponentDescription" },
] as const satisfies readonly { icon: string; title: MessageKey; description: MessageKey }[];

export const guideSnippet = `import "@openbitfun/theme-openbitfun/default.css";
import "@openbitfun/ui/styles.css";
import { Button, ThemeRoot } from "@openbitfun/ui";

export function App() {
  return (
    <ThemeRoot colorScheme="light" density="compact">
      <Button variant="primary">Continue</Button>
    </ThemeRoot>
  );
}`;

const repository = "https://github.com/GCWing/OpenBitFun/blob/main/design-system";

export const resources = ([
  { icon: "book", path: "README.md", title: "resources.designSystemTitle", description: "resources.designSystemDescription" },
  { icon: "blocks", path: "packages/ui/README.md", title: "resources.uiTitle", description: "resources.uiDescription" },
  { icon: "code", path: "packages/design-tokens/README.md", title: "resources.tokensTitle", description: "resources.tokensDescription" },
  { icon: "palette", path: "packages/theme-openbitfun/README.md", title: "resources.themeTitle", description: "resources.themeDescription" },
  { icon: "shield", path: "docs/release-policy.md", title: "resources.releaseTitle", description: "resources.releaseDescription" },
  { icon: "file", path: "AGENTS.md", title: "resources.contributorTitle", description: "resources.contributorDescription" },
] as const satisfies readonly { icon: string; path: string; title: MessageKey; description: MessageKey }[])
  .map(({ path, ...resource }) => ({ ...resource, href: `${repository}/${path}` }));
