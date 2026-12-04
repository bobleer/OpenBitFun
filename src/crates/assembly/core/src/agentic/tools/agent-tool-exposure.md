## Current Tool Default Exposure States and Agent Overrides

This document describes the statically registered product tools. The registry
order and names come from `product_runtime/materialization.rs`; a tool may still
be unavailable when its owning Cargo feature is not selected.

Notes:

- `Default state` comes from `Tool::default_exposure()`. Tools that do not
  implement that method inherit `Direct` from the tool framework.
- `Overriding agents` lists built-in agents whose
  `tool_exposure_overrides()` explicitly changes the tool's default. An
  override matters only when the agent already allows that tool.
- Agent IDs in this document are the registry IDs, such as `CodeReview` and
  `ReviewWorker`.
- Custom subagents do not currently support independent exposure overrides and
  inherit each tool's default behavior.
- Dynamically registered MCP tools default to `Deferred`; they are discovered
  at runtime and are not enumerated in the built-in table below.
- Pages defaults expose `PageManage`. Legacy `PagePublish`, `PageDeploy`, `Task`, `GetTime`, `TodoWrite`, `Playbook`, and `analyze_image` are retired from the active product tool registry (legacy mode configs canonicalize `Task` -> `AgentSpawn`/`AgentWait`, `PagePublish`/`PageDeploy` -> `PageManage`, and `analyze_image` -> `view_image`).
- When `ai.enable_deferred_tool_loading=false`, all allowed tools are exposed as
  `Direct`, and `GetToolSpec` plus `CallDeferredTool` are removed from the
  model-visible manifest.

## Tool Exposure Table

| Tool | Default state | Overriding agents | Override state |
|---|---|---|---|
| `LS` | Direct | None | - |
| `Read` | Direct | None | - |
| `view_image` | Direct | None | - |
| `generate_image` | Deferred | None | - |
| `Glob` | Direct | None | - |
| `Grep` | Direct | None | - |
| `Write` | Direct | None | - |
| `Edit` | Direct | None | - |
| `Delete` | Direct | None | - |
| `GenOfficeFile` | Deferred | None | - |
| `ExecCommand` | Direct | None | - |
| `WriteStdin` | Direct | None | - |
| `ExecControl` | Direct | None | - |
| `ListModels` | Deferred | None | - |
| `AgentSpawn` | Direct | None | - |
| `AgentFork` | Direct | None | - |
| `AgentSendInput` | Direct | None | - |
| `AgentControl` | Deferred | `Ultimate`, `SwarmPlanner` | Direct |
| `AgentList` | Deferred | `Ultimate`, `SwarmPlanner` | Direct |
| `AgentWait` | Direct | None | - |
| `LaunchReviewAgent` | Direct | `CodeReview` | Deferred |
| `FindSkill` | Direct | None | - |
| `Skill` | Direct | None | - |
| `AskUserQuestion` | Direct | None | - |
| `get_goal` | Deferred | None | - |
| `create_goal` | Deferred | None | - |
| `update_goal` | Deferred | None | - |
| `submit_code_review` | Direct | None | - |
| `GetToolSpec` | Direct | None | - |
| `CallDeferredTool` | Direct | None | - |
| `OpenBitFunControl` | Deferred | `OpenBitFun` | Direct |
| `GetFileDiff` | Deferred | `CodeReview`, `DeepReview`, `ReviewFixer`, `ReviewWorker`, `ReviewJudge`, `SwarmReviewer` | Direct |
| `ListWorkspaces` | Deferred | None | - |
| `SessionControl` | Deferred | None | - |
| `SessionMessage` | Deferred | None | - |
| `SessionHistory` | Deferred | None | - |
| `Cron` | Deferred | None | - |
| `PortForward` | Deferred | None | - |
| `DesktopCard` | Deferred | None | - |
| `NativeUI` | Deferred | None | - |
| `WebSearch` | Deferred | `DeepResearch`, `PaperWriting`, `ResearchSpecialist` | Direct |
| `WebFetch` | Deferred | `DeepResearch`, `PaperWriting`, `ResearchSpecialist` | Direct |
| `ListMCPResources` | Deferred | None | - |
| `ReadMCPResource` | Deferred | None | - |
| `ListMCPPrompts` | Deferred | None | - |
| `GetMCPPrompt` | Deferred | None | - |
| `Worktree` | Deferred | None | - |
| `ReviewPlatform` | Deferred | None | - |
| `InitMiniApp` | Deferred | None | - |
| `FinalizeMiniApp` | Deferred | None | - |
| `PublishMiniApp` | Deferred | None | - |
| `MiniAppBrowser` | Deferred | None | - |
| `FrontendWorkbench` | Deferred | None | - |
| `PageManage` | Deferred | None | - |
| `ControlHub` | Deferred | `ComputerUse` | Direct |
| `ComputerUse` | Deferred | `ComputerUse` | Direct |

## Agents With Override Policies

| Agent ID | Overrides |
|---|---|
| `ComputerUse` | `ComputerUse`: Direct; `ControlHub`: Direct |
| `Ultimate` | `AgentControl`: Direct; `AgentList`: Direct |
| `SwarmPlanner` | `AgentControl`: Direct; `AgentList`: Direct |
| `SwarmReviewer` | `GetFileDiff`: Direct |
| `DeepResearch` | `WebSearch`: Direct; `WebFetch`: Direct |
| `PaperWriting` | `WebSearch`: Direct; `WebFetch`: Direct |
| `ResearchSpecialist` | `WebSearch`: Direct; `WebFetch`: Direct |
| `OpenBitFun` | `OpenBitFunControl`: Direct |
| `CodeReview` | `GetFileDiff`: Direct; `LaunchReviewAgent`: Deferred |
| `DeepReview` | `GetFileDiff`: Direct |
| `ReviewFixer` | `GetFileDiff`: Direct |
| `ReviewWorker` | `GetFileDiff`: Direct |
| `ReviewJudge` | `GetFileDiff`: Direct |
