import { effect, Scroll, Text, View, type JSX } from "nsh";
import { UiTheme } from "../../../../design-system/packages/nsh-ui/src/appearance";
import { CharacterArt } from "../../../../design-system/packages/nsh-ui/src/brandArtwork";
import { Card } from "../../../../design-system/packages/nsh-ui/src/content";
import { NavigationItem } from "../../../../design-system/packages/nsh-ui/src/navigation";
import { openCreateBotBuilder } from "../agentsCatalogStore";
import { openNewAssistantModal } from "../assistantStore";
import { formatCount, formatTokens } from "../format";
import { homeUsageActivity, loadAccountActivity, overviewLoading, overviewResourceCounts,
  overviewUsageMetrics, usageActivityNote, usageSummary } from "../homeStore";
import { tr } from "../i18n";
import { skillsTab } from "../skillsCatalogStore";
import { deviceContext, navigateScene } from "../state";
import { componentAppearance, layout, palette, space, textSize, textStyle } from "../theme";
import { FloatingNotice } from "../ui/overlays";
import { Button } from "../ui/primitives";
import { CaptionDragStrip } from "../ui/titleBar";
import { UsageCalendar } from "../ui/UsageCalendar";

function OverviewSection(props: { title: string; actions?: JSX.Element; children: JSX.Element }) {
  return <View style={{ gap: space.xl, minWidth: 0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: space.sm }}>
      <Text role="header" style={textStyle("sectionTitle")}>{props.title}</Text>
      {props.actions}
    </View>
    {props.children}
  </View>;
}

function OverviewResource(props: {
  testID?: string; label: string; description: string; count?: number | null; divider?: boolean; onPress: () => void;
}) {
  const count = () => props.count == null ? "" : formatCount(props.count) || "0";
  return <NavigationItem label={props.label} testID={props.testID} onPress={props.onPress}
    style={{ flex: 1, minWidth: 148, alignItems: "stretch", height: 112, paddingLeft: space.lg, paddingRight: space.lg }}>
    <View style={{ minWidth: 0, flex: 1, height: "100%", paddingTop: space.lg, gap: space.sm,
      borderLeftWidth: props.divider ? 1 : 0, borderColor: palette().borderSubtle,
      paddingLeft: props.divider ? space.lg : 0 }}>
      <Text style={{ ...textStyle("label"), fontWeight: "600" }}>{props.label}</Text>
      <If when={count()}>{value => <Text style={textStyle("pageTitle", { tabular: true })}>{value()}</Text>}</If>
      <Text style={textStyle("caption")}>{props.description}</Text>
    </View>
  </NavigationItem>;
}

function OverviewUsage() {
  const usage = () => usageSummary();
  const metrics = () => overviewUsageMetrics();
  const days = (count: number) => tr("overview.days", { count: formatCount(count) || "0" });
  const items = () => [
    { label: tr("overview.totalTokens"), value: usage() ? formatTokens(usage()!.totalTokens) || "0" : "—" },
    { label: tr("overview.peakTokens"), value: homeUsageActivity() ? formatTokens(metrics().peakTokens) || "0" : "—" },
    { label: tr("overview.longestTask"), value: "—" },
    { label: tr("overview.longestStreak"), value: homeUsageActivity() ? days(metrics().longestStreak) : "—" },
    { label: tr("overview.currentStreak"), value: homeUsageActivity() ? days(metrics().currentStreak) : "—" },
  ];
  return <View role="group" accessibilityLabel={tr("overview.usage")} style={{
    flexDirection: "row", flexWrap: "wrap", minHeight: 88, borderRadius: layout.canvasRadius, borderWidth: 1,
    borderColor: palette().borderSubtle, alignItems: "center", paddingVertical: space.lg,
  }}>
    <Each of={items()} key={item => item.label}>{(item, index) =>
      <View style={{ minWidth: 96, flex: 1, alignItems: "center", paddingHorizontal: space.sm, gap: space.sm,
        borderLeftWidth: index() === 0 ? 0 : 1, borderColor: palette().borderSubtle }}>
        <Text style={textStyle("body", { tabular: true })}>{overviewLoading() ? "…" : item().value}</Text>
        <Text style={{ ...textStyle("caption"), textAlign: "center", numberOfLines: 2 }}>{item().label}</Text>
      </View>
    }</Each>
  </View>;
}

