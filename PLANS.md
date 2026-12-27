# Side Chat — ExecPlan

Living plan for `hermes-side-chat`. Update this file as work proceeds.

## Goal

A Hermes Desktop plugin that opens an ephemeral side chat attached to the
current chat. The side chat sees the full transcript of that chat, has no
tools, and never appears in the chats sidebar.

## Current state (v0.1.0)

- `desktop/plugin.js` is a fork of `answer-summary` (MIT). It registers a
  **Side chat** button in `composer.bottom` and the side-chat pane.
- The plugin opens the pane through `host.openWorkspace('discuss-side', ...)`
  with `dock: { pane: 'workspace', pos: 'right' }`.
- The side session is created with `session.create` and `hidden: true`,
  `toolsets: []`. The prompt starts with a discussion-only instruction.
- The seed is the last 80 messages of the parent, up to 25000 characters, read
  from `session.history`. Tool rows appear as one line: tool name plus a short
  preview of its arguments or result.
- The seed refreshes on every turn: the plugin re-reads the parent history and
  adds only the rows that are new since the last read.
- No local storage is used. Store reads return `{}` and saves are no-ops.
- `onClose` of the pane calls `discardSideChat`: it drops the chat from memory,
  closes the live session, then deletes its stored row (`session.delete`). It
  runs after the close settles, because `session.delete` refuses a live
  session.
- Removed from the fork: the summary bubble (`composer.top`), the catch-up recap,
  the summary/recap caches, the resume dialog, the side-chat manager, the Copy
  hand-back button, the LLM title generation, and all dead code.

### Verified

- `node --input-type=module --check < desktop/plugin.js` passes.
- A stubbed-SDK loader check registers one contribution (`discuss-launcher` in
  `composer.bottom`) and no `composer.top` contribution.
- The gateway source confirms `hidden: true` keeps a session out of the default
  `session.list` result, and that `toolsets: []` is honoured on
  `session.create`.

- The plugin loads and runs in Desktop: the owner used it in a live chat
  (button visible, pane opened, answers came back). The desktop log does not
  record a load line for a disk plugin, so the log is not evidence either way.

### Root cause of the empty seed (fixed)

A side chat opened at 13:33:13 got no `Session context` block, so it answered
"I don't have that context here". The parent chat hit a context compression at
13:33:09 (log: "Reached maximum iterations (16). Requesting summary..."), five
seconds before the side chat read `session.history` at open time. The plugin
now retries the read on the first send when the open-time seed is empty
(`loadSeedOnDemand`).

### Not verified yet

- Closing the pane after the switch from `session.archive` to
  `session.delete`: that the row is gone and the Chats list did not change.
- That the seed refresh picks up new main-chat messages in a real turn.
- That a side-chat turn makes no tool calls.
- The new code paths have been checked by syntax, lint, and a stubbed-SDK
  harness, but not in the running app.

## Next steps

1. Reload the plugin in Desktop and run one side chat: check the seed text, the
   tool lines, and a second turn after the main chat advances.
2. Close the pane and confirm the hidden session row is deleted.
3. Add a screenshot to `docs/` and link it in the README. Do not show private
   data in the screenshot.
4. Publish a new version after the checks pass.

## Constraints

- Plain ESM. No build step. No JSX syntax in `desktop/plugin.js`.
- Imports only from `@hermes/plugin-sdk`, `react`, and `react/jsx-runtime`.
- No prototype patching, no `eval`, no DOM scraping of core UI (catalog rule 8).
- Credentials come through Hermes, never from files (catalog rule 11).
