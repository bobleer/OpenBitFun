import { signal, Text, View, type JSX } from "nsh";
import { Button, Field, IconButton, MenuSurface, Modal, Select, ToolbarGroup, token, UiTheme } from "../../../../design-system/packages/nsh-ui/src/index";
import { crewBoardAppId, crewExportFormats, type CrewChromeAction, type CrewChromeState } from "../../../../packages/personal-whiteboard/src/crewChrome";
import type { SpaceFrameSession } from "../spaceFrame";
import { componentAppearance, space } from "../theme";
import { Icon, type IconName } from "./icons";
import { CrewBoardAssistant } from "./CrewBoardAssistant";

const centerRow = { flexDirection: "row", alignItems: "center", gap: space.sm } as const;

function ChromeButton(props: { icon: IconName; label: string; onPress: () => void; selected?: boolean; disabled?: boolean; id: string }) {
  return <IconButton label={props.label} testID={props.id} onPress={props.onPress} tooltip={props.label} selected={props.selected}
    size="sm" disabled={props.disabled} icon={<Icon name={props.icon} size={17} color={token("color.content.primary")} />} />;
}

function BoardNameDialog(props: { data: () => NonNullable<CrewChromeState["rename"]>; labels: CrewChromeState["labels"]; send: (action: CrewChromeAction) => void }) {
  const title = signal(props.data().title);
  const label = () => props.data().kind === "rename" ? props.labels.board : props.labels.add;
  const submit = () => { if (title().trim() && !props.data().busy) props.send({ type: "submitName", title: title() }); };
  const cancel = () => { if (!props.data().busy) props.send({ type: "cancelName" }); };
  return <Modal open label={label()} dismissible={!props.data().busy} testID="crew-board-name-dialog" onClose={cancel}
    style={{ width: 320, maxWidth: "90%", padding: space.xl, gap: space.md }}>
    <Text style={{ color: token("color.content.primary"), fontSize: 14 }}>{label()}</Text>
    <Field label={label()} testID="crew-board-name-field" autoFocus value={title()} onChange={title.set} onSubmit={submit} disabled={props.data().busy} />
    <View style={{ ...centerRow, justifyContent: "flex-end" }}>
      <Button label={props.labels.cancel} size="sm" disabled={props.data().busy} onPress={cancel} />
      <Button label={props.labels.confirm} size="sm" variant="primary" onPress={submit} loading={props.data().busy} disabled={!title().trim()} />
    </View>
  </Modal>;
}

function CrewBoardChrome(props: { session: SpaceFrameSession }) {
  const send = (action: CrewChromeAction) => props.session.sendCrewChromeAction(action);
  return <If when={props.session.status() === "ready" ? props.session.crewChrome() : null}>{data => <UiTheme.Provider value={componentAppearance()}>
    <View role="toolbar" accessibilityLabel={data().labels.board} testID="crew-board-chrome"
      style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: space.md, borderBottomWidth: 1, flexShrink: 0,
        borderColor: token("color.border.subtle"), backgroundColor: token("color.surface.workbench") }}>
      <ToolbarGroup gap="md">
        <Icon name="layout-grid" size={17} color={token("color.content.primary")} />
        <Select compact label={data().labels.board} value={data().activeId} items={data().boards.map(board => ({ value: board.id, title: board.title }))}
          onChange={id => send({ type: "choose", id })} style={{ maxWidth: "35%", minWidth: 32, flexShrink: 1 }} />
        <ChromeButton icon="edit" label={data().labels.board} id="crew-board-rename" onPress={() => send({ type: "rename" })} />
        <ChromeButton icon="plus" label={data().labels.add} id="crew-board-create" onPress={() => send({ type: "create" })} />
        <Text accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0, textAlign: "right", textOverflow: "ellipsis",
          numberOfLines: 1, color: token("color.content.secondary"), fontSize: 12 }}>{data().status}</Text>
        <If when={data().saveFailed}><Button label={data().labels.retry} size="sm" onPress={() => send({ type: "retrySave" })} /></If>
        <MenuSurface label={data().labels.export} trigger={<ChromeButton label={data().labels.export} icon="download" id="crew-board-export" onPress={() => {}} />}
          items={crewExportFormats.map(format => ({ id: format, label: data().labels[format], onSelect: () => send({ type: "export", format }) }))} />
        <ChromeButton icon="sparkles" label={data().labels.assistant} id="crew-board-assistant" selected={data().assistantOpen}
          onPress={() => send({ type: "toggleAssistant" })} />
      </ToolbarGroup>
    </View>
    <If when={data().rename}>{edit => <BoardNameDialog data={edit} labels={data().labels} send={send} />}</If>
  </UiTheme.Provider>}</If>;
}

export function CrewBoardShell(props: { session: SpaceFrameSession; children: JSX.Element }) {
  if (props.session.appId !== crewBoardAppId) return props.children;
  const width = signal(0);
  const stacked = () => width() <= 640;
  const assistant = () => {
    const current = props.session.crewAssistant();
    const chrome = props.session.crewChrome();
    return props.session.status() === "ready" && chrome?.assistantOpen && chrome.activeId === current?.boardId ? current : null;
  };
  return <View style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
    <CrewBoardChrome session={props.session} />
    <View style={{ flex: 1, minHeight: 0, minWidth: 0, flexDirection: stacked() ? "column" : "row" }}
      onLayout={event => width.set(event.bounds.size.width)}>
      <View style={{ flex: stacked() ? 3 : 1, minHeight: 0, minWidth: 0 }}>
        {props.children}
      </View>
      <If when={assistant()}>{data => <UiTheme.Provider value={componentAppearance()}>
        <View style={{ flex: stacked() ? 2 : undefined, width: stacked() ? undefined : 300, minHeight: 0,
          borderTopWidth: stacked() ? 1 : 0, borderLeftWidth: stacked() ? 0 : 1, borderColor: token("color.border.subtle") }}>
          <CrewBoardAssistant state={data()} stacked={stacked()} send={command => props.session.sendCrewAssistantAction(command)} />
        </View>
      </UiTheme.Provider>}</If>
    </View>
  </View>;
}
