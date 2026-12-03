// The desktop presence alone, for `test/desktop-presence.test.tsx`: card and
// pet windows over a fleet entry through the test OBP socket, started the way
// the native shell starts them (`nshDesktopShell.ts` › `startIntegration`).
import "./installObpSocket";
import "./installTestPresence";
// The shell loads its stores before the scenes (which read `state.ts`); keep that order.
import "../../src/agentEvents";
import { cleanup, host, mount, signal, Text, View } from "nsh";
import { startAttentionStore } from "../../src/attentionStore";
import { openHostEventChannel } from "../../src/bridge";
import { startDesktopPresence } from "../../src/desktopPresence";
import { loadWorkspaces } from "../../src/state";
import { palette } from "../../src/theme";

openHostEventChannel();
void loadWorkspaces();
startAttentionStore();

const presenceMounted = signal(true);
host.on<boolean>("openbitfun.presenceMounted", mounted => presenceMounted.set(mounted));

function Presence() {
  cleanup(startDesktopPresence(
    {
      openSession: target => host.post("openbitfun.presence", { action: "openSession", target }),
      openPetSettings: () => host.post("openbitfun.presence", { action: "openPetSettings" }),
      showMain: () => host.post("openbitfun.presence", { action: "showMain" }),
    },
    { force: true },
  ));
  return <Text>Presence harness</Text>;
}

function PresenceHarness() {
  return (
    <View style={{ flex: 1, backgroundColor: palette().canvas }}>
      <If when={presenceMounted()}><Presence /></If>
    </View>
  );
}

mount(PresenceHarness);
