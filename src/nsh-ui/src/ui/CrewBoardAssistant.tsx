import { effect, List, signal, Text, View, type InputRef } from "nsh";
import { AlertSurface, Button, Checkbox, Field, TabGroup, TextLabel, token } from "../../../../design-system/packages/nsh-ui/src/index";
import type { CrewAssistantButton, CrewAssistantCommand, CrewAssistantState, CrewAssistantTurn } from "../../../../packages/personal-whiteboard/src/crewAssistantChrome";
import { radii, space } from "../theme";
import { Icon } from "./icons";

type Send = (command: CrewAssistantCommand) => void;
const row = { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space.sm, minWidth: 0 } as const;
const warningGlyph = ["M12 9v4m0 4h.01M10.3 4.4 3 17a2 2 0 0 0 1.7 3h14.6a2 2 0 0 0 1.7-3L13.7 4.4a2 2 0 0 0-3.4 0Z"];

function AssistantNotice(props: { text: string; tone: "danger" | "warning" }) {
  return <AlertSurface title={props.text} message="" tone={props.tone} icon={warningGlyph} style={{ padding: space.sm }} />;
}

function AssistantButtons(props: { buttons: readonly CrewAssistantButton[]; send: Send }) {
  return <Each of={props.buttons} key={entry => entry.command.type}>{entry => <Button label={entry().label}
    size="sm" variant={entry().variant} disabled={entry().disabled} tooltip={entry().icon ? entry().label : undefined}
    testID={`crew-assistant-${entry().command.type}`} onPress={() => props.send(entry().command)}>
    <If when={entry().icon} else={<TextLabel size={12} style={{ color: token(entry().variant === "primary" ? "color.action.primary.content" : "color.content.primary") }}>{entry().label}</TextLabel>}>
      {icon => <Icon name={icon() === "trash" ? "trash" : icon()} size={14} color={token("color.content.primary")} />}
    </If>
  </Button>}</Each>;
}

function AssistantTurn(props: { turn: CrewAssistantTurn; detailsLabel: string; busy: boolean; send: Send }) {
  return <View style={{ gap: space.sm, paddingBottom: space.xxl, minWidth: 0 }}>
    <View style={{ alignSelf: "flex-end", maxWidth: "92%", padding: space.md, borderRadius: radii.md,
      backgroundColor: token("color.surface.subtle") }}><TextLabel size={13}>{props.turn.request}</TextLabel></View>
    <If when={props.turn.summary}>
      {summary => <If when={props.turn.error} else={<TextLabel size={13}>{summary()}</TextLabel>}>
        <AssistantNotice text={summary()} tone="danger" />
      </If>}
    </If>
    <If when={props.turn.changes.length > 0}>
      <View role="group" accessibilityLabel={props.detailsLabel} style={{ gap: space.sm }}>
        <Each of={props.turn.changes} key={change => change.id}>{change => <View style={{ gap: space.xs }}>
          <Checkbox checked={change().checked} disabled={props.busy} label={change().label} style={row}
            onCheckedChange={checked => props.send({ type: "chooseChange", turnId: props.turn.id, id: change().id, checked })} />
          <Each of={change().details}>{detail => <TextLabel tone="secondary" size={12}>{detail()}</TextLabel>}</Each>
        </View>}</Each>
      </View>
    </If>
    <If when={props.turn.buttons.length > 0 || props.turn.applied}>
      <View style={{ ...row, paddingTop: space.sm, borderTopWidth: props.turn.progress ? 0 : 1, borderColor: token("color.border.subtle"), justifyContent: "space-between" }}>
        <View style={row}>
          <AssistantButtons buttons={props.turn.buttons.filter(button => button.command.type === "copy")} send={props.send} />
          <If when={props.turn.applied}>{text => <View style={row}>
            <Icon name="check" size={14} color={token("color.content.secondary")} /><TextLabel tone="secondary" size={12}>{text()}</TextLabel>
          </View>}</If>
          <If when={props.turn.progress}>{text => <Text accessibilityLiveRegion="polite" style={{ color: token("color.content.secondary"), fontSize: 12 }}>{text()}</Text>}</If>
        </View>
        <View style={{ ...row, justifyContent: "flex-end" }}>
          <AssistantButtons buttons={props.turn.buttons.filter(button => button.command.type !== "copy")} send={props.send} />
        </View>
      </View>
    </If>
  </View>;
}

