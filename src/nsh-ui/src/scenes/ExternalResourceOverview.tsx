import { computed, signal, Text, View, type JSX } from "nsh";
import { tr, type MessageKey } from "../i18n";
import { designControlColors, layout, palette, space, textStyle } from "../theme";
import { Icon, type IconName } from "../ui/icons";
import { Badge, ConfigFormCompactContext, ConfigSection, configInlineRowStyle, configRowInset, focusRingStyle } from "../ui/primitives";

const categories = {
  account: { label: "settings.externalImports.catalog.account", icon: "key" },
  preferences: { label: "settings.externalImports.catalog.preferences", icon: "sliders" },
  command: { label: "settings.externalImports.catalog.commands", icon: "command" },
  tool: { label: "settings.externalImports.catalog.tools", icon: "wrench" },
  subagent: { label: "settings.externalImports.catalog.subagents", icon: "bot" },
  skills: { label: "settings.externalImports.catalog.skills", icon: "notes" },
  mcp: { label: "settings.externalImports.catalog.mcp", icon: "server" },
  hooks: { label: "settings.externalImports.catalog.hooks", icon: "network" },
  instruction: { label: "settings.externalImports.catalog.instructions", icon: "file-text" },
  memory: { label: "settings.externalImports.catalog.memory", icon: "database" },
  plugin: { label: "settings.externalImports.catalog.plugins", icon: "shapes" },
  pets: { label: "settings.externalImports.catalog.pets", icon: "sparkles" },
} as const satisfies Record<string, { label: MessageKey; icon: IconName }>;

export type ExternalResourceCategory = keyof typeof categories;
export type ExternalResourceDetail = Exclude<ExternalResourceCategory, "account" | "preferences" | "memory" | "plugin">;
export type ExternalResourceStatus = { state: "ready"; count: number } | { state: "loading" | "failed" | "unsupported" };

/** Search only the text projected into the resource list. Reviewed candidates stay host-owned. */
export function matchesExternalResource(query: string, ...labels: Array<string | undefined>): boolean {
  return !query || labels.some(label => label?.toLowerCase().includes(query));
}

export function resourceSelection(visibleIds: () => string[]) {
  const selected = signal(new Set<string>());
  const visibleSelected = computed(() => visibleIds().filter(id => selected().has(id)));
  function update(ids: string[], checked: boolean) {
    selected.update(current => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  return { selected, visibleSelected, update };
}

export function externalResourceCategoryLabel(kind: ExternalResourceCategory): string {
  return tr(categories[kind].label);
}

function applicableCategories(ecosystemId: string, hasTools: boolean): ExternalResourceCategory[] {
  if (ecosystemId === "cursor") return ["skills"];
  return (Object.keys(categories) as ExternalResourceCategory[]).filter(kind =>
    (kind !== "pets" || ecosystemId === "codex") &&
    (kind !== "tool" || hasTools || !["claude-code", "codex", "zcode"].includes(ecosystemId)));
}

export function ExternalResourceOverview(props: {
  ecosystemId: string;
  locked: boolean;
  accountExpanded: boolean;
  accountContent?: JSX.Element;
  status: (kind: ExternalResourceCategory) => string | null;
  onOpen: (kind: ExternalResourceCategory) => void;
}) {
  const compact = ConfigFormCompactContext();
  const rows = () => applicableCategories(props.ecosystemId, props.status("tool") !== null)
    .sort((left, right) => Number(props.status(right) !== null) - Number(props.status(left) !== null));
  return <ConfigSection title="" flush>
    <View testID="external-import-resource-overview">
      <View style={{ ...configInlineRowStyle, gap: space.lg, paddingHorizontal: configRowInset(compact()), paddingVertical: space.md }}>
        <Text style={{ ...textStyle("caption", { color: palette().textSecondary }), flex: 1 }}>
          {tr("settings.externalImports.catalog.content")}
        </Text>
        <Text style={textStyle("caption", { color: palette().textSecondary })}>
          {tr("settings.externalImports.catalog.supportStatus")}
        </Text>
        <View style={{ width: space.lg }} />
      </View>
      <Each of={rows()} key={kind => kind}>{row => {
        const kind = row();
        const status = () => props.status(kind);
        const supported = () => status() !== null;
        const color = () => supported() ? palette().text : (designControlColors()?.contentDisabled ?? palette().textMuted);
        const accountRow = kind === "account";
        return <><View role={supported() ? "button" : "group"} testID={"external-import-options-" + kind}
          accessibilityLabel={externalResourceCategoryLabel(kind)}
          accessibilityState={supported() ? { disabled: props.locked, expanded: accountRow ? props.accountExpanded : undefined } : undefined}
          disabled={props.locked || !supported()}
          onPress={() => { if (supported() && !props.locked) props.onOpen(kind); }}
          style={{
            ...configInlineRowStyle, minHeight: layout.settingsRowMinHeight, gap: space.lg,
            paddingHorizontal: configRowInset(compact()), paddingVertical: space.lg,
            borderTopWidth: 1, borderColor: palette().borderSubtle,
            cursor: supported() && !props.locked ? "pointer" : undefined,
          }}
          hoverStyle={supported() && !props.locked ? { backgroundColor: designControlColors()?.configRowHover ?? palette().surfaceSubtle } : undefined}
          focusVisibleStyle={supported() ? { ...focusRingStyle(), outlineOffset: -1 } : undefined}>
          <View style={{ ...configInlineRowStyle, gap: space.md, flex: 1, minWidth: 0 }}>
            <Icon name={categories[kind].icon} size={16} color={color()} />
            <Text style={{ ...textStyle("body", { color: color() }), flex: 1, minWidth: 0 }}>
              {externalResourceCategoryLabel(kind)}
            </Text>
          </View>
          <If when={status()} else={
            <Text style={textStyle("caption", { color: color() })}>{tr("settings.externalImports.catalog.unsupported")}</Text>
          }>
            {status => <Badge label={status()} size="sm" />}
          </If>
          <View style={{ ...configInlineRowStyle, width: space.lg, justifyContent: "center" }}>
            <If when={supported()}><Icon name={accountRow && props.accountExpanded ? "chevron-down" : "chevron-right"} size={14} color={palette().textSecondary} /></If>
          </View>
        </View>
        {accountRow ? props.accountContent : null}</>;
      }}</Each>
    </View>
  </ConfigSection>;
}
