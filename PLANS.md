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
- The seed is the last 80 messages of the parent, up to 40000 characters. It is
  read from `session.history` when the side chat opens.
- No local storage is used. Store reads return `{}` and saves are no-ops.
- `onClose` of the pane calls `discardSideChat`: it drops the chat from memory,
  closes the live session, and archives the hidden row.
- Removed from the fork: the summary bubble (`composer.top`), the catch-up recap,
  the summary/recap caches, the resume dialog, and the side-chat manager.

### Verified

- `node --input-type=module --check < desktop/plugin.js` passes.
- A stubbed-SDK loader check registers one contribution (`discuss-launcher` in
  `composer.bottom`) and no `composer.top` contribution.
- The gateway source confirms `hidden: true` keeps a session out of the default
  `session.list` result, and that `toolsets: []` is honoured on
  `session.create`.

### Not verified yet

- The plugin has not been loaded in the running Desktop app. The app was
  started before the plugin folder existed, and the log showed no load line.
- The end-to-end flow (click, pane opens, answer comes back, close discards)
  is untested in the UI.

## Next steps

1. Load the plugin in Desktop (Ctrl+K → Reload desktop plugins) and confirm
   the **Side chat** button shows in the composer strip.
2. Send one side-chat message. Confirm that the answer arrives and that the
   side chat has no tool calls.
3. Close the pane. Confirm the hidden session is archived and the Chats list
   did not change.
4. Fix the dead-code warnings (`clip`, unused style objects) and remove them.
5. Decide whether the seed should refresh on every turn, so the side chat sees
   new main-chat messages after it opened.
6. Decide whether closing the pane should delete the hidden row instead of
   archiving it.
7. Add a screenshot to `docs/` and link it in the README.

## Constraints

- Plain ESM. No build step. No JSX syntax in `desktop/plugin.js`.
- Imports only from `@hermes/plugin-sdk`, `react`, and `react/jsx-runtime`.
- No prototype patching, no `eval`, no DOM scraping of core UI (catalog rule 8).
- Credentials come through Hermes, never from files (catalog rule 11).
