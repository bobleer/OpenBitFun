import { useState } from 'react';
import { Target, Users, History, ScanEye, Clock, FolderSearch, GitBranch, Route, GitPullRequest, PanelsTopLeft, RefreshCw, Upload, Workflow, AppWindow } from 'lucide-react';
import {
  GoalToolCard, AgentRosterToolCard, SessionHistoryToolCard, ImageAnalysisToolCard, TimeToolCard,
  McpResourceToolCard, WorktreeToolCard, PortForwardToolCard, ReviewPlatformToolCard,
  FrontendWorkbenchToolCard, MiniAppFinalizeToolCard, MarketplacePublishToolCard, PlaybookToolCard,
  DesktopCardToolCard,
} from '@openbitfun/ui/flow-chat';
import { toolsForComponent } from '@openbitfun/flow-chat-presentation/registry';
import { useI18n } from '../i18n';
import { semanticToolExample } from './semanticToolExample';
import type { FlowChatPreviewDefinition } from './FlowChatPreviewRegistry';

const views = { GoalToolCard, AgentRosterToolCard, SessionHistoryToolCard, ImageAnalysisToolCard, TimeToolCard,
  McpResourceToolCard, WorktreeToolCard, PortForwardToolCard, ReviewPlatformToolCard,
  FrontendWorkbenchToolCard, MiniAppFinalizeToolCard, MarketplacePublishToolCard, PlaybookToolCard, DesktopCardToolCard };
type Name = keyof typeof views;
const icons = { GoalToolCard: Target, AgentRosterToolCard: Users, SessionHistoryToolCard: History,
  ImageAnalysisToolCard: ScanEye, TimeToolCard: Clock, McpResourceToolCard: FolderSearch, WorktreeToolCard: GitBranch,
  PortForwardToolCard: Route, ReviewPlatformToolCard: GitPullRequest, FrontendWorkbenchToolCard: PanelsTopLeft,
  MiniAppFinalizeToolCard: RefreshCw, MarketplacePublishToolCard: Upload, PlaybookToolCard: Workflow,
  DesktopCardToolCard: AppWindow };

function SemanticPreview({ component, interactive, specimen, state }: Parameters<FlowChatPreviewDefinition['render']>[0] & { component: Name }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(state === 'expanded' || state === 'error');
  const tool = specimen?.tool ?? toolsForComponent(component)[0] ?? component;
  const props = {
    ...semanticToolExample(component, tool, state, t), isExpanded: expanded,
    onToggle: interactive ? () => setExpanded(value => !value) : undefined,
  };
  if (component === 'AgentRosterToolCard') return <AgentRosterToolCard {...props} deleting={tool === 'AgentDelete'} />;
  if (component === 'MarketplacePublishToolCard') return <MarketplacePublishToolCard {...props} />;
  if (component === 'McpResourceToolCard') return <McpResourceToolCard {...props} kind={tool === 'ReadMCPResource' ? 'resource'
    : tool === 'GetMCPPrompt' ? 'prompt' : tool === 'ListMCPPrompts' ? 'prompts' : 'resources'} />;
  const View = views[component];
  return <View {...props} />;
}

function definition(component: Name): FlowChatPreviewDefinition { return {
  attention: 'adaptive', icon: icons[component], section: 'tool-card',
  codeSample: () => `<${component} status={status} action={label} fields={fields} isExpanded={expanded} onToggle={toggle} />`,
  render: options => <SemanticPreview {...options} component={component} />,
  specimens: toolsForComponent(component).map(tool => ({ tool })),
}; }

export const semanticToolCardPreviews = {
  GoalToolCard: definition('GoalToolCard'), AgentRosterToolCard: definition('AgentRosterToolCard'),
  SessionHistoryToolCard: definition('SessionHistoryToolCard'), ImageAnalysisToolCard: definition('ImageAnalysisToolCard'),
  TimeToolCard: definition('TimeToolCard'), McpResourceToolCard: definition('McpResourceToolCard'),
  WorktreeToolCard: definition('WorktreeToolCard'), PortForwardToolCard: definition('PortForwardToolCard'),
  ReviewPlatformToolCard: definition('ReviewPlatformToolCard'), FrontendWorkbenchToolCard: definition('FrontendWorkbenchToolCard'),
  MiniAppFinalizeToolCard: definition('MiniAppFinalizeToolCard'), MarketplacePublishToolCard: definition('MarketplacePublishToolCard'),
  PlaybookToolCard: definition('PlaybookToolCard'), DesktopCardToolCard: definition('DesktopCardToolCard'),
} satisfies Record<Name, FlowChatPreviewDefinition>;
