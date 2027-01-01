// Entry of the test bundle that renders webview components to markup
// (webview-render.mjs). Not part of the extension or the webview build.
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AskCards from '@/components/AskCards';
import Composer from '@/components/Composer';
import HelpOverlay from '@/components/HelpOverlay';
import SystemTab from '@/components/SystemTab';
import { ComposerNotice, ModelSelect } from '@/components/composer-parts';
import MessageBubble from '@/components/MessageBubble';
import SessionDock from '@/components/SessionDock';
import SessionList from '@/components/SessionList';
import ProjectFailure, { useProjectAsks } from '@/components/ProjectFailure';
import StatusBar from '@/components/StatusBar';
import StudioFrame from '@/components/StudioFrame';
import TopBar from '@/components/TopBar';
import TopBarMore from '@/components/TopBarMore';
import { TOPBAR_ACTIONS } from '@/lib/topbar-layout';
import { StateProviderForTest, applyEventForTest, initialStateForTest, type AppState, type TranscriptEntry } from '@/state/store';

export { applyEventForTest, initialStateForTest };
// From one bundle, so the action posts through the bridge the test wired.
export { initBridge } from '@/lib/acp-bridge';
export { restartAgent } from '@/lib/actions';

function over(state: AppState, element: ReactElement): string {
  return renderToStaticMarkup(<StateProviderForTest state={state}>{element}</StateProviderForTest>);
}

export const renderTopBar = (state: AppState): string => over(state, <TopBar />);
export const renderStatusBar = (state: AppState): string => over(state, <StatusBar />);
export const renderComposer = (state: AppState): string => over(state, <Composer />);
export const renderNotice = (text: string, inFooter: boolean): string =>
  renderToStaticMarkup(<ComposerNotice text={text} actions={[{ label: 'Restart agent', run: () => undefined }]} inFooter={inFooter} />);
export const renderSessionList = (state: AppState): string => over(state, <SessionList />);
export const renderMore = (word: boolean): string =>
  renderToStaticMarkup(<TopBarMore actions={[...TOPBAR_ACTIONS]} word={word} onRun={() => undefined} />);
export const renderAskCards = (state: AppState): string => over(state, <AskCards />);
export const renderSessionDock = (state: AppState): string => over(state, <SessionDock />);
export const renderEntry = (state: AppState, entry: TranscriptEntry, sessionId: string): string =>
  over(state, <MessageBubble entry={entry} sessionId={sessionId} />);
export const renderHelp = (state: AppState): string => over(state, <HelpOverlay onClose={() => undefined} />);
export const renderSystemTab = (state: AppState): string => over(state, <SystemTab />);
export const renderModelSelect = (options: { id: string; label: string; status: string }[], emptyReason: string): string =>
  renderToStaticMarkup(<ModelSelect model={{ selected: '', options, change: () => undefined, emptyReason }} blocked={null} />);
// Studio itself needs a canvas; its frame and its project card's failure line do not.
export const renderStudioFrame = (state: AppState): string =>
  over(state, <StudioFrame><div className="r4-studio">Research projects</div></StudioFrame>);
function StudioProjectFailure(): ReactElement {
  return <ProjectFailure failure={useProjectAsks('studio', () => undefined).failure} />;
}
export const renderStudioProjectFailure = (state: AppState): string => over(state, <StudioProjectFailure />);
