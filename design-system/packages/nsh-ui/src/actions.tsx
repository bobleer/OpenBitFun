import { View, type JSX, type StyleProp, type ViewStyle } from "nsh";
import { Button as NativeButton } from "nsh/base";
import { focusPaint, sizeToken, space, TextLabel, textRecipe, token, useAppearance, type Tone } from "./appearance";
import { Button, type ButtonSize, type ButtonVariant } from "./controls";
import { RollingText } from "./content";

interface ActionProps {
  label: string;
  leading?: JSX.Element;
  endContent?: JSX.Element;
  actions?: JSX.Element;
  onPress: () => void;
  disabled?: boolean;
  selected?: boolean;
  tone?: "neutral" | "danger";
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function ActionItem(props: ActionProps & { children?: JSX.Element; shortcut?: JSX.Element }) {
  const hover = () => token(props.tone === "danger" ? "color.status.danger.surface" : "color.action.neutral.surfaceHover");
  return <View style={[{ flexDirection: "row", alignItems: "center", minWidth: 0,
    minHeight: sizeToken("control.height.sm"), gap: space(1), paddingHorizontal: space(2),
    borderRadius: sizeToken("radius.base"), opacity: props.disabled ? 0.5 : 1,
    backgroundColor: props.selected ? token("color.selection.surface") : "transparent" }, props.style]}
    hoverStyle={props.disabled ? undefined : { backgroundColor: hover() }}>
    <NativeButton testID={props.testID} accessibilityLabel={props.label} selected={props.selected} disabled={props.disabled}
      onPress={props.onPress} focusVisibleStyle={focusPaint(-2)} activeStyle={{ backgroundColor: hover() }}
      style={{ flex: 1, alignSelf: "stretch", flexDirection: "row", alignItems: "center", minWidth: 0, gap: space(2), cursor: "pointer" }}>
      {props.leading}
      <View style={{ flex: 1, minWidth: 0 }}><If when={props.children != null} else={<TextLabel
        tone={props.tone === "danger" ? "danger" : undefined} size={sizeToken("type.label.md.fontSize")}
        style={{ numberOfLines: 1, textOverflow: "ellipsis", userSelect: "none" }}>{props.label}</TextLabel>}>
        {props.children}
      </If></View>
      {props.shortcut}{props.endContent}
    </NativeButton>
    {props.actions}
  </View>;
}

export function ActionCard(props: ActionProps & { title?: string; description?: string; size?: "sm" | "md" }) {
  const metric = (name: string) => sizeToken(`control.actionCard.${name}`);
  return <View style={[{ alignSelf: "stretch", minWidth: 0, flexDirection: "row", alignItems: "center",
    minHeight: metric(`${props.size ?? "md"}MinBlockSize`), borderRadius: metric("radius"), borderWidth: 1,
    borderColor: props.selected ? token("color.border.default") : "transparent",
    backgroundColor: token(props.selected ? "color.selection.surface" : "color.actionCard.background"), opacity: props.disabled ? 0.5 : 1,
  }, props.style]} hoverStyle={props.disabled ? undefined : { backgroundColor: token("color.action.neutral.surfaceHover"), borderColor: token("color.border.default") }}>
    <NativeButton testID={props.testID} accessibilityLabel={props.label} selected={props.selected} disabled={props.disabled}
      onPress={props.onPress} focusVisibleStyle={focusPaint(-1)} activeStyle={{ backgroundColor: token("color.action.neutral.surfacePressed") }}
      style={{ flex: 1, minWidth: 0, alignSelf: "stretch", borderRadius: metric("radius"), flexDirection: "row", alignItems: "center",
        gap: metric("gap"), paddingHorizontal: metric("paddingInline"), paddingVertical: metric("paddingBlock"), cursor: "pointer" }}>
      <If when={props.leading != null}>
        <View style={{ width: metric("leadingSize"), height: metric("leadingSize"), flexShrink: 0,
          alignItems: "center", justifyContent: "center" }}>{props.leading}</View>
      </If>
      <View style={{ flex: 1, minWidth: 0, gap: metric("contentGap") }}>
        <TextLabel size={sizeToken("type.heading.section.fontSize")} weight="600" tone={props.tone === "danger" ? "danger" : undefined}
          style={{ numberOfLines: 1, textOverflow: "ellipsis", userSelect: "none" }}>{props.title ?? props.label}</TextLabel>
        <If when={props.description}>
          <RollingText text={props.description!} size={sizeToken("type.body.sm.fontSize")} />
        </If>
      </View>
      {props.endContent}
    </NativeButton>
    <If when={props.actions != null}><View style={{ alignSelf: "stretch", flexDirection: "row", alignItems: "center", flexShrink: 0,
      paddingRight: metric("actionsPaddingInlineEnd"), gap: metric("actionsGap") }}>{props.actions}</View></If>
  </View>;
}

export function Capsule(props: { label?: string; onPress?: () => void; children?: JSX.Element; leading?: JSX.Element;
  action?: { label: string; onPress: () => void; icon?: JSX.Element; disabled?: boolean }; layout?: "single" | "split";
  splitSizing?: "content" | "equal"; size?: ButtonSize; variant?: ButtonVariant; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  const radius = () => sizeToken("radius.pill");
  const split = () => props.layout === "split" && props.action != null;
  const equal = () => split() && props.splitSizing !== "content";
  return <View style={[{ minWidth: 0, maxWidth: "100%", width: equal() ? "100%" : undefined,
    flexDirection: "row", alignItems: "center", borderRadius: radius(), columnGap: split() ? 0 : space(1) }, props.style]}>
    <If when={props.label && props.onPress} else={props.children}>
      <Button label={props.label!} size={props.size ?? "sm"} variant={props.variant ?? "fill"} leading={props.leading}
        onPress={props.onPress!} disabled={props.disabled} labelBehavior="overflow"
        style={{ flex: equal() ? 1 : undefined, minWidth: 0, borderTopRightRadius: split() ? 0 : radius(), borderBottomRightRadius: split() ? 0 : radius() }} />
    </If>
    <If when={props.action}>{action => <Button label={action().label} size={props.size ?? "sm"} variant={props.variant ?? "fill"}
      disabled={props.disabled || action().disabled} onPress={action().onPress}
      style={{ flex: equal() ? 1 : undefined, minWidth: 0, borderTopLeftRadius: split() ? 0 : radius(), borderBottomLeftRadius: split() ? 0 : radius() }}>
      {action().icon}
    </Button>}</If>
  </View>;
}

export function LauncherButton(props: { label: string; leading?: JSX.Element; onPress: () => void; disabled?: boolean;
  selected?: boolean; tooltip?: string; testID?: string }) {
  const metric = (name: string) => sizeToken(`control.launcherButton.${name}`);
  return <Button label={props.label} onPress={props.onPress} disabled={props.disabled} selected={props.selected}
    testID={props.testID} tooltip={props.tooltip} leading={props.leading} variant="fill" labelBehavior="overflow"
    style={{ minWidth: metric("minInlineSize"), minHeight: metric("blockSize"), gap: metric("gap"),
      paddingHorizontal: metric("paddingInline"), borderRadius: metric("radius") }} />;
}

export function ActivityItem(props: { title: string; description?: string; timestamp?: string; leading?: JSX.Element;
  actions?: JSX.Element; status?: JSX.Element; tone?: Tone; selected?: boolean; onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  const content = <View style={{ flex: 1, minWidth: 0, gap: space(1) }}>
    <TextLabel weight="600" tone={props.tone}>{props.title}</TextLabel>
    <If when={props.description}>{description => <TextLabel size={13} tone="secondary">{description()}</TextLabel>}</If>
  </View>;
  const metadata = <View style={{ alignItems: "flex-end", gap: space(1) }}>
    {props.status}<If when={props.timestamp}>{time => <TextLabel size={11} tone="muted">{time()}</TextLabel>}</If>
  </View>;
  return <If when={props.onPress} else={<View style={[{ flexDirection: "row", minWidth: 0, alignItems: "flex-start", gap: space(3),
    padding: space(2) }, props.style]}>{props.leading}{content}{metadata}{props.actions}</View>}>
    <ActionItem label={props.title} onPress={props.onPress!} selected={props.selected} leading={props.leading}
      endContent={metadata} actions={props.actions} style={props.style}>{content}</ActionItem>
  </If>;
}

export function ChangeCount(props: { additions?: number; deletions?: number; format?: (count: number) => string;
  variant?: "badge" | "inline"; style?: StyleProp<ViewStyle>; testID?: string }) {
  const value = (count?: number) => (props.format ?? String)(Math.abs(count ?? 0));
  const textStyle = () => ({ ...textRecipe("type.meta"), fontVariant: ["tabular-nums"] as ["tabular-nums"] });
  const ink = (kind: "added" | "removed") => useAppearance().tokens[`color.codeChange.${kind}`] as string | undefined
    ?? token(kind === "added" ? "color.status.success.content" : "color.status.danger.content");
  return <View testID={props.testID} style={[{ flexDirection: "row", alignItems: "center", flexShrink: 0,
    paddingHorizontal: props.variant === "inline" ? 0 : sizeToken("control.changeCount.paddingInline"),
    paddingVertical: props.variant === "inline" ? 0 : sizeToken("control.changeCount.paddingBlock"),
    borderRadius: sizeToken("control.changeCount.radius"), gap: sizeToken("control.changeCount.gap"),
  }, props.style]}>
    <TextLabel style={{ ...textStyle(), color: ink("added") }}>+{value(props.additions)}</TextLabel>
    <TextLabel style={{ ...textStyle(), color: ink("removed") }}>-{value(props.deletions)}</TextLabel>
  </View>;
}
