import { signal, View, type JSX, type StyleProp, type ViewProps, type ViewRef, type ViewStyle } from "nsh";
import { focusPaint, ink, sizeToken, space, TextLabel, token, useAppearance, type Tone } from "./appearance";
import { Icon, type LibraryIconName } from "./icon";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  ariaLabel?: string;
  badge?: string | number;
  icon?: LibraryIconName;
  leading?: JSX.Element;
  disabled?: boolean;
  tone?: Tone;
}

export function SegmentedControl<T extends string>(props: {
  label?: string;
  options: readonly SegmentOption<T>[];
  value?: T;
  defaultValue?: T;
  onValueChange?: (value: T) => void;
  disabled?: boolean;
  size?: "xs" | "sm" | "md";
  variant?: "pill" | "segmented";
  interaction?: "tabs" | "buttons";
  fill?: boolean;
  wrap?: boolean;
  scrollable?: boolean;
  minHeight?: number;
  hitArea?: (height: number) => ViewProps["hitSlop"];
  style?: StyleProp<ViewStyle>;
}) {
  const internal = signal<T | undefined>(props.defaultValue ?? props.options.find(item => !item.disabled)?.value);
  const selection = () => props.value ?? internal();
  const metric = (key: string) => sizeToken("control.segmentedControl." + key);
  const large = () => props.size === "md";
  const pills = () => props.variant === "pill";
  const pad = () => pills() ? 0 : metric(large() ? "paddingMd" : "padding");
  const height = () => Math.max(props.minHeight ? props.minHeight - 2 * pad() : 0,
    props.size === "xs" ? sizeToken("control.button.xsHeight") - 2 * pad()
      : pills() && large() ? sizeToken("control.height.md")
      : metric(large() ? "segmentHeightMd" : "segmentHeight"));
  const radius = () => pills() ? (large() ? sizeToken("radius.pill") : metric("pillSegmentRadius")) : metric("segmentRadius");
  const frames = signal<Readonly<Record<string, { x: number; width: number }>>>({});
  const pointer = signal<ViewRef | null>(null);
  const frame = () => {
    const value = selection();
    return !pills() && !props.wrap && value !== undefined ? frames()[value] : undefined;
  };
  const select = (value: T) => {
    if (value === selection()) return;
    if (frame()) pointer()?.animateLayout({ type: "spring", stiffness: 520, damping: 44 });
    if (props.value === undefined) internal.set(value);
    props.onValueChange?.(value);
  };
  const width = () => props.wrap && props.options.length > 5
    ? `${100 / Math.min(4, Math.ceil(props.options.length / 2)) - 2}%` as const
    : props.wrap || props.fill ? 0 : "auto";
  const thumb = () => token("color.surface.raised");
  const font = () => {
    const base = sizeToken(props.size === "xs" ? "type.meta.fontSize" : "type.label.md.fontSize");
    return useAppearance().scaleText?.(base) ?? base;
  };
  return <View role={props.interaction === "buttons" ? "group" : "tablist"} accessibilityLabel={props.label}
    style={[{ position: "relative", flexDirection: "row", flexWrap: props.wrap ? "wrap" : undefined, alignItems: "center",
      width: props.fill || props.wrap ? "100%" : "fit-content", maxWidth: props.scrollable ? undefined : "100%", flexShrink: 0,
      gap: pills() ? space(2) : metric("gap"), padding: pad(), borderRadius: pills() ? 0 : metric("radius"),
      backgroundColor: pills() ? "transparent" : token("color.action.neutral.surfaceHover") }, props.style]}>
    <If when={frame()}>{active => <View ref={node => pointer.set(node)} accessibilityElementsHidden
      style={{ position: "absolute", left: active().x, top: pad(), width: active().width, height: height(),
        borderRadius: radius(), backgroundColor: thumb(), pointerEvents: "none" }} />}</If>
    <Each of={props.options} key={option => option.value}>{option => {
      const chosen = () => selection() === option().value;
      const disabled = () => props.disabled || option().disabled;
      const color = () => token(disabled() ? "color.action.neutral.contentDisabled"
        : chosen() && option().tone ? ink[option().tone!]
        : chosen() && pills() ? "color.action.primary.content"
        : chosen() ? "color.content.primary" : "color.action.neutral.content");
      return <View role={props.interaction === "buttons" ? "button" : "tab"} disabled={disabled()}
        accessibilityLabel={option().ariaLabel ?? option().label}
        accessibilityState={props.interaction === "buttons" ? { pressed: chosen() } : { selected: chosen() }}
        hitSlop={props.hitArea?.(height())} focusVisibleStyle={focusPaint()}
        onPress={disabled() ? undefined : () => select(option().value)}
        onLayout={props.wrap || pills() ? undefined : event => {
          const { origin, size } = event.bounds;
          const prior = frames()[option().value];
          if (prior?.x === origin.x && prior.width === size.width) return;
          frames.update(all => ({ ...all, [option().value]: { x: origin.x, width: size.width } }));
        }}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", height: height(),
          minWidth: 0, flexGrow: props.fill || props.wrap ? 1 : 0, flexBasis: width(), flexShrink: props.scrollable ? 0 : 1,
          gap: metric("segmentGap"), paddingHorizontal: metric(large() ? "segmentPaddingInlineMd" : "segmentPaddingInline"),
          borderRadius: radius(), borderCurve: "continuous", cursor: disabled() ? "not-allowed" : "pointer",
          borderWidth: pills() ? 1 : 0, borderColor: token(chosen() ? "color.action.primary.background" : "color.action.neutral.border"),
          backgroundColor: pills() ? chosen() ? token("color.action.primary.background") : thumb()
            : chosen() && !frame() ? thumb() : "transparent" }}>
        {option().leading ?? (option().icon ? <Icon name={option().icon} size={metric(large() ? "iconSizeMd" : "iconSize")} tint={color()} /> : undefined)}
        <TextLabel size={font()} weight={sizeToken(chosen() ? "type.label.selected.fontWeight" : "type.label.md.fontWeight")}
          lineHeight={font() * sizeToken("type.label.md.lineHeight")}
          style={{ color: color(), minWidth: 0, flexShrink: props.scrollable ? 0 : 1, userSelect: "none",
            numberOfLines: 1, textOverflow: props.scrollable ? undefined : "ellipsis" }}>{option().label}</TextLabel>
        <If when={option().badge != null}><TextLabel size={sizeToken("type.meta.fontSize")}
          style={{ color: token(chosen() && pills() ? "color.action.primary.content" : "color.content.muted"),
            fontVariant: ["tabular-nums"] }}>{String(option().badge)}</TextLabel></If>
      </View>;
    }}</Each>
  </View>;
}
