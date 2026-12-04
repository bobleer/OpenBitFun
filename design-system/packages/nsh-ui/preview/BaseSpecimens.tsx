import { signal, View, type JSX } from "nsh";
import * as ui from "../src/index";

export function baseSpecimens() {
  const open = signal(false);
  const chosen = signal("local");
  const message = signal("Draft");
  const width = signal(180);
  const color = signal(ui.token("color.accent.default"));
  const search = ["m21 21-4.4-4.4M18 11a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z"];
  const options = [{ value: "local", label: "Local workspace" }, { value: "remote", label: "Remote workspace" }];
  const items = options.map(option => ({ value: option.value, title: option.label }));
  const icon = () => <ui.Icon name="search" size="md" />;
  const button = (label: string, onPress = () => message.set(label)) => <ui.Button label={label} onPress={onPress} />;
  const text = (label: string) => <ui.TextLabel>{label}</ui.TextLabel>;
  const surface = (children: JSX.Element) => <View style={{ width: "100%", minWidth: 0, gap: 12 }}>{children}</View>;
  return {
    ActionCard: () => <ui.ActionCard label="Workspace settings" description="Configure editor and appearance" leading={icon()}
      onPress={() => message.set("Settings opened")} actions={button("Pin")} />,
    ActionItem: () => surface(<><ui.ActionItem label="Search workspace" leading={icon()} shortcut={<ui.KeyHint label="Ctrl+K" />}
      onPress={() => message.set("Search opened")} />{text(message())}</>),
    ActivityItem: () => <ui.ActivityItem title="Workspace created" description="The folder is ready to use." timestamp="10:42"
      leading={icon()} status={<ui.StatusPill tone="success" label="Ready" />} />,
    Alert: () => <ui.Alert title="Unable to save" message="Choose a writable folder and retry." tone="danger" actions={button("Retry")} />,
    Avatar: () => <ui.Avatar name="Open BitFun" size={40} />,
    Button: () => surface(<View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
      <ui.Button label="Save" variant="primary" onPress={() => message.set("Saved")} />
      <ui.Button label="Cancel" variant="outline" onPress={() => message.set("Cancelled")} />
      <ui.Button label="Share" variant="fill" loading onPress={() => {}} />
      {text(message())}
    </View>),
    Capsule: () => <ui.Capsule label="Workspace" layout="split" splitSizing="content" onPress={() => message.set("Workspace opened")}
      action={{ label: "Change", onPress: () => message.set("Change workspace") }} />,
    Card: () => <ui.Card><ui.CardHeader title="Workspace" description="Project access and preferences" leading={icon()} />
      <ui.CardBody>{text("Manage the shared workspace")}</ui.CardBody><ui.CardFooter>{button("Manage")}</ui.CardFooter></ui.Card>,
    Checkbox: () => <ui.Checkbox label="Show hidden files" description="Includes files whose names begin with a dot." testID="demo-checkbox" />,
    ColorPicker: () => <ui.ColorPicker value={color()} onChange={color.set} labels={{ color: "Accent color", palette: "Colors", edit: "Edit HEX", apply: "Apply", lightness: "Lightness" }} />,
    Composer: () => <ui.Composer variant="form" editor={<ui.Input label="Message" value={message()} onValueChange={message.set} />} startActions={button("Attach")}
      endActions={button("Send", () => message.set(""))} />,
    Combobox: () => surface(<><ui.Combobox label="Workspace" options={options} placeholder="Select a workspace" clearable clearLabel="Clear"
      testID="demo-combo" onValueChange={value => message.set(value ?? "Cleared")} />{text(message())}</>),
    ConfirmDialog: () => surface(<>{button("Remove workspace", () => open.set(true))}
      <ui.ConfirmDialog title="Remove workspace" message="Remove the workspace from your list?" open={open()} type="danger"
        onConfirm={() => { message.set("Workspace removed"); }} onOpenChange={open.set} confirmText="Remove" cancelText="Cancel" />{text(message())}</>),
    Disclosure: () => <ui.Disclosure label="Advanced settings" open={open()} onChange={open.set}>{text("Advanced preferences")}</ui.Disclosure>,
    Empty: () => <ui.Empty title="No workspaces" description="A workspace starts with a folder." icon={icon()} actions={button("Add folder")} />,
    Field: () => <ui.Field label="Workspace name" description="Use a name that identifies the project." required>
      <ui.Input label="Workspace name" defaultValue="OpenBitFun" />
    </ui.Field>,
    FieldGroup: () => <ui.FieldGroup title="Workspace" description="Settings for this project" actions={button("Learn more")}>
      <ui.Field label="Name" value={message()} onChange={message.set} />
    </ui.FieldGroup>,
    Icon: () => <ui.Icon name="search" label="Magnifying glass" size="lg" />,
    IconButton: () => <ui.IconButton label="Search" paths={search} size="md" variant="outline" shape="circle" onPress={() => message.set("Search opened")} />,
    Input: () => <ui.Input label="Workspace" placeholder="Enter a name" prefix={icon()} testID="demo-input" />,
    KeyHint: () => <View style={{ alignItems: "flex-start" }}><ui.KeyHint label="Ctrl+K" /></View>,
    LauncherButton: () => <ui.LauncherButton label="Open workspace" leading={icon()} onPress={() => message.set("Workspace opened")} />,
    Listbox: () => surface(<><ui.Listbox label="Workspace" value={[chosen()]} options={options} onValueChange={next => chosen.set(next[0])}
      style={{ maxHeight: 160 }} />{text("Selected " + chosen())}</>),
    LoadingState: () => <ui.LoadingState label="Loading workspace" />,
    Menu: () => <ui.Menu label="Workspace menu" trigger={button("Open menu")} items={[
      { id: "open", label: "Open workspace", onSelect: () => chosen.set("local") }, { id: "line", separator: true },
      { id: "preferences", label: "Preferences", items: [{ id: "theme", label: "Appearance", onSelect: () => message.set("Appearance") }] },
    ]} />,
    Dialog: () => surface(<>{button("Open details", () => open.set(true))}<ui.Dialog open={open()} title="Workspace details"
      description="The selected workspace is ready." onOpenChange={open.set} footer={button("Close", () => open.set(false))}>{text("Local workspace")}</ui.Dialog></>),
    MultiSelect: () => <ui.MultiSelect label="Workspaces" options={options} defaultValue={["local"]} selectAllLabel="Select all"
      clearable clearLabel="Clear" selectionSummary={count => `+${count}`} />,
    NavigationPanel: () => <ui.NavigationPanel label="Workspace navigation" header={<ui.NavigationItem label="Search" leading={icon()} onPress={() => {}} />}
      footer={button("Settings")} style={{ maxHeight: 230 }}><ui.NavigationPanelSection title="Workspaces">
      <Each of={options} key={option => option.value}>{option => <ui.NavigationItem label={option().label} selected={chosen() === option().value}
        onPress={() => chosen.set(option().value)} />}</Each>
    </ui.NavigationPanelSection></ui.NavigationPanel>,
    NumberInput: () => <ui.NumberInput label="Concurrent tasks" defaultValue={2} min={1} max={8} incrementLabel="More" decrementLabel="Fewer" />,
    NumberBadge: () => <ui.NumberBadge value={8} label="Eight sessions" />,
    PageHeader: () => <ui.PageHeader title="Workspaces" description="Folders available to this device" action={button("Add workspace")} />,
    SetupWizard: () => <ui.SetupWizard title="New workspace" guideLabel="Setup" step={{ progress: "1 / 2", label: "Name",
      title: "Identify the workspace", description: "Use the project name or its folder name." }} footer={button("Next")}>
      <ui.Input label="Workspace name" defaultValue="OpenBitFun" />
    </ui.SetupWizard>,
    Radio: () => <ui.Radio label="Use the local workspace" description="Files remain on this device." />,
    RollingText: () => surface(<><ui.RollingText text={message()} behavior="marquee" marqueeActive style={{ maxWidth: 180 }} />
      {button("Switch the workspace name", () => message.set(message() === "Draft" ? "A workspace name that extends beyond its available space" : "Draft"))}</>),
    ShimmerText: () => <ui.ShimmerText text="Searching files" />,
    ScrollArea: () => <ui.ScrollArea edgeFade scrollbarVisibility="always" style={{ height: 120 }} contentStyle={{ gap: 8 }}>
      <Each of={Array.from({ length: 12 }, (_, index) => `Workspace ${index + 1}`)}>{value => text(value())}</Each>
    </ui.ScrollArea>,
    SplitView: () => <ui.SplitView primary={text("Conversation")} secondary={text("Workspace files")} rightSize={width()}
      onRightSizeChange={width.set} dividerLabel="Resize workspace files" minRightSize={100} minLeftSize={100} style={{ height: 160 }} />,
    SearchField: () => <ui.SearchField label="Workspace search" defaultValue="Project" clearLabel="Clear search" shortcut="Ctrl+K" />,
    SegmentedControl: () => <ui.SegmentedControl label="Workspace scope" options={options} value={chosen()} onValueChange={chosen.set} />,
    Select: () => <ui.Select label="Workspace" items={items} value={chosen()} onChange={chosen.set} />,
    Sheet: () => surface(<>{button("Show workspace", () => open.set(true))}<ui.Sheet open={open()} title="Workspace" onOpenChange={open.set}
      footer={button("Close", () => open.set(false))}>{text("Available folders")}</ui.Sheet></>),
    StatusPill: () => <ui.StatusPill label="Available" tone="success" />,
    Spinner: () => <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}><ui.Spinner label="Loading" />
      <ui.Spinner label="Sending" variant="bars" /><ui.Spinner label="Refreshing" variant="ring" /></View>,
    ThinkingIndicator: () => <ui.ThinkingIndicator label="Thinking" />,
    Switch: () => <ui.Switch label="Show workspace badge" testID="demo-switch" />,
    TabGroup: () => <ui.TabGroup label="Workspace views" items={options} value={chosen()} onChange={chosen.set} />,
    Textarea: () => <ui.Textarea label="Description" defaultValue="A shared workspace" hint="Shown on the workspace list" showCount maxLength={120} />,
    Toolbar: () => <ui.Toolbar label="Workspace tools" leading={button("Search")} center={text("OpenBitFun")} trailing={button("Settings")} bordered />,
    Tooltip: () => <ui.Tooltip interactive content={text("Search names and contents")}>{button("Search")}</ui.Tooltip>,
    VoiceCallPanel: () => <ui.VoiceCallPanel title="Voice conversation" userTranscript="Open my workspace" assistantTranscript="The workspace is ready"
      labels={{ back: "Back", close: "Close", mute: "Mute", unmute: "Unmute", settings: "Settings", end: "End call" }}
      onBack={() => open.set(false)} onClose={() => open.set(false)} onToggleMute={() => open.set(!open())} muted={open()}
      onOpenSettings={() => message.set("Audio settings")} onEnd={() => message.set("Call ended")} status={message()} style={{ height: 540 }} />,
    OpenBitFunSolidMark: () => <ui.OpenBitFunSolidMark label="OpenBitFun" />,
    OpenBitFunAppIcon: () => <ui.OpenBitFunAppIcon label="OpenBitFun app icon" />,
    OpenBitFunMark: () => <ui.OpenBitFunMark label="OpenBitFun outline" motion="breathe" />,
    OpenBitFunBrandMotion: () => <ui.OpenBitFunBrandMotion label="OpenBitFun brand motion" />,
    SubagentHatch: () => surface(<><ui.SubagentHatch id="robot-04" size={120} phase={open() ? "ready" : "incubating"} />
      {button("Hatch", () => open.set(true))}</>),
    VoiceParticleLogo: () => <ui.VoiceParticleLogo label="OpenBitFun voice particles" />,
  } as const;
}
