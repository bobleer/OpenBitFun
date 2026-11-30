// Settings › Device › Browser and desktop control: the user's own Chrome or
// Edge that agents drive (wave 22). Draws `browserControlStore.ts`; every
// state and what a connect needs next come from the device in Settings'
// scope (visual spec §3 Settings row, §4.9).

import { Clipboard, effect, Text, View } from "nsh";
import {
  connectExternalBrowser,
  disconnectExternalBrowser,
  dismissExternalBrowserOutcome,
  externalBrowserAction,
  externalBrowserError,
  externalBrowserLoading,
  externalBrowserOutcome,
  externalBrowserStateText,
  externalBrowserStatus,
  externalBrowserUnsupported,
  refreshExternalBrowser,
  restartExternalBrowser,
  type ExternalBrowserOutcome,
} from "../browserControlStore";
import { fleetDeviceById } from "../fleetStore";
import { formatCount } from "../format";
import { localizeHostError, tr } from "../i18n";
import { deviceContext } from "../state";
import { palette, textStyle } from "../theme";
import { deviceException } from "./fleet";
import { Spinner } from "./motion";
import { FloatingNotice, pushToast } from "./overlays";
import { Button, ConfigRow, ConfigSection, IconButton } from "./primitives";

/** The browser's display name, as the host reports its kind. */
function browserName(kind: string): string {
  switch (kind.toLowerCase()) {
    case "chrome":
      return "Google Chrome";
    case "edge":
      return "Microsoft Edge";
    case "":
    case "default":
      return tr("browser.external.defaultBrowser");
    default:
      return kind;
  }
}

function detailText(): string {
  const status = externalBrowserStatus();
  if (!status) return "";
  const name = browserName(status.browserKind);
  if (status.cdpAvailable) {
    return tr(status.pageCount === 1 ? "browser.external.tabsOne" : "browser.external.tabs", {
      browser: name,
      count: formatCount(status.pageCount),
    });
  }
  if (status.browserReady) return tr("browser.external.readyDetail", { browser: name });
  return tr("browser.external.notConnectedDetail", { browser: name });
}

function outcomeText(outcome: ExternalBrowserOutcome): string {
  switch (outcome.kind) {
    case "connected":
      return tr("browser.external.connectedTo", { browser: browserName(outcome.browser) });
    case "disconnected":
      return tr("browser.external.disconnectedFrom", { browser: browserName(outcome.browser) });
    case "setup":
      return tr("browser.external.setup", { browser: browserName(outcome.browser) });
    case "restart":
      return tr("browser.external.restart", { browser: browserName(outcome.browser) });
    case "message":
      return outcome.text;
    case "failed":
      return localizeHostError(outcome.text);
  }
}

function setupUrl(outcome: ExternalBrowserOutcome): string | undefined {
  return outcome.kind === "setup" ? outcome.setupUrl : undefined;
}

