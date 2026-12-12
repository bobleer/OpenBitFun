import { cleanup, computed, effect, Image, signal, Text, View, windowSize, type ViewRef } from "nsh";
import { computerActionLabel } from "../computerUsePresentation";
import { observeComputerUse, type ControlStatus, type PreviewFrame } from "../computerUsePreview";
import { contentWidth } from "../contentWidthStore";
import { tr } from "../i18n";
import { compactLayout, layout, palette, radii, space, textStyle } from "../theme";
import { closeImageLightbox, lightboxImage, openImageLightboxFromRef } from "./ImageLightbox";
import { Icon } from "./icons";
import { tactileActiveStyle } from "./motion";
import { Button, focusRingStyle, IconButton, InlineBanner } from "./primitives";

/** Image uses contain, so the pointer must account for both letterboxing
 * and the target's own (possibly negative) desktop origin. */
export function previewPointer(frame: PreviewFrame, point: ControlStatus["pointer"], width: number, height: number) {
  if (!point || !(frame.span_width > 0 && frame.span_height > 0 && width > 0 && height > 0)) return null;
  const x = (point.x - frame.origin_x) / frame.span_width;
  const y = (point.y - frame.origin_y) / frame.span_height;
  if (!(x >= 0 && x < 1 && y >= 0 && y < 1)) return null;
  const scale = Math.min(width / frame.width, height / frame.height);
  return { left: width / 2 + (x - 0.5) * frame.width * scale, top: height / 2 + (y - 0.5) * frame.height * scale };
}

export function ComputerUsePreview(props: {
  session: () => string;
  device: () => string;
  padding: () => number;
  action: () => string;
  application: () => string;
}) {
  const { status, frame, expanded, toggle, stop, stopping, notice, retry } = observeComputerUse(props.session, props.device);
  const size = signal({ width: 0, height: 0 });
  const point = computed(() => {
    const current = frame();
    return current && previewPointer(current, status()?.pointer, size().width, size().height);
  });
  const failed = signal(false);
  effect(() => { frame(); failed.set(false); });
  const src = computed(() => {
    const current = frame();
    return current && !failed() ? `data:${current.mime_type};base64,${current.image_base64}` : "";
  });
  let thumb: ViewRef | null = null;
  let mounted = true;
  const lightboxSource = () => mounted ? src() : "";
  const enlarge = () => void openImageLightboxFromRef({ src: lightboxSource, title: title() }, thumb);
  const dismiss = () => {
    if (lightboxImage()?.src === lightboxSource) closeImageLightbox();
  };
  cleanup(() => { mounted = false; dismiss(); });
  effect(() => { if (!src()) dismiss(); });
  const title = () => status()?.sharing?.target_label || props.application() || tr("computerUse.control");
  const mode = () => {
    switch (status()?.mode) {
      case "observe": return tr("computerUse.observeOnly");
      case "foreground": return tr("computerUse.foreground");
      case "background": return tr("computerUse.background");
      default: return "";
    }
  };
  const subtitle = () => [mode(), computerActionLabel(status()?.action || props.action())].filter(Boolean).join(" · ");
  const previewHeight = () => Math.min(280, windowSize().height * (compactLayout() ? 0.24 : 0.3));
  // The host invalidates the old image before sending input. Keep Stop at
  // the same position while waiting, without displaying the old pixels.
  const updating = () => {
    const current = status();
    return !frame() && !!current?.target && current.preview_revision !== undefined &&
      (!!current.action || current.preview_revision > 0);
  };
  const oneLine = { numberOfLines: 1, textOverflow: "ellipsis" as const };

  return <If when={!!status() || !!notice()}>
    <View style={{ paddingHorizontal: props.padding(), paddingTop: space.sm }}>
      <View testID="computer-use-panel" style={{ width: "100%", maxWidth: contentWidth(), alignSelf: "center",
        backgroundColor: palette().surfaceSubtle, borderRadius: radii.lg, borderCurve: "continuous",
        borderWidth: 1, borderColor: palette().borderSubtle, overflow: "hidden" }}>
        <If when={!!status()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, padding: space.sm }}>
            <View role="button" accessibilityLabel="computer-use-toggle" onPress={toggle}
              activeStyle={tactileActiveStyle(0.99)} focusVisibleStyle={focusRingStyle()}
              style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.sm,
                minHeight: compactLayout() ? layout.touchTarget : undefined, cursor: "pointer" }}>
              <Icon name="monitor" size={18} color={palette().textSecondary} />
              <View style={{ flex: 1, minWidth: 0, gap: space.hair }}>
                <Text style={{ ...textStyle("label"), ...oneLine }}>{title()}</Text>
                <Text style={{ ...textStyle("caption"), ...oneLine }}>{subtitle()}</Text>
              </View>
              <Icon name={expanded() ? "chevron-up" : "chevron-down"} size={14} color={palette().textMuted} />
            </View>
            <If when={!!src() && expanded()}>
              <IconButton icon="maximize" size="sm" tooltip={tr("files.openImageFullscreen")}
                accessibilityLabel={tr("files.openImageFullscreen")} onPress={enlarge} />
            </If>
            <If when={status()?.capabilities?.includes("stop-control")}>
              <Button accessibilityLabel="computer-use-stop" variant="secondary" tone="danger" leadingIcon="stop"
                size="sm" label={tr("computerUse.stop")} loading={stopping()} disabled={stopping()} onPress={() => void stop()} />
            </If>
          </View>
          <If when={expanded() && !notice() && !stopping()}>
            <If when={!!src()} else={
              <If when={updating()} else={
                <Text style={{ ...textStyle("caption"), paddingHorizontal: space.md, paddingBottom: space.sm }}>
                  {tr(frame() ? "computerUse.frameError" : "computerUse.noFrame")}
                </Text>
              }>
                <View testID="computer-use-refreshing" style={{ height: previewHeight(), alignItems: "center",
                  justifyContent: "center", backgroundColor: palette().surfaceTertiary }}>
                  <Text style={textStyle("caption")}>{tr("common.loading")}</Text>
                </View>
              </If>
            }>
              <View ref={el => { thumb = el; }} role="button" accessibilityLabel="computer-use-preview"
                onPress={enlarge}
                onLayout={event => size.set(event.bounds.size)}
                style={{ height: previewHeight(), position: "relative",
                  backgroundColor: palette().surfaceTertiary, cursor: "pointer", overflow: "hidden" }}
                hoverStyle={{ opacity: 0.94 }} activeStyle={tactileActiveStyle(0.99)} focusVisibleStyle={focusRingStyle()}>
                <Image testID="computer-use-frame" src={src()} onError={() => failed.set(true)}
                  style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                <If when={point()}>{p =>
                  <View testID="computer-use-pointer" style={{ position: "absolute", pointerEvents: "none",
                    left: p().left - space.chip, top: p().top - space.chip, width: space.md, height: space.md,
                    borderRadius: radii.pill, borderWidth: 2, borderColor: palette().canvas, backgroundColor: palette().accent }} />
                }</If>
              </View>
            </If>
          </If>
        </If>
        <If when={!!notice()}>
          <InlineBanner tone="warning" title={tr("computerUse.frameError")} message={notice()}
            actionLabel={tr("common.retry")} onAction={retry} />
        </If>
      </View>
    </View>
  </If>;
}
