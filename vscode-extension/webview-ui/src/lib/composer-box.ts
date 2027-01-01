/** The message box of the view on screen (cards and rows hand the keyboard or a draft to it). */
export function composerBox(): HTMLTextAreaElement | null {
  return document.querySelector<HTMLTextAreaElement>('.r4-composer textarea');
}
