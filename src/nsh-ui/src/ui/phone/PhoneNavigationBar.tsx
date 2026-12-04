import { Text, View, type JSX } from "nsh";
import { UiTheme } from "../../../../../design-system/packages/nsh-ui/src/appearance";
import { MobilePageHeader } from "../../../../../design-system/packages/nsh-ui/src/mobile";
import { componentAppearance, layout, space, textStyle } from "../../theme";
import { PhoneMaterial } from "./PhoneMaterial";
import { nativeIOSPhone } from "./phoneTokens";

interface PhoneNavigationBarProps {
  title: string;
  large?: boolean;
  leading?: JSX.Element;
  trailing?: JSX.Element;
  accessibilityLabel?: string;
}

/** Shared phone navigation chrome with an iOS-style large-title state. */
export function PhoneNavigationBar(props: PhoneNavigationBarProps): JSX.Element {
  const large = () => Boolean(props.large);
  const nativePhone = nativeIOSPhone();
  const stacked = () => large() && !nativePhone;
  const inlineLarge = () => large() && nativePhone;
  const compactBar = <UiTheme.Provider value={componentAppearance()}>
    <MobilePageHeader layout="bar" label={props.accessibilityLabel} title={props.title}
      height={layout.phoneTopBarHeight} leading={props.leading} actions={props.trailing} />
  </UiTheme.Provider>;
  return <If when={!nativePhone && !large()} else={
    <PhoneMaterial
      tone="canvas"
      accessibilityLabel={props.accessibilityLabel}
      style={{
        minHeight: stacked() ? layout.phoneLargeTitleBarHeight : layout.phoneTopBarHeight,
        flexShrink: 0,
        paddingHorizontal: space.sm,
        paddingTop: stacked() ? space.sm : 0,
        paddingBottom: stacked() ? space.sm : 0,
        gap: stacked() ? space.xs : 0,
      }}
    >
      <View
        style={{
          height: layout.phoneTopBarHeight,
          flexDirection: "row",
          alignItems: "center",
          gap: space.xs,
        }}
      >
        <View style={{
          minWidth: inlineLarge() ? 0 : layout.touchTarget,
          flex: large() ? 0 : 1,
          alignItems: "flex-start",
          flexShrink: 0,
        }}>
          {props.leading}
        </View>
        <If when={!stacked()}>
          <Text
            role="header"
            style={{
              ...textStyle(inlineLarge() ? "display" : "prose"),
              fontWeight: "600",
              flex: 1,
              minWidth: 0,
              textAlign: inlineLarge() ? "left" : "center",
              numberOfLines: 1,
              textOverflow: "ellipsis",
            }}
          >
            {props.title}
          </Text>
        </If>
        <View style={{
          minWidth: layout.touchTarget,
          flex: inlineLarge() ? 0 : 1,
          alignItems: "flex-end",
          flexShrink: 0,
        }}>
          {props.trailing}
        </View>
      </View>
      <If when={stacked()}>
        <Text
          role="header"
          style={{
            ...textStyle("display"),
            fontWeight: "600",
            alignSelf: "flex-start",
            paddingHorizontal: space.xs,
            numberOfLines: 1,
            textOverflow: "ellipsis",
          }}
        >
          {props.title}
        </Text>
      </If>
    </PhoneMaterial>
  }>{compactBar}</If>;
}
