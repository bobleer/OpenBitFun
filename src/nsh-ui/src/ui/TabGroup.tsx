import { signal, type JSX } from "nsh";
import { UiTheme } from "../../../../design-system/packages/nsh-ui/src/appearance";
import { TabGroup as LibraryTabGroup } from "../../../../design-system/packages/nsh-ui/src/controls";
import { compactLayout, componentAppearance, layout } from "../theme";
import { designTokens } from "../generated/designTokens";
import { SelectionCapsule, type CapsuleFrame } from "./motion";
import { designControlColors, palette } from "../theme";

export function TabGroup<T extends string>(props: {
  items: ReadonlyArray<{ value: T; label: string; disabled?: boolean; testID?: string; icon?: JSX.Element }>;
  value: T;
  size?: "sm" | "md";
  variant?: "outline" | "quiet";
  wrap?: boolean;
  accessibilityLabel?: string;
  onChange: (value: T) => void;
}) {
  const frames = signal<Record<string, CapsuleFrame>>({});
  const recordFrame = (value: T, frame: CapsuleFrame) => {
    const old = frames()[value];
    if (old && old.x === frame.x && old.y === frame.y && old.width === frame.width && old.height === frame.height) return;
    frames.update(current => ({ ...current, [value]: frame }));
  };
  return <UiTheme.Provider value={UiTheme() ?? componentAppearance()}>
    <LibraryTabGroup items={props.items} value={props.value} onChange={props.onChange}
      label={props.accessibilityLabel} size={props.size} wrap={props.wrap}
      variant={props.variant === "quiet" ? "quiet" : "surface"}
      selectionIndicator={{
        ready: () => Boolean(frames()[props.value]),
        recordFrame,
        view: <SelectionCapsule value={() => props.value} frames={frames} style={() => ({
          borderRadius: designTokens.metrics.tabGroup.radius,
          borderCurve: "continuous",
          backgroundColor: designControlColors()?.rowSelection ?? palette().chromeActive,
        })} />,
      }}
      minimumItemHeight={compactLayout() ? layout.touchTarget : undefined} />
  </UiTheme.Provider>;
}
