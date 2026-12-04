import { View, type JSX, type ViewProps } from "nsh";
import { focusPaint, sizeToken, space, token } from "./appearance";

export function CalendarGrid(props: Pick<ViewProps, "accessibilityLiveRegion" | "style"> & {
  columns?: number; minColumnWidth?: number; children?: JSX.Element;
}) {
  const tracks = () => props.minColumnWidth
    ? `repeat(auto-fit, minmax(${props.minColumnWidth}px, 1fr))`
    : `repeat(${props.columns ?? 7}, minmax(0, 1fr))`;
  return <View accessibilityLiveRegion={props.accessibilityLiveRegion}
    style={[{ display: "grid", gridTemplateColumns: tracks(), minWidth: 0 }, props.style]}>
    {props.children}
  </View>;
}

export function CalendarCell(props: Pick<ViewProps, "style" | "hoverStyle" | "activeStyle" | "focusVisibleStyle" |
  "onPress" | "tooltip" | "hitSlop" | "testID"> & {
  label: string; selected?: boolean; pressed?: boolean; children?: JSX.Element;
}) {
  return <View role={props.onPress ? "button" : undefined} accessibilityLabel={props.label} testID={props.testID}
    accessibilityState={{ selected: props.selected, pressed: props.pressed }} tooltip={props.tooltip} hitSlop={props.hitSlop}
    onPress={props.onPress} focusVisibleStyle={props.focusVisibleStyle ?? (props.onPress ? focusPaint(-1) : undefined)}
    hoverStyle={props.hoverStyle} activeStyle={props.activeStyle}
    style={[{ minWidth: 0, alignItems: "center", justifyContent: "center", borderRadius: sizeToken("radius.md"),
      borderCurve: "continuous", gap: space(1), cursor: props.onPress ? "pointer" : undefined,
      userSelect: props.onPress ? "none" : undefined, borderColor: token("color.border.strong"),
    }, props.style]}>
    {props.children}
  </View>;
}