export function CrewBoardAssistant(props: { state: CrewAssistantState; send: Send; stacked: boolean }) {
  const draft = signal(props.state.prompt.value);
  let seen = props.state.prompt.sequence;
  let field: InputRef | null = null;
  effect(() => {
    const prompt = props.state.prompt;
    if (prompt.sequence === seen) return;
    seen = prompt.sequence;
    draft.set(prompt.value);
    if (prompt.focus) field?.focus();
  });

  return <View role="region" accessibilityLabel={props.state.title} testID="crew-board-assistant-panel"
    style={{ flex: 1, minHeight: 0, minWidth: 0, backgroundColor: token("color.surface.panel") }}>
    <List<CrewAssistantTurn> each={props.state.turns} keyExtractor={turn => turn.id} estimatedItemSize={160}
      accessibilityLabel={props.state.historyLabel} style={{ flex: 1, minHeight: 0 }}
      contentStyle={{ paddingHorizontal: space.md, paddingTop: space.lg }} header={<View style={{ gap: space.sm, paddingBottom: space.sm }}>
        <If when={props.state.clearButtons.length > 0}><View style={{ ...row, justifyContent: "flex-end" }}>
          <If when={props.state.clearMessage}>{message => <TextLabel size={12}>{message()}</TextLabel>}</If>
          <AssistantButtons buttons={props.state.clearButtons} send={props.send} />
        </View></If>
        <If when={props.state.error}>{message => <AssistantNotice text={message()} tone="danger" />}</If>
        <If when={props.state.notice}>{message => <AssistantNotice text={message()} tone="warning" />}</If>
      </View>}>
      {turn => <AssistantTurn turn={turn()} detailsLabel={props.state.detailsLabel} busy={props.state.busy} send={props.send} />}
    </List>
    <View style={{ gap: space.sm, padding: space.md, paddingBottom: props.stacked ? space.md : space.x5l,
      borderTopWidth: 1, borderColor: token("color.border.subtle") }}>
      <View style={{ gap: space.xs, padding: space.sm, borderRadius: radii.md, borderWidth: 1,
        borderColor: token("color.field.border"), backgroundColor: token("color.field.background") }}>
        <TabGroup label={props.state.scopeLabel} items={props.state.scopeOptions} value={props.state.scope} size="sm" variant="segmented"
          onChange={scope => props.send({ type: "scope", scope })} style={{ width: "100%", gap: space.xs }} />
        <Field label={props.state.promptLabel} testID="crew-assistant-prompt" inputRef={ref => { field = ref; }}
          placeholder={props.state.placeholder} value={draft()} multiline style={{ minHeight: 72, borderWidth: 0, paddingHorizontal: 0 }}
          onChange={text => { draft.set(text); props.send({ type: "prompt", text }); }} />
        <View style={{ ...row, justifyContent: "space-between" }}>
          <TextLabel tone="secondary" size={12} style={{ flex: 1 }}>{props.state.scopeDescription}</TextLabel>
          <Button label={props.state.sendLabel} size="sm" variant="primary" testID="crew-assistant-send" disabled={!props.state.canSend}
            onPress={() => props.send({ type: "submit", text: draft() })} />
        </View>
      </View>
      <TextLabel tone="secondary" size={12}>{props.state.modelLabel}</TextLabel>
      <If when={props.state.imageWarning}>{warning => <TextLabel tone="secondary" size={12}>{warning()}</TextLabel>}</If>
    </View>
  </View>;
}
