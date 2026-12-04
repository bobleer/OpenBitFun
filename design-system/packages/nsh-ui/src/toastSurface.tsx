import { platform, signal, View, type JSX, type StyleProp, type ViewStyle } from "nsh";
import { sizeToken, space, TextLabel, token, useAppearance } from "./appearance";
import { IconButton } from "./controls";
import type { AlertTone } from "./feedback";
import { Icon, type LibraryIconName } from "./icon";

const toastIcons = {
  neutral: "info", info: "info", success: "check-circle", warning: "warning", danger: "x-circle",
} as const satisfies Record<Exclude<AlertTone, "error">, LibraryIconName>;

function ToastText(props: { text: string; heading: boolean; testID?: string }) {
  const typography = () => props.heading ? "type.heading.card" : "type.body.xs";
  const size = () => {
    const value = sizeToken(`${typography()}.fontSize`);
    return useAppearance().scaleText?.(value) ?? value;
  };
  return <TextLabel testID={props.testID} size={size()} weight={sizeToken(`${typography()}.fontWeight`)}
    lineHeight={size() * sizeToken(props.heading ? "type.heading.card.lineHeight" : "type.modifier.leading.ui.lineHeight")}
    tone={props.heading ? "default" : "secondary"}
    style={{ minWidth: 0, letterSpacing: size() * sizeToken(`${typography()}.letterSpacing`),
      numberOfLines: 3, textOverflow: "ellipsis" }}>{props.text}</TextLabel>;
}

/** A toast's presentation. The caller controls its placement, lifetime, and actions. */
export function ToastSurface(props: {
  title?: string;
  message?: string;
  tone?: AlertTone;
  icon?: LibraryIconName;
  actions?: JSX.Element;
  closeLabel?: string;
  onDismiss?: () => void;
  copyLabel?: string;
  copiedLabel?: string;
  onCopy?: (text: string) => Promise<boolean>;
  announce?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const hovered = signal(false);
  const copyFocused = signal(false);
  const copied = signal(false);
  const touchFirst = platform.os === "ios" || platform.os === "android";
  const tone = () => props.tone === "error" ? "danger" : props.tone ?? "info";
  const assertive = () => tone() === "danger" || tone() === "warning";
  const closable = () => Boolean(props.closeLabel && props.onDismiss);
  const copyVisible = () => touchFirst || hovered() || copyFocused();
  const copyLabel = () => (copied() && props.copiedLabel) || props.copyLabel || "";
  const controlSize = () => sizeToken("control.iconButton.xsSize");
  const copy = async () => {
    copied.set(await props.onCopy?.([props.title, props.message].filter(Boolean).join("\n")) === true);
  };

  return <View testID={props.testID} role={props.announce === false ? undefined : assertive() ? "alert" : "region"}
    accessibilityLabel={props.accessibilityLabel ?? props.title ?? props.message}
    accessibilityLiveRegion={props.announce === false ? undefined : assertive() ? "assertive" : "polite"}
    onMouseLeave={() => { hovered.set(false); copied.set(false); }}
    style={[{ position: "relative", flexDirection: "row", alignItems: "center", gap: space(3),
      width: 300, maxWidth: "100%", paddingVertical: space(3), paddingHorizontal: space(4),
      borderRadius: sizeToken("radius.lg"), borderCurve: "continuous", borderWidth: sizeToken("border.width.default"),
      borderColor: token("color.border.default"), backgroundColor: token("color.surface.raised"),
      boxShadow: token("shadow.lg"), pointerEvents: "box-none" }, props.style]}>
    <Icon name={props.icon ?? toastIcons[tone()]} size="lg"
      tint={token(tone() === "neutral" ? "color.content.secondary" : `color.status.${tone()}.emphasis`)} />
    <View style={{ flexDirection: "row", alignItems: "center", flex: 1, minWidth: 0,
      paddingRight: closable() ? controlSize() + space(1) : 0, pointerEvents: "box-none" }}>
      <View style={{ flex: 1, minWidth: 0, gap: space(1), pointerEvents: "box-none" }}>
        <View selectable onMouseEnter={() => hovered.set(true)} style={{ minWidth: 0, gap: space(1), userSelect: "text" }}>
          <If when={props.title && props.message}><ToastText text={props.title!} heading /></If>
          <ToastText text={props.message ?? props.title ?? ""} heading={!props.title || !props.message} testID="toast-message" />
        </View>
        {props.actions}
      </View>
      <If when={props.onCopy && props.copyLabel}>
        <View onFocusIn={() => copyFocused.set(true)} onFocusOut={() => copyFocused.set(false)}
          style={{ flexDirection: "row", alignItems: "center", alignSelf: "stretch", flexShrink: 0,
            width: copyVisible() ? space(2) + controlSize() : 0, opacity: copyVisible() ? 1 : 0,
            pointerEvents: copyVisible() ? "auto" : "none" }}>
          <View testID="toast-copy-gap" style={{ width: space(2), flexShrink: 0, alignSelf: "stretch" }} />
          <IconButton testID="toast-copy" label={copyLabel()} name={copied() ? "check-line" : "duplicate"}
            size="xs" tooltip={copyLabel()} onPress={() => void copy()} />
        </View>
      </If>
    </View>
    <If when={closable()}>
      <IconButton testID="toast-dismiss" label={props.closeLabel!} name="xmark" iconSize={sizeToken("control.icon.sizeSm")}
        shape="circle" size="xs" variant="fill" onPress={() => props.onDismiss?.()}
        style={{ position: "absolute", right: space(2), top: space(2) }} />
    </If>
  </View>;
}
