import { PanResponder, View, type JSX } from "nsh";
import { canGoBack, goBackScene } from "../../state";
import { nativeIOSPhone } from "./phoneTokens";

export function PhoneEdgeBackGesture(props: { enabled: boolean; children?: JSX.Element }): JSX.Element {
  const responder = PanResponder.create({
    onStartShouldSetPanResponder: (_event, state) => nativeIOSPhone() && props.enabled && canGoBack() && state.x0 <= 24,
    onMoveShouldSetPanResponder: (_event, state) =>
      nativeIOSPhone() && props.enabled && canGoBack() && state.x0 <= 24 && state.dx > 12 && Math.abs(state.dx) > Math.abs(state.dy),
    onPanResponderTerminationRequest: () => false,
    onPanResponderRelease: (_event, state) => {
      if (state.dx >= 72 && Math.abs(state.dy) < 80) goBackScene();
    },
  });
  return (
    <View {...responder.panHandlers} style={{ flex: 1, minWidth: 0, minHeight: 0, flexDirection: "column", position: "relative" }}>
      {props.children}
    </View>
  );
}
