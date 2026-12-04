import { signal, Text, type JSX } from "nsh";
import { Tab, Tabs } from "nsh/base";
import { designTokens } from "../generated/designTokens";
import { compactLayout, designControlColors, layout, palette, textStyle } from "../theme";
import { paintTransition, SelectionCapsule, type CapsuleFrame } from "./motion";
import { focusRingStyle } from "./primitives";

const metrics = designTokens.metrics.tabGroup;

export function TabGroup<T extends string>(props: {
  items: ReadonlyArray<{ value: T; label: string; disabled?: boolean; testID?: string; icon?: JSX.Element }>;
  value: T;
  size?: "sm" | "md";
  wrap?: boolean;
  accessibilityLabel?: string;
  onChange: (value: T) => void;
}) {
  const size = () => metrics[props.size ?? "md"];
  const colors = designControlColors;
  const frames = signal<Record<string, CapsuleFrame>>({});
  const measured = () => Boolean(frames()[props.value]);
  const capsuleFill = () => colors()?.rowSelection ?? palette().chromeActive;
  return (
    <Tabs orientation="horizontal" accessibilityLabel={props.accessibilityLabel}
      style={{ position: "relative", flexDirection: "row", flexWrap: props.wrap ? "wrap" : undefined, alignItems: "center", gap: metrics.gap }}>
      <SelectionCapsule
        value={() => props.value}
        frames={frames}
        style={() => ({
          borderRadius: metrics.radius,
          borderCurve: "continuous",
          backgroundColor: capsuleFill(),
        })}
      />
      <Each of={props.items} key={item => item.value}>
        {item => (
          <Tab selected={item().value === props.value} disabled={item().disabled} testID={item().testID}
            accessibilityLabel={item().label} onPress={() => props.onChange(item().value)}
            onLayout={event => {
              const x = event.bounds.origin.x;
              const y = event.bounds.origin.y;
              const width = event.bounds.size.width;
              const height = event.bounds.size.height;
              const held = frames()[item().value];
              if (held && held.x === x && held.y === y && held.width === width && held.height === height) return;
              frames.update(all => ({ ...all, [item().value]: { x, y, width, height } }));
            }}
            style={{
              height: compactLayout() ? layout.touchTarget : size().height,
              paddingHorizontal: size().padding, minWidth: 0, alignItems: "center", justifyContent: "center",
              flexDirection: "row", gap: metrics.gap,
              borderWidth: 1, borderRadius: metrics.radius, borderCurve: "continuous",
              borderColor: item().value === props.value ? "transparent" : colors()?.buttonOutlineBorder ?? palette().borderSubtle,
              backgroundColor: item().value === props.value && !measured() ? capsuleFill() : "transparent",
              ...paintTransition(),
            }} focusVisibleStyle={focusRingStyle()}
            hoverStyle={item().disabled || item().value === props.value ? undefined : { backgroundColor: colors()?.buttonFill ?? palette().panelHover }}>
            {item().icon}
            <Text style={{ ...textStyle("label", { color: item().disabled ? palette().textMuted : palette().text }),
              fontWeight: item().value === props.value ? metrics.selectedWeight : textStyle("label").fontWeight,
              numberOfLines: 1, textOverflow: "ellipsis" }}>{item().label}</Text>
          </Tab>
        )}
      </Each>
    </Tabs>
  );
}
