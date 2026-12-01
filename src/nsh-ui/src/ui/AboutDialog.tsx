import { openUrl, signal, Text, View } from "nsh";
import { controllerAppVersion, invokeCommand } from "../bridge";
import { localizeHostError, tr } from "../i18n";
import { compactLayout, controlHeight, palette, space, textStyle } from "../theme";
import { ModalDialog, pushToast, type DropdownMenuItem } from "./overlays";
import { Button, IconButton, SkeletonBlock } from "./primitives";
import { OpenBitFunLogoMark } from "./studio";

export const GITHUB_REPOSITORY_URL = "https://github.com/GCWing/OpenBitFun";
const RELEASE_NOTES_URL = `${GITHUB_REPOSITORY_URL}/releases`;
const LICENSES_URL = `${GITHUB_REPOSITORY_URL}/blob/main/LICENSE`;

// The desktop artwork column follows the 192 pt composition of the 1.x About dialog.
const ARTWORK_COLUMN_WIDTH = 192;
const MARK_SIZE = 160;

interface AboutDialogProps {
  updateAction?: Pick<DropdownMenuItem, "label" | "disabled" | "onSelect">;
}

interface AboutFacts {
  version: string;
  platform: string;
}

export const aboutOpen = signal(false);
const aboutFacts = signal<AboutFacts | null>(null);
const aboutLoading = signal(false);
const aboutError = signal("");

function formatAboutError(raw: string): string {
  const lower = raw.toLowerCase();
  if (
    lower.includes("development host has no fixture") ||
    lower.includes("not implemented") ||
    lower.includes("unknown command")
  ) {
    return tr("error.unsupported");
  }
  return tr("shell.about.readFailed", { error: localizeHostError(raw) });
}

function formatPlatformName(raw?: string): string {
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (lower === "macos" || lower === "darwin") return "macOS";
  if (lower === "windows" || lower === "win32") return "Windows";
  if (lower === "linux") return "Linux";
  return raw;
}

async function loadAboutFacts(): Promise<void> {
  aboutError.set("");
  aboutLoading.set(true);
  try {
    const [nativeVersion, system] = await Promise.all([
      controllerAppVersion(),
      invokeCommand<{ platform?: string; arch?: string }>(
        "get_system_info",
        {},
      ).catch(() => null),
    ]);
    const version = nativeVersion ?? (await invokeCommand<string>("get_app_version", {}));
    aboutFacts.set({
      version: typeof version === "string" ? version : "",
      platform: [formatPlatformName(system?.platform), system?.arch].filter(Boolean).join(" · "),
    });
  } catch (error) {
    aboutFacts.set(null);
    aboutError.set(error instanceof Error ? error.message : String(error));
  } finally {
    aboutLoading.set(false);
  }
}

export function openAboutDialog(): void {
  aboutOpen.set(true);
  void loadAboutFacts();
}

function openLink(url: string): void {
  void openUrl(url).catch(() => pushToast(tr("shell.about.openFailed"), "error"));
}

function AboutFactsPanel(props: AboutDialogProps) {
  return (
    <View style={{ marginTop: space.xl, gap: space.xs }}>
      <View style={{ flexDirection: "row", alignItems: "center", minHeight: controlHeight.sm, gap: space.md }}>
        <Text style={{ ...textStyle("label", { color: palette().textSecondary }), minWidth: space.x6l }}>
          {tr("about.version")}
        </Text>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm }}>
          <If
            when={aboutLoading() && !aboutFacts()}
            else={
              <Text style={{ ...textStyle("body", { tabular: true }), flexShrink: 1, userSelect: "text" }}>
                {aboutFacts()?.version || tr("shell.about.notAvailable")}
              </Text>
            }
          >
            <SkeletonBlock width={space.x5l} height={space.md} />
          </If>
          <If when={props.updateAction}>
            {action => (
              <Button
                testID="about-update-action"
                label={action().label}
                accessibilityLabel={action().label}
                loading={action().disabled}
                variant="ghost"
                size="sm"
                style={{ paddingHorizontal: space.sm }}
                onPress={() => action().onSelect?.()}
              />
            )}
          </If>
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", minHeight: controlHeight.sm, gap: space.md }}>
        <Text style={{ ...textStyle("label", { color: palette().textSecondary }), minWidth: space.x6l }}>
          {tr("shell.about.platform")}
        </Text>
        <Text style={{ ...textStyle("body"), flex: 1, minWidth: 0, userSelect: "text" }}>
          {aboutFacts()?.platform || tr("shell.about.notAvailable")}
        </Text>
      </View>
      <If when={aboutError()}>
        {message => (
          <Text style={{ ...textStyle("caption", { color: palette().danger }), marginTop: space.sm }}>
            {formatAboutError(message())}
          </Text>
        )}
      </If>
    </View>
  );
}

