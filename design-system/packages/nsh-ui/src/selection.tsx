import { View, type JSX, type StyleProp, type TextStyle, type ViewStyle } from "nsh";
import { Button as NativeButton, Collapsible, Radio, RadioGroup } from "nsh/base";
import { Glyph, sizeToken, space, TextLabel, token, useAppearance } from "./appearance";

export interface RadioOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export function RadioOptions<T extends string>(props: {
  label: string;
  value: T;
  items: readonly RadioOption<T>[];
  onChange: (value: T) => void;
  axis?: "vertical" | "horizontal";
  style?: StyleProp<ViewStyle>;
  itemStyle?: StyleProp<ViewStyle>;
  selectedStyle?: StyleProp<ViewStyle>;
  children: (item: () => RadioOption<T>) => JSX.Element;
}) {
  return (
    <RadioGroup axis={props.axis} accessibilityLabel={props.label} style={props.style}>
      <Each of={props.items} key={item => item.value}>
        {item => (
          <Radio checked={props.value === item().value} disabled={item().disabled}
            accessibilityLabel={item().label} onChange={() => props.onChange(item().value)}
            focusVisibleStyle={{ outlineWidth: 2, outlineColor: token("color.focus.ring"), outlineOffset: 2 }}
            checkedStyle={props.selectedStyle ?? { backgroundColor: token("color.selection.surface") }}
            style={[{ borderRadius: 8, cursor: "pointer" }, props.itemStyle]}>
            {props.children(item)}
          </Radio>
        )}
      </Each>
    </RadioGroup>
  );
}

export function Disclosure(props: {
  label: string;
  open: boolean;
  onChange: (open: boolean) => void;
  disabled?: boolean;
  children: JSX.Element;
  style?: StyleProp<ViewStyle>;
  triggerStyle?: StyleProp<ViewStyle>;
}) {
  return (
    <Collapsible open={props.open} style={props.style} content={props.children}>
      <NativeButton accessibilityLabel={props.label} accessibilityState={{ expanded: props.open }} disabled={props.disabled}
        onPress={() => props.onChange(!props.open)}
        focusVisibleStyle={{ outlineWidth: 2, outlineColor: token("color.focus.ring"), outlineOffset: 2 }}
        style={[{ minHeight: 32, flexDirection: "row", alignItems: "center", gap: 8, alignSelf: "stretch" }, props.triggerStyle]}>
        <Glyph size={14} paths={props.open ? "chevron-down" : "chevron-right"} tone="muted" />
        <TextLabel size={13}>{props.label}</TextLabel>
      </NativeButton>
    </Collapsible>
  );
}

export function KeyHint(props: { label: string; style?: StyleProp<ViewStyle> }) {
  const fontSize = () => {
    const base = sizeToken("type.micro.fontSize");
    return useAppearance().scaleText?.(base) ?? base;
  };
  return (
    <View style={[{
      alignItems: "center", justifyContent: "center", flexShrink: 0,
      paddingHorizontal: space(1), paddingVertical: space(1) / 2,
      borderRadius: sizeToken("radius.xs"), borderCurve: "continuous", backgroundColor: token("color.keyHint.background"),
    }, props.style]}>
      <TextLabel size={fontSize()} lineHeight={fontSize() * sizeToken("type.modifier.leading.none.lineHeight")}
        weight={String(sizeToken("type.micro.fontWeight")) as TextStyle["fontWeight"]}
        style={{ color: token("color.keyHint.content"), numberOfLines: 1,
          letterSpacing: fontSize() * sizeToken("type.micro.letterSpacing") }}>{props.label}</TextLabel>
    </View>
  );
}

export function OptionRow(props: { label: string; selected: boolean; onPress: () => void; style?: StyleProp<ViewStyle>; children: JSX.Element; disabled?: boolean }) {
  return (
    <NativeButton role="option" accessibilityLabel={props.label} selected={props.selected} onPress={props.onPress} disabled={props.disabled}
      focusVisibleStyle={{ outlineColor: token("color.focus.ring"), outlineWidth: 2, outlineOffset: -2 }}
      hoverStyle={{ backgroundColor: token("color.action.quiet.hover") }}
      selectedStyle={{ backgroundColor: token("color.selection.surface") }}
      style={[{ backgroundColor: token("color.surface.panel"), alignSelf: "stretch", cursor: "pointer" }, props.style]}>
      {props.children}
    </NativeButton>
  );
}

type StatusTone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";
const pill = (name: string) => sizeToken(`control.statusPill.${name}`);

export function StatusPill(props: {
  label: string;
  tone?: StatusTone;
  leading?: JSX.Element;
  live?: boolean;
  emphasis?: boolean;
  compact?: boolean;
  shape?: "pill" | "rounded";
  bordered?: boolean;
  accessibilityLabel?: string;
  labelStyle?: StyleProp<TextStyle>;
  style?: StyleProp<ViewStyle>;
}) {
  const tone = () => props.tone ?? "neutral";
  const fontSize = () => {
    const base = sizeToken("type.meta.fontSize");
    return useAppearance().scaleText?.(base) ?? base;
  };
  const color = (part: "content" | "surface" | "border"): string => {
    if (tone() === "neutral") return token({ content: "color.content.secondary", surface: "color.action.neutral.surface", border: "color.border.subtle" }[part]);
    if (tone() === "accent") {
      if (part === "surface") return `color-mix(in srgb, ${token("color.accent.default")} 12%, transparent)`;
      return token(part === "content" ? "color.accent.default" : "color.accent.borderSubtle");
    }
    return token(`color.status.${tone()}.${part === "content" && props.emphasis ? "emphasis" : part}`);
  };
  return (
    <View accessibilityLabel={props.accessibilityLabel} accessibilityLiveRegion={props.live ? "polite" : undefined} style={[{
      flexDirection: "row", alignItems: "center", justifyContent: "center", flexShrink: 0, maxWidth: "100%",
      alignSelf: "flex-start", gap: pill("gap"), borderCurve: "continuous",
      borderRadius: props.shape === "rounded" ? sizeToken(props.compact ? "radius.xs" : "radius.sm") : pill("radius"),
      paddingHorizontal: pill("paddingInline") - (props.compact ? 1 : 0),
      paddingVertical: pill("paddingBlock") - (props.compact ? 1 : 0),
      borderWidth: props.bordered ? sizeToken("border.width.default") : 0,
      borderColor: props.bordered ? color("border") : undefined,
      backgroundColor: color("surface"),
    }, props.style]}>
      <If when={props.leading != null}>
        <View style={{ flexShrink: 0, width: pill("iconSize"), height: pill("iconSize"), alignItems: "center", justifyContent: "center" }}>
          {props.leading}
        </View>
      </If>
      <TextLabel size={fontSize()} lineHeight={fontSize() * sizeToken("type.statusPill.lineHeight")}
        weight={String(sizeToken("type.meta.fontWeight")) as TextStyle["fontWeight"]}
        style={[{ color: color("content"), flexShrink: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis",
          letterSpacing: fontSize() * sizeToken("type.meta.letterSpacing") }, props.labelStyle]}>
        {props.label}
      </TextLabel>
    </View>
  );
}
