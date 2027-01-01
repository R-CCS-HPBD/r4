/**
 * Chat welcome lines — honest for demo, light for live (no plumbing TMI).
 */

export function welcomeChatContent(opts: { demoMode: boolean }): string {
  if (opts.demoMode) {
    return "Hi — I'm R4. Demo mode: no model is connected and everything shown is sample data. I won't create plans, index files, or update Tasks/Knowledge. /tour gives a guided run.";
  }
  return "Hi — I'm R4. Ask a question, or type /tour for a guided run. /help shows keys and commands; Ctrl+P searches every command.";
}

export const WELCOME_MESSAGE_ID = "welcome";
