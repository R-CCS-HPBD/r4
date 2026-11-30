/**
 * The setup overlays of the classic shell, mounted unchanged in shell2
 * (plan 2026-11-24 UI-D2: "Palette, slash picker, connect wizard, venue
 * picker, remote source picker, web access, search-server offer, start
 * research, rewind, citation/context previews, tour, quit — mounted unchanged at
 * first; restyled after the flip"). Each opens on its classic store flag,
 * which the frozen dispatcher sets; each takes the keys through its own
 * focused input (`components/key-trap.tsx`). Quit is shell2's own (Ctrl+C
 * twice, `/quit`), so the quit dialog is not mounted.
 *
 * This module imports the classic store and components: `overlays.tsx`
 * loads it only after the classic machinery is loaded (`classic.ts`).
 */

import { CitationPreviewOverlay } from "../../components/citation-preview-overlay";
import { CommandPaletteOverlay } from "../../components/command-palette";
import { ContextPopupOverlay } from "../../components/context-popup-overlay";
import { closeContextPopup, contextPopupOpen } from "../../lib/context-popup";
import { ConnectWizardOverlay } from "../../components/connect-wizard-overlay";
import { RemoteSourcePickerOverlay } from "../../components/remote-source-picker-overlay";
import { RewindOverlay } from "../../components/rewind-overlay";
import { SearchServerOfferOverlay } from "../../components/search-server-offer-overlay";
import { SlashPickerOverlay } from "../../components/slash-picker";
import { StartResearchOverlay } from "../../components/start-research-overlay";
import { TourWizardOverlay } from "../../components/tour-wizard";
import { VenuePickerOverlay } from "../../components/venue-picker-overlay";
import { WebAccessOverlay } from "../../components/web-access-overlay";
import { workspace } from "../../stores";
import type { OverlayEntry } from "./overlays";

export const CLASSIC_OVERLAYS: readonly OverlayEntry[] = [
  { name: "palette", open: () => workspace.commandPaletteOpen, view: CommandPaletteOverlay },
  { name: "slash picker", open: () => workspace.slashPickerOpen, view: SlashPickerOverlay },
  { name: "venue picker", open: () => workspace.venuePickerOpen, view: VenuePickerOverlay },
  { name: "remote source picker", open: () => workspace.remoteSourcePickerOpen, view: RemoteSourcePickerOverlay },
  { name: "web access", open: () => Boolean(workspace.webAccessPrompt), view: WebAccessOverlay },
  { name: "search server offer", open: () => Boolean(workspace.searchServerOffer), view: SearchServerOfferOverlay },
  { name: "start research", open: () => Boolean(workspace.startResearch), view: StartResearchOverlay },
  { name: "connect wizard", open: () => Boolean(workspace.connectWizard), view: ConnectWizardOverlay },
  { name: "rewind", open: () => workspace.rewindMenuOpen, view: RewindOverlay },
  { name: "citation preview", open: () => Boolean(workspace.citationPreview), view: CitationPreviewOverlay },
  { name: "context popup", open: contextPopupOpen, view: ContextPopupOverlay, close: closeContextPopup },
  { name: "tour", open: () => workspace.tourOpen, view: TourWizardOverlay },
];
