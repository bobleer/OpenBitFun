// Keep the anchored surface in place for its exit while interaction follows
// the requested open state immediately, including in nested submenus.
import { Overlay, cleanup, computed, context, split, type JSX, type OverlayProps } from "nsh";
import { createPopupFade, MOTION_DURATION } from "./motion";

type PopupState = { fade: ReturnType<typeof createPopupFade>; open: () => boolean };
const PopupContext = context<PopupState | null>(null);
const alwaysOpen = () => true;

export function usePopupOpen(): () => boolean {
  return PopupContext()?.open ?? alwaysOpen;
}

export function PopupPresence<T>(props: {
  when: T;
  onExitComplete?: () => void;
  children?: JSX.Element | ((value: () => NonNullable<T>) => JSX.Element);
}) {
  const parentOpen = usePopupOpen();
  const open = computed(() => parentOpen() && Boolean(props.when));
  const fade = createPopupFade(open, MOTION_DURATION.popover);
  const state = { fade, open };
  const value = computed<T | undefined>(previous => open() ? props.when : fade.present() ? previous : undefined);
  return (
    <PopupContext.Provider value={state}>
      <If when={value()}>
        {current => {
          cleanup(() => props.onExitComplete?.());
          const child = props.children;
          return typeof child === "function" ? child(current) : child;
        }}
      </If>
    </PopupContext.Provider>
  );
}

/** The last anchor still positions a closing context menu after its owner clears the point. */
export function PopupOverlay(props: OverlayProps) {
  const popup = PopupContext()!;
  const [surface, rest] = split(props, ["anchor", "style", "onCancel", "onPressOutside", "onPosition", "children"]);
  const anchor = computed<OverlayProps["anchor"]>(previous => popup.open() ? surface.anchor : previous);
  return (
    <Overlay {...rest} anchor={anchor()}
      accessibilityElementsHidden={!popup.open()}
      onCancel={popup.open() ? surface.onCancel : undefined}
      onPressOutside={popup.open() ? surface.onPressOutside : undefined}
      onPosition={popup.open() ? surface.onPosition : undefined}
      style={[surface.style, { opacity: popup.fade.opacity, pointerEvents: popup.open() ? "auto" : "none" }]}>
      {surface.children}
    </Overlay>
  );
}