/** The section: status, connect or disconnect, and what the browser asks for next. */
export function ExternalBrowserSection() {
  const scopeDevice = () => fleetDeviceById(deviceContext());
  const deviceOffline = () => deviceException(scopeDevice()?.state) === "offline";
  // The browser is on the scope's device: read it again when the scope moves, skipping offline devices.
  effect(() => {
    deviceContext();
    if (deviceOffline()) return;
    void refreshExternalBrowser();
  });
  const busy = () => externalBrowserAction() !== null;
  const device = () => scopeDevice()?.name ?? "";
  const copySetupUrl = (url: string) =>
    void Clipboard.writeText(url).then(
      () => pushToast(tr("browser.external.copied"), "success"),
      () => undefined,
    );
  return (
    <ConfigSection title={tr("browser.external.title")} flush accessibilityLabel="external-browser-section"
      extra={
        <IconButton
          icon="refresh"
          size="xs"
          disabled={externalBrowserLoading() || busy() || deviceOffline()}
          tooltip={tr("browser.external.refresh")}
          accessibilityLabel="external-browser-refresh"
          onPress={() => void refreshExternalBrowser()}
        />
      }
    >
      <If
        when={!deviceOffline()}
        else={
          <View style={{ opacity: 0.45 }} accessibilityLabel="external-browser-offline">
            <ConfigRow
              divider={false}
              label={tr("browser.external.status")}
              description={tr("settings.offline")}
            />
          </View>
        }
      >
        <If
          when={!externalBrowserUnsupported()}
          else={
            <View style={{ opacity: 0.4 }} accessibilityLabel="external-browser-unsupported">
              <ConfigRow
                divider={false}
                label={tr("browser.external.status")}
                description={device() ? tr("settings.unsupported", { device: device() }) : tr("settings.unsupportedHere")}
              />
            </View>
          }
        >
          <ConfigRow
            label={tr("browser.external.status")}
            accessibilityLabel="external-browser-status"
            description={!externalBrowserError() ? detailText() : undefined}
            divider={false}
          >
            <If when={externalBrowserLoading() && !externalBrowserStatus()}>
              <Spinner size={12} color={palette().textMuted} />
              <Text style={textStyle("caption")}>{tr("common.loading")}</Text>
            </If>
            <If when={externalBrowserError()}>
              {err => <FloatingNotice tone="danger" message={localizeHostError(err())} />}
            </If>
            <If when={!externalBrowserError() ? externalBrowserStatus() : null}>
              {status => (
                <Text accessibilityLabel="external-browser-state" style={textStyle("label", { color: palette().textSecondary })}>
                  {externalBrowserStateText(status())}
                </Text>
              )}
            </If>
            <If
              when={Boolean(externalBrowserError()) && !externalBrowserStatus()}
              else={
                <If
                  when={externalBrowserStatus()?.cdpAvailable === true}
                  else={
                    <Button
                      label={tr("browser.external.connect")}
                      size="sm"
                      variant="secondary"
                      loading={externalBrowserAction() === "connect"}
                      disabled={busy() || externalBrowserLoading() || !externalBrowserStatus()}
                      accessibilityLabel="external-browser-connect"
                      onPress={() => void connectExternalBrowser()}
                    />
                  }
                >
                  <Button
                    label={tr("browser.external.disconnect")}
                    size="sm"
                    variant="ghost"
                    loading={externalBrowserAction() === "disconnect"}
                    disabled={busy()}
                    accessibilityLabel="external-browser-disconnect"
                    onPress={() => void disconnectExternalBrowser()}
                  />
                </If>
              }
            >
              <Button
                label={tr("common.tryAgain")}
                size="sm"
                variant="ghost"
                accessibilityLabel="external-browser-retry"
                onPress={() => void refreshExternalBrowser()}
              />
            </If>
          </ConfigRow>
          <If when={externalBrowserOutcome()}>
            {outcome => (
              <ConfigRow
                label={outcomeText(outcome())}
                labelTone={outcome().kind === "failed" ? "danger" : undefined}
                accessibilityLabel={`external-browser-outcome-${outcome().kind}`}
                description={setupUrl(outcome())}
                topDivider divider={false}
              >
                <If when={setupUrl(outcome())}>
                  {url => <Button
                    label={tr("browser.external.copyAddress")}
                    size="sm"
                    variant="ghost"
                    leadingIcon="copy"
                    accessibilityLabel="external-browser-copy-setup"
                    onPress={() => copySetupUrl(url())}
                  />}
                </If>
                <If when={outcome().kind === "restart"}>
                  <Button
                    label={tr("browser.external.restartAction")}
                    size="sm"
                    variant="secondary"
                    loading={externalBrowserAction() === "restart"}
                    disabled={busy()}
                    accessibilityLabel="external-browser-restart"
                    onPress={() => void restartExternalBrowser()}
                  />
                </If>
                <IconButton
                  icon="close"
                  size="xs"
                  tooltip={tr("browser.external.dismiss")}
                  accessibilityLabel="external-browser-dismiss"
                  onPress={dismissExternalBrowserOutcome}
                />
              </ConfigRow>
            )}
          </If>
        </If>
      </If>
    </ConfigSection>
  );
}