/** Desktop Home assembles its entry points and the selected runtime's overview. */
export function OverviewScene() {
  effect(() => {
    const target = deviceContext() || undefined;
    void loadAccountActivity(true, target);
  });
  const openSkills = (tab: "installed" | "marketplace") => navigateScene("skills", () => skillsTab.set(tab));

  return <UiTheme.Provider value={componentAppearance()}>
    <View testID="personal-overview" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      <CaptionDragStrip />
      <Scroll smoothWheel style={{ flex: 1, minHeight: 0 }}>
        <View style={{ width: "100%", maxWidth: layout.conversationWidth + space.x3l * 2,
          alignSelf: "center", paddingHorizontal: space.x3l, paddingBottom: space.x3l, gap: space.x5l }}>
          <View style={{ minHeight: 212, alignItems: "center", justifyContent: "center", gap: space.lg, paddingTop: space.md }}>
            <CharacterArt id="robot-04" size={136} />
            <Text role="header" style={{ ...textStyle("pageTitle"), fontSize: textSize(20), textAlign: "center" }}>{tr("overview.greeting")}</Text>
          </View>
          <OverviewUsage />
          <OverviewSection title={tr("nav.agents")} actions={<View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            <Button label={tr("agents.newAgent")} leadingIcon="plus" size="sm" variant="ghost"
              onPress={() => navigateScene("agents", () => openCreateBotBuilder("mode"))} />
            <Button label={tr("assistants.newAssistant")} leadingIcon="plus" size="sm" variant="ghost"
              onPress={() => navigateScene("assistants", openNewAssistantModal)} />
          </View>}>
            <Card appearance="subtle" padding={space.md} style={{
              flexDirection: "row", flexWrap: "wrap", gap: space.sm, borderRadius: layout.canvasRadius, borderWidth: 0,
            }}>
              <OverviewResource testID="overview-agents" label={tr("nav.agents")} description={tr("overview.agents")}
                onPress={() => navigateScene("agents")} />
              <OverviewResource divider label={tr("nav.assistants")} description={tr("overview.assistants")}
                count={overviewResourceCounts()?.assistants} onPress={() => navigateScene("assistants")} />
            </Card>
          </OverviewSection>
          <OverviewSection title={tr("overview.apps")}>
            <Card appearance="subtle" padding={space.md}>
              <OverviewResource label={tr("overview.apps")} description={overviewResourceCounts()?.runningSpaces == null
                ? tr("overview.manageApps") : tr("overview.runningApps", { count: formatCount(overviewResourceCounts()!.runningSpaces!) || "0" })}
                count={overviewResourceCounts()?.spaces} onPress={() => navigateScene("spaces")} />
            </Card>
          </OverviewSection>
          <OverviewSection title={tr("nav.skills")}>
            <Card appearance="subtle" padding={space.md} style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
              <OverviewResource label={tr("overview.installedSkills")} description={tr("overview.manageSkills")}
                count={overviewResourceCounts()?.skills} onPress={() => openSkills("installed")} />
              <OverviewResource label={tr("overview.discoverSkills")} description={tr("overview.browseSkills")}
                onPress={() => openSkills("marketplace")} />
            </Card>
          </OverviewSection>
          <OverviewSection title={tr("overview.activity")} actions={
            <Button label={tr("settings.page.activity")} size="sm" variant="ghost"
              onPress={() => navigateScene("settings", () => void import("./SettingsScene").then(mod => mod.requestSettingsPage("activity")))} />
          }>
            <If when={homeUsageActivity()} else={
              <If when={usageActivityNote()}>{note => <FloatingNotice tone="warning" message={note()} />}</If>
            }>
              {activity => <Card appearance="subtle" padding={space.lg}>
                <UsageCalendar activity={activity()} label="overview-activity-heatmap" />
              </Card>}
            </If>
          </OverviewSection>
        </View>
      </Scroll>
    </View>
  </UiTheme.Provider>;
}