export function AboutDialog(props: AboutDialogProps) {
  const closeDialog = () => aboutOpen.set(false);

  return (
    <ModalDialog open={aboutOpen()} size="lg" accessibilityLabel={tr("shell.about.title")} onClose={closeDialog}>
      <View style={{ position: "relative", width: "100%", paddingHorizontal: compactLayout() ? 0 : space.sm }}>
        <IconButton
          icon="close"
          size="sm"
          tooltip={tr("common.close")}
          accessibilityLabel={tr("common.close")}
          testID="about-close"
          style={{ position: "absolute", top: -space.sm, right: -space.sm, zIndex: 1 }}
          onPress={closeDialog}
        />
        <View style={{
          flexDirection: compactLayout() ? "column" : "row",
          alignItems: compactLayout() ? "stretch" : "center",
          gap: compactLayout() ? space.xl : space.x4l,
          paddingTop: compactLayout() ? space.xs : space.lg,
          paddingBottom: compactLayout() ? space.xl : space.x3l,
        }}>
          <View style={{
            width: compactLayout() ? undefined : ARTWORK_COLUMN_WIDTH,
            flexShrink: 0,
            flexDirection: compactLayout() ? "row" : "column",
            alignItems: "center",
            gap: compactLayout() ? space.lg : space.xl,
          }}>
            <OpenBitFunLogoMark size={compactLayout() ? space.x6l : MARK_SIZE} color={palette().text} />
            <Text style={{
              ...textStyle("micro", { color: palette().textSecondary, uppercase: true }),
              textAlign: compactLayout() ? "left" : "center",
            }}>
              {tr("about.brandStatement")}
            </Text>
          </View>
          <View style={{ flex: compactLayout() ? undefined : 1, minWidth: 0 }}>
            <Text style={{ ...textStyle("display"), paddingRight: compactLayout() ? 0 : space.xxl }}>
              {tr("product.name")}
            </Text>
            <Text style={{ ...textStyle("smallBody", { color: palette().textSecondary }), marginTop: space.xs }}>
              {tr("about.tagline")}
            </Text>
            <AboutFactsPanel updateAction={props.updateAction} />
          </View>
        </View>
        <View style={{
          borderTopWidth: 1,
          borderColor: palette().borderSubtle,
          paddingTop: space.lg,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: space.sm,
        }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: space.sm }}>
            <Button
              label={tr("about.releaseNotes")}
              variant="ghost"
              size="sm"
              trailingIcon="external-link"
              style={{ paddingHorizontal: space.xs }}
              testID="about-release-notes"
              accessibilityLabel={tr("about.releaseNotes")}
              onPress={() => openLink(RELEASE_NOTES_URL)}
            />
            <Button
              label={tr("about.licenses")}
              variant="ghost"
              size="sm"
              trailingIcon="external-link"
              style={{ paddingHorizontal: space.xs }}
              testID="about-licenses"
              accessibilityLabel={tr("about.licenses")}
              onPress={() => openLink(LICENSES_URL)}
            />
          </View>
          <Button
            label={tr("about.github")}
            variant="outline"
            size="sm"
            leadingIcon="star"
            accessibilityLabel={tr("about.github")}
            onPress={() => openLink(GITHUB_REPOSITORY_URL)}
          />
        </View>
      </View>
    </ModalDialog>
  );
}
