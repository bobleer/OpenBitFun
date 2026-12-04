import { mount, Text, View, type JSX } from "nsh";
import type { CrewAssistantState } from "../../../../packages/personal-whiteboard/src/crewAssistantChrome";
import { SpaceFrameSession } from "../../src/spaceFrame";
import { CrewBoardShell } from "../../src/ui/CrewBoardChrome";

function WhiteboardFixture(): JSX.Element {
  const session = new SpaceFrameSession("builtin-mind-map", null, {
    invoke: async () => null,
    deliver: (message: unknown) => {
      const event = message as { event: string; payload: { action?: { type: string; title?: string }; command?: { type: string; text?: string } } };
      if (event.event === "whiteboard:chrome-action") {
        const action = event.payload.action;
        session.crewChrome.update(state => {
          if (!state) return null;
          if (action?.type === "create") return { ...state, rename: { kind: "create", title: "", busy: false } };
          if (action?.type === "submitName" && action.title) return { ...state, rename: null, boards: [{ id: "board", title: action.title }] };
          if (action?.type === "toggleAssistant") return { ...state, assistantOpen: !state.assistantOpen };
          return state;
        });
      }
      if (event.event === "whiteboard:assistant-action") {
        const command = event.payload.command;
        session.crewAssistant.update(state => {
          if (!state) return null;
          if (command?.type === "prompt") return { ...state, canSend: Boolean(command.text) };
          if (command?.type === "submit" && command.text) return {
            ...state, canSend: false, prompt: { value: "", sequence: 1, focus: false },
            turns: [{ id: "turn", request: command.text, summary: "Proposal ready", error: false, changes: [], buttons: [] }],
          };
          return state;
        });
      }
    },
  });
  const panel: CrewAssistantState = {
    boardId: "board", title: "Whiteboard AI", historyLabel: "History", detailsLabel: "Changes", clearMessage: "", clearButtons: [],
    error: "", notice: "", turns: [], scope: "board", scopeLabel: "Ask about", scopeOptions: [{ value: "board", label: "Whole board", disabled: false }],
    scopeDescription: "The board is empty", prompt: { value: "", sequence: 0, focus: false }, promptLabel: "Message", placeholder: "Ask about this board",
    sendLabel: "Send", canSend: false, busy: false, modelLabel: "Fixture model", imageWarning: "",
  };
  session.status.set("ready");
  session.crewChrome.set({ activeId: "board", boards: [{ id: "board", title: "Notes" }], assistantOpen: false, rename: null,
    status: "Saved", saveFailed: false, labels: { board: "Board name", add: "New whiteboard", retry: "Retry", export: "Export", assistant: "Whiteboard AI",
      cancel: "Cancel", confirm: "Confirm", svg: "SVG", png: "PNG", excalidraw: "Excalidraw" } });
  session.crewAssistant.set(panel);
  return <CrewBoardShell session={session}><View style={{ flex: 1 }}><Text>Drawing</Text></View></CrewBoardShell>;
}

mount(() => <WhiteboardFixture />);
