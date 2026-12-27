# Side Chat

Side Chat is a Hermes Desktop plugin. It puts a **Side chat** button in the
composer strip. Click it to open a docked side conversation attached to the chat
you are in. The side chat sees the transcript of that chat, answers in text
only, and leaves the main chat untouched.

Forked from [answer-summary](https://github.com/ArronPK/hermes-answer-summary)
(MIT). Side Chat keeps only the side conversation and drops the reply summary,
the catch-up recap, the hand-back copy, and all persistence.

## Screenshots

![Side chat docked beside the main chat](docs/img/side-chat-osmx.png)

The side chat runs in a docked pane on the right. It sees the main chat
transcript and answers in text.

![Side chat answering from the session context](docs/img/side-chat-working.png)

The seed line in this screenshot is from a temporary diagnostic. The released
plugin shows only the pane title.

## What it does

- **Attached to one chat.** The side chat seeds from the full transcript of the
  focused session: the last 80 messages, capped at 25000 characters. Each tool
  row appears as one line with the tool name and a short preview.
- **Text only.** The side session is created with `toolsets: []` and a
  discussion-only system prompt. It cannot call tools or search the web.
- **Ephemeral.** The side chat lives in memory. It writes nothing to local
  storage. When you close the pane, the plugin closes the side session and
  deletes its stored row. Nothing survives the tab.
- **Not in the sidebar.** The side session is created with `hidden: true`, so it
  never appears in the Chats list.
- **Live beside the main chat.** Both chats run at the same time. Each has its
  own composer and its own stream.
- **Model pick.** You can choose a different model for the side chat.

## Requirements

- Hermes Desktop v0.23.0 or newer.
- A configured model provider.

No Python dependencies, backend, API keys, or environment variables are required.

## Install

```bash
hermes plugins install https://github.com/pfpimenta/hermes-side-chat
```

Then enable it in **Settings → Plugins** if it is not on, and run
**Ctrl+K → Reload desktop plugins** (Cmd+K on macOS). The plugin lands in
`~/.hermes/desktop-plugins/side-chat/plugin.js`.

To try it before installing, copy `desktop/plugin.js` to
`~/.hermes/desktop-plugins/side-chat/plugin.js` and reload.

## Use

1. Open a chat that has at least one exchange.
2. Click **Side chat** in the composer strip.
3. A pane opens on the right. Ask your question.
4. Close the pane to discard the side chat.

## Limits and known issues

- Desktop only. The CLI and the messaging gateway do not load desktop plugins.
- The seed takes the last 80 messages and at most 25000 characters. Older
  turns are not included.
- The side chat reads the main chat again on every turn and adds only the
  messages that are new since the last read. The 80-message and 25000-character
  caps apply to that read too.
- The side chat uses the same provider and credentials as the main chat.
- Closing the pane closes the session and deletes its stored row. If the
  delete fails, an archived row may remain.

## Development

```
plugin.yaml          # manifest (hermes plugins install reads it)
desktop/plugin.js    # the desktop half; plain ESM, no build step
PLANS.md             # ExecPlan: current state and next work
AGENTS.md            # rules for agents working in this repo
```

`desktop/plugin.js` is plain ESM. The renderer loads it without a compiler, so
the UI uses `jsx()` / `jsxs()` calls, not JSX syntax. Imports come only from
`@hermes/plugin-sdk`, `react`, and `react/jsx-runtime`.

Check the file before you commit:

```bash
node --input-type=module --check < desktop/plugin.js
```

See [PLANS.md](PLANS.md) for the open work.

## License

MIT. See [LICENSE](LICENSE). The MIT notice of answer-summary is kept in the
same file.
