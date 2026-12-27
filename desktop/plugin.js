/**
 * Side Chat — a docked side chat beside the main conversation.
 *
 * Forked from answer-summary: keeps the Discuss side chat (a hidden child
 * session seeded from the main session's context, opened in a docked pane)
 * and drops the summary bubble, the catch-up recap, and the summary cache.
 *
 * Plain ESM: loaded uncompiled. UI is jsx()/jsxs() calls, NOT JSX syntax.
 */

import {
  Button,
  COMPOSER_AREAS,
  host,
  MessageTextContent,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  surfaceModelSwitchConfirm,
  Textarea,
  useValue,
  writeClipboardText
} from '@hermes/plugin-sdk'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'side-chat'
const DISCUSSION_PREFIX =
  '[Discussion-only side session. Do not call tools. Do not modify files. Answer from the provided session context. If the context is insufficient, say so plainly.]\n\n'
const DISCUSSION_SEED_MAX_MESSAGES = 80
const DISCUSSION_SEED_MAX_CHARS = 40000




const HANDOFF_INSTRUCTIONS = [
  'You summarise a side discussion so it can be handed back to the main agent.',
  'The user may have only asked a question and received advice. Do NOT describe advice as a decision, agreement, or outcome unless the user explicitly said they agreed.',
  'Return plain text with these sections, each heading alone on its own line:',
  'USER ASKED',
  'SIDE SESSION ADVISED',
  'DECISIONS',
  'SUGGESTED NEXT ACTIONS',
  'CONFIRM WITH USER',
  'In DECISIONS, record only decisions the user explicitly stated. If the user did not decide anything, write exactly: None recorded.',
  'In SUGGESTED NEXT ACTIONS, list what the side session recommended, not what the user agreed to.',
  'In CONFIRM WITH USER, list the questions the main session should ask the user before acting, ideally as a Hermes questionnaire.',
  'Use 2-4 short bullets per section, each under 20 words. No preamble, no markdown symbols. Be concrete and preserve the distinction between the user and the assistant.'
].join(' ')


// ── live completion store ────────────────────────────────────────────────────
// message.complete gives us the final text without re-reading a long history.

// ── session recap cache ──────────────────────────────────────────────────────
function lastAssistantText(messages) {
  if (!Array.isArray(messages)) {
    return ''
  }
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]
    if (!m || m.role !== 'assistant') {
      continue
    }
    // session.history projects assistant rows as `text`; live payloads and
    // some older projections use `content`. Accept either.
    const raw =
      typeof m.text === 'string' && m.text.trim()
        ? m.text
        : typeof m.content === 'string'
          ? m.content
          : ''
    const text = raw.trim()
    if (!text || text.startsWith('[System:')) {
      continue
    }
    return text
  }
  return ''
}

function clip(text, limit) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value) {
    return ''
  }
  return value.length <= limit ? value : `${value.slice(0, limit).trimEnd()}…`
}

function messageText(m) {
  if (!m) {
    return ''
  }
  if (typeof m.text === 'string' && m.text.trim()) {
    return m.text.trim()
  }
  if (typeof m.content === 'string' && m.content.trim()) {
    return m.content.trim()
  }
  return ''
}

/** Compact, readable transcript for the recap model: user asks, assistant
 *  answers, and tool activity without full tool payloads. */
// ── UI ──────────────────────────────────────────────────────────────────────
const wrap = {
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  minWidth: 0,
  padding: '7px 9px',
  borderRadius: '10px',
  border: '1px solid color-mix(in srgb, var(--ui-accent) 20%, var(--ui-stroke-secondary))',
  background: 'color-mix(in srgb, var(--ui-accent) 6%, transparent)',
  color: 'var(--ui-text-secondary)',
  fontSize: '11.5px',
  lineHeight: 1.45
}

const head = {
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
  cursor: 'pointer',
  userSelect: 'none'
}

const label = {
  fontWeight: 600,
  letterSpacing: '0.01em',
  color: 'var(--ui-text-primary)',
  flexShrink: 0
}

const muted = {
  color: 'var(--ui-text-tertiary)'
}

const bodyCollapsed = {
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis',
  color: 'var(--ui-text-primary)',
  fontWeight: 500
}

const bodyExpanded = {
  overflow: 'auto',
  maxHeight: '180px',
  whiteSpace: 'pre-wrap',
  color: 'var(--ui-text-primary)',
  fontWeight: 500
}

const iconButton = {
  border: '1px solid var(--ui-stroke-secondary)',
  background: 'var(--ui-chat-bubble-opaque-background, var(--ui-bg-editor))',
  color: 'var(--ui-text-secondary)',
  cursor: 'pointer',
  padding: '1px 4px',
  borderRadius: '4px',
  fontSize: '12px',
  lineHeight: 1,
  minWidth: '18px',
  height: '18px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0
}

const summaryPill = {
  ...iconButton,
  fontSize: '10px',
  lineHeight: 1.2,
  padding: '1px 6px',
  borderRadius: '5px',
  whiteSpace: 'nowrap',
  minWidth: '68px',
  width: '68px',
  border: '1px solid color-mix(in srgb, var(--ui-accent) 42%, var(--ui-stroke-secondary))',
  background: 'color-mix(in srgb, var(--ui-accent) 30%, var(--ui-bg-editor))',
  color: 'var(--ui-text-primary)'
}

const iconStack = {
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  gap: '3px',
  flexShrink: 0
}

// ── discuss side chats ──────────────────────────────────────────────────────
// One branch per main session (or more, if the user chooses New). The side
// chat is a real child session: full parent transcript, its own model, its own
// turns. The pane is a right-docked plugin surface, not a core chat tile.
const launcherBar = {
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '2px 6px',
  flexShrink: 0
}

const launcherButton = {
  border: '1px solid var(--ui-stroke-secondary)',
  background: 'transparent',
  color: 'var(--ui-text-secondary)',
  cursor: 'pointer',
  padding: '2px 8px',
  borderRadius: '4px',
  fontSize: '11px',
  lineHeight: 1.4
}

const discussByParent = new Map(Object.entries(readDiscussStore()))
const discussChats = new Map()
const discussListeners = new Set()
let discussVersion = 0

function readDiscussStore() {
  return {}
}

function saveDiscussStore() {
  /* ephemeral: nothing persisted */
}

const discussRegistry = new Map(Object.entries(readDiscussRegistry()))

function readDiscussRegistry() {
  return {}
}

function saveDiscussRegistry() {
  /* ephemeral: nothing persisted */
}

function backfillDiscussRegistry() {
  /* ephemeral: no registry backfill */
}

backfillDiscussRegistry()

function emitDiscuss() {
  discussVersion += 1
  for (const fn of discussListeners) {
    try {
      fn()
    } catch {
      /* listener isolation */
    }
  }
}

function subscribeDiscuss(fn) {
  discussListeners.add(fn)
  return () => discussListeners.delete(fn)
}

function discussSnapshot() {
  return discussVersion
}

// Dialog/busy state shared by the summary bubble and the always-visible
// composer launcher. One dialog owner avoids two copies fighting over open.
const discussUi = { busy: false, error: '', dialog: null }
const discussUiListeners = new Set()
let discussUiVersion = 0

function emitDiscussUi() {
  discussUiVersion += 1
  for (const fn of discussUiListeners) {
    try {
      fn()
    } catch {
      /* listener isolation */
    }
  }
}

function subscribeDiscussUi(fn) {
  discussUiListeners.add(fn)
  return () => discussUiListeners.delete(fn)
}

function discussUiSnapshot() {
  return discussUiVersion
}

function setDiscussUi(patch) {
  Object.assign(discussUi, patch)
  emitDiscussUi()
}

function currentDiscussParent() {
  const sessionId = host.state.focusedSessionId.get()
  const storedId = host.state.focusedStoredSessionId.get()
  const profile = host.state.focusedSessionProfile.get()
  return {
    sessionId,
    storedId,
    profile,
    key: `${profile || ''}\u0000${storedId || sessionId || ''}`
  }
}

function latestRecapFor(parentKey) {
  return ''
}

/** Newest-biased seed from the LIVE session history. Tool-call-only assistant
 *  rows are skipped, so a 400-message working context collapses to the
 *  user/assistant conversation that matters for a decision side chat. */
function buildDiscussSeed(messages) {
  const rows = []
  for (const message of messages || []) {
    if (!message || (message.role !== 'user' && message.role !== 'assistant')) {
      continue
    }
    if (message.display_kind === 'hidden') {
      continue
    }
    const text = messageText(message).trim()
    if (!text || text.startsWith('[System:')) {
      continue
    }
    rows.push({ role: message.role, content: text })
  }
  const selected = []
  let used = 0
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (selected.length >= DISCUSSION_SEED_MAX_MESSAGES) {
      break
    }
    const row = rows[i]
    if (selected.length && used + row.content.length + 2 > DISCUSSION_SEED_MAX_CHARS) {
      break
    }
    selected.push(row)
    used += row.content.length + 2
  }
  selected.reverse()
  while (selected.length && selected[0].role !== 'user') {
    selected.shift()
  }
  return selected
}

function cleanDiscussTitle(text) {
  let value = String(text || '')
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/```$/i, '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/^title:\s*/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?;:,]+$/g, '')
    .trim()
  if (value.length > 60) {
    value = `${value.slice(0, 57).trimEnd()}…`
  }
  return value
}

async function generateDiscussTitle({ parentSessionId, latestReply, latestSummary, recap }) {
  const basis = String(latestSummary || latestReply || recap || '').trim()
  if (!basis) {
    return ''
  }
  try {
    const res = await host.request(
      'llm.oneshot',
      {
        session_id: parentSessionId,
        instructions:
          'Write a 3-6 word title for a side discussion about the latest main-session context. Describe the concrete topic. Do not use the words "Discuss", "Side chat", "Summary", or "Session". Return only the title, no quotes and no trailing punctuation.',
        input: basis.slice(0, 2000),
        max_tokens: 24,
        temperature: 0.2,
        task: 'title_generation'
      },
      30000
    )
    const title = cleanDiscussTitle(res && typeof res.text === 'string' ? res.text : '')
    if (/^(discuss|side chat|summary|session|untitled)$/i.test(title)) {
      return ''
    }
    return title
  } catch {
    return ''
  }
}

async function createDiscuss() {
  const parent = currentDiscussParent()
  if (!parent.sessionId || discussUi.busy) {
    return
  }
  setDiscussUi({ busy: true, error: '', dialog: null })
  try {
    const stamp = new Date().toLocaleTimeString('en-GB', { hour12: false })
    const fallbackTitle = `Discuss · ${stamp} · ${Math.random().toString(36).slice(2, 6)}`
    let parentModel = ''
    let parentProvider = ''
    await host
      .request('model.options', { session_id: parent.sessionId }, 60000)
      .then(res => {
        parentModel = (res && res.model) || ''
        parentProvider = (res && res.provider) || ''
      })
      .catch(() => undefined)
    const history = await host.request(
      'session.history',
      { session_id: parent.sessionId },
      60000
    )
    const messages = (history && history.messages) || []
    const seed = buildDiscussSeed(messages)
    const latestReply = lastAssistantText(messages)
    const recap = latestRecapFor(parent.key)
    const seedTranscript = seed
      .map(message => `${message.role.toUpperCase()}: ${message.content}`)
      .join('\n\n')
      .slice(0, 16000)
    const semanticTitle = await generateDiscussTitle({
      parentSessionId: parent.sessionId,
      latestReply,
      latestSummary: '',
      recap
    })
    const desiredTitle = semanticTitle ? `Discuss: ${semanticTitle}` : fallbackTitle
    const contextNote = recap
      ? `Earlier session recap:\n${recap}\n\nThe transcript below is the most recent part of the main session.`
      : 'The transcript below is a compacted view of the main session.'
    const seeded = [
      {
        role: 'system',
        content: `You are a discussion-only side session branched from the main chat. The main chat is untouched. Do not call tools. Do not modify files. Answer from the provided context. ${contextNote}`
      },
      ...seed
    ]
    const created = await host.request(
      'session.create',
      {
        title: fallbackTitle,
        source: 'desktop',
        model: parentModel || undefined,
        provider: parentProvider || undefined,
        cwd: host.state.cwd.get() || undefined,
        hidden: true,
        toolsets: []
      },
      120000
    )
    const childRuntimeId = created && created.session_id
    const childStoredId = created && created.stored_session_id
    if (!childRuntimeId || !childStoredId) {
      throw new Error('The side session did not start')
    }
    const initialCount = created.message_count || seeded.length
    let finalTitle = fallbackTitle
    if (desiredTitle !== fallbackTitle) {
      try {
        const titleResult = await host.request(
          'session.title',
          { session_id: childRuntimeId, title: desiredTitle },
          60000
        )
        finalTitle = (titleResult && titleResult.title) || desiredTitle
      } catch {
        const withStamp = `${desiredTitle} · ${stamp}`
        try {
          const titleResult = await host.request(
            'session.title',
            { session_id: childRuntimeId, title: withStamp },
            60000
          )
          finalTitle = (titleResult && titleResult.title) || withStamp
        } catch {
          finalTitle = fallbackTitle
        }
      }
    }
    const record = {
      parentKey: parent.key,
      parentSessionId: parent.sessionId,
      parentStoredId: parent.storedId || parent.sessionId,
      childStoredId,
      childRuntimeId,
      initialCount,
      createdAt: Date.now(),
      title: finalTitle,
      model: parentModel || '',
      latestReply,
      latestSummary: '',
      recap,
      seedTranscript
    }
    const previous = discussByParent.get(parent.key)
    const previousActive = previous && previous.active ? previous.active : null
    if (previousActive && previousActive.childStoredId !== childStoredId) {
      await host
        .request(
          'session.set_hidden',
          { session_id: previousActive.childStoredId, hidden: true },
          60000
        )
        .catch(() => undefined)
      previousActive.hidden = true
    }
    const state = discussByParent.get(parent.key) || { active: null, sessions: [] }
    state.sessions = [
      record,
      ...state.sessions.filter(item => item.childStoredId !== record.childStoredId)
    ].slice(0, 12)
    state.active = record
    discussByParent.set(parent.key, state)
    saveDiscussStore()
    discussRegistry.set(childStoredId, {
      parentKey: parent.key,
      parentStoredId: parent.storedId || parent.sessionId,
      childStoredId,
      childRuntimeId,
      title: finalTitle,
      model: parentModel || '',
      initialCount,
      createdAt: record.createdAt
    })
    saveDiscussRegistry()
    emitDiscuss()
    ensureChat(childRuntimeId, {
      storedId: childStoredId,
      initialCount,
      parentSessionId: parent.sessionId,
      parentKey: parent.key,
      latestReply,
      latestSummary: '',
      recap,
      seedTranscript
    })
    emitDiscuss()
    openDiscussPane(record)
    setDiscussUi({ busy: false, error: '', dialog: null })
  } catch (err) {
    setDiscussUi({
      busy: false,
      error: (err && err.message) || 'Could not open the side chat',
      dialog: null
    })
  }
}

function requestDiscuss() {
  const parent = currentDiscussParent()
  if (!parent.sessionId || discussUi.busy) {
    return
  }
  void createDiscuss()
}

function ensureChat(runtimeId, options = {}) {
  let chat = discussChats.get(runtimeId)
  if (!chat) {
    chat = {
      runtimeId,
      storedId: options.storedId || '',
      initialCount: options.initialCount || 0,
      contextCount: options.initialCount || 0,
      parentSessionId: options.parentSessionId || '',
      parentKey: options.parentKey || '',
      latestReply: options.latestReply || '',
      latestSummary: options.latestSummary || '',
      recap: options.recap || '',
      seedTranscript: options.seedTranscript || '',
      summaryLoading: false,
      recapLoading: false,
      messages: [],
      streaming: '',
      busy: false,
      status: '',
      error: '',
      hydrated: false
    }
    discussChats.set(runtimeId, chat)
  } else {
    if (options.storedId) {
      chat.storedId = options.storedId
    }
    if (options.initialCount != null) {
      chat.initialCount = options.initialCount
      chat.contextCount = options.initialCount
    }
    if (options.parentSessionId) {
      chat.parentSessionId = options.parentSessionId
    }
    if (options.parentKey) {
      chat.parentKey = options.parentKey
    }
    if (options.latestReply) {
      chat.latestReply = options.latestReply
    }
    if (options.latestSummary) {
      chat.latestSummary = options.latestSummary
    }
    if (options.recap) {
      chat.recap = options.recap
    }
    if (options.seedTranscript) {
      chat.seedTranscript = options.seedTranscript
    }
  }
  return chat
}

async function hydrateChat(runtimeId) {
  const chat = discussChats.get(runtimeId)
  if (!chat || chat.hydrated) {
    return
  }
  chat.hydrated = true
  try {
    const hist = await host.request('session.history', { session_id: runtimeId })
    const all = (hist && hist.messages) || []
    const tail = all.slice(chat.initialCount || 0)
    const messages = []
    for (const message of tail) {
      if (!message || (message.role !== 'user' && message.role !== 'assistant')) {
        continue
      }
      if (message.display_kind === 'hidden') {
        continue
      }
      const text = messageText(message)
      if (text) {
        messages.push({ role: message.role, text })
      }
    }
    if (!chat.messages.length && messages.length) {
      chat.messages = messages
    }
    emitDiscuss()
  } catch {
    chat.hydrated = false
  }
}

function openDiscussPane(record) {
  host.openWorkspace('discuss-side', {
    title: record.title || 'Discuss',
    dock: { pane: 'workspace', pos: 'right' },
    minWidth: '24rem',
    render: () => jsx(DiscussPane, { chatId: record.childRuntimeId }),
    onClose: () => {
      discardSideChat(record)
    }
  })
}

function discardSideChat(record) {
  if (!record) {
    return
  }
  discussChats.delete(record.childRuntimeId)
  const state = discussByParent.get(record.parentKey)
  if (state) {
    state.sessions = (state.sessions || []).filter(
      item => item.childStoredId !== record.childStoredId
    )
    if (state.active && state.active.childStoredId === record.childStoredId) {
      state.active = null
    }
    if (!state.sessions.length) {
      discussByParent.delete(record.parentKey)
    } else {
      discussByParent.set(record.parentKey, state)
    }
  }
  discussRegistry.delete(record.childStoredId)
  // Ephemeral: close the live session and archive the hidden row so it never
  // survives the pane. Fire-and-forget; the pane is already gone.
  host
    .request('session.close', { session_id: record.childRuntimeId }, 60000)
    .catch(() => undefined)
  host
    .request(
      'session.archive',
      { session_id: record.childStoredId, archived: true },
      60000
    )
    .catch(() => undefined)
  emitDiscuss()
}

const paneWrap = {
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  minHeight: 0,
  gap: '6px',
  padding: '10px',
  boxSizing: 'border-box'
}

const paneHeader = {
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minWidth: 0,
  flexShrink: 0
}

const paneTitle = {
  fontWeight: 600,
  color: 'var(--ui-text-primary)',
  fontSize: '12px',
  flexShrink: 0
}

const paneMeta = {
  color: 'var(--ui-text-tertiary)',
  fontSize: '10px',
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  textOverflow: 'ellipsis'
}

const paneNote = {
  color: 'var(--ui-text-tertiary)',
  fontSize: '10px',
  lineHeight: 1.4,
  padding: '0 0 6px',
  borderBottom: '1px solid var(--ui-stroke-secondary)'
}

const paneThread = {
  flex: 1,
  minHeight: 0,
  overflow: 'auto',
  display: 'flex',
  flexDirection: 'column',
  gap: '7px',
  paddingRight: '2px'
}

const userBubble = {
  alignSelf: 'flex-end',
  maxWidth: '88%',
  padding: '6px 9px',
  borderRadius: '10px',
  background: 'color-mix(in srgb, var(--ui-accent) 14%, transparent)',
  color: 'var(--ui-text-primary)',
  fontSize: '12px',
  lineHeight: 1.45,
  whiteSpace: 'pre-wrap',
  userSelect: 'text'
}

const assistantBubble = {
  alignSelf: 'flex-start',
  maxWidth: '94%',
  padding: '6px 9px',
  borderRadius: '10px',
  background: 'color-mix(in srgb, var(--ui-text-secondary) 8%, transparent)',
  color: 'var(--ui-text-secondary)',
  fontSize: '12px',
  lineHeight: 1.45,
  whiteSpace: 'pre-wrap',
  userSelect: 'text'
}

const composerBox = {
  display: 'flex',
  flexDirection: 'column',
  border: '1px solid var(--ui-stroke-secondary)',
  borderRadius: '8px',
  background: 'color-mix(in srgb, var(--ui-text-primary) 3%, transparent)',
  flexShrink: 0,
  overflow: 'hidden'
}

const composerFooter = {
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '0 6px 6px 8px'
}

const paneError = {
  color: 'var(--ui-red)',
  fontSize: '10px',
  lineHeight: 1.4
}

const contextCard = {
  display: 'flex',
  flexDirection: 'column',
  gap: '5px',
  padding: '6px 8px',
  borderRadius: '8px',
  border: '1px solid var(--ui-stroke-secondary)',
  background: 'color-mix(in srgb, var(--ui-accent) 4%, transparent)',
  flexShrink: 0
}

const contextHead = {
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  cursor: 'pointer',
  userSelect: 'none'
}

const contextLabel = {
  fontSize: '9px',
  fontWeight: 600,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'var(--ui-text-tertiary)'
}

const contextSection = {
  display: 'flex',
  flexDirection: 'column',
  gap: '2px'
}

const contextText = {
  fontSize: '11px',
  lineHeight: 1.4,
  color: 'var(--ui-text-secondary)',
  whiteSpace: 'pre-wrap',
  overflow: 'auto',
  userSelect: 'text'
}

const contextMore = {
  border: 'none',
  background: 'transparent',
  color: 'var(--ui-accent)',
  cursor: 'pointer',
  padding: 0,
  fontSize: '9px',
  lineHeight: 1.2,
  alignSelf: 'flex-start'
}

const discussPill = {
  border: '1px solid color-mix(in srgb, var(--ui-accent) 28%, var(--ui-stroke-secondary))',
  background: 'var(--ui-chat-bubble-opaque-background, var(--ui-bg-editor))',
  color: 'var(--ui-text-primary)',
  cursor: 'pointer',
  padding: '1px 5px',
  borderRadius: '5px',
  fontSize: '10px',
  lineHeight: 1.2,
  whiteSpace: 'nowrap',
  flexShrink: 0
}

function DiscussPane({ chatId }) {
  useSyncExternalStore(subscribeDiscuss, discussSnapshot, discussSnapshot)
  const chat = discussChats.get(chatId)
  const [input, setInput] = useState('')
  const [models, setModels] = useState({
    loading: true,
    value: '',
    label: '',
    options: [],
    switching: false,
    error: ''
  })
  const scrollRef = useRef(null)
  const [contextOpen, setContextOpen] = useState(true)
  const [handoff, setHandoff] = useState({ status: 'idle', error: '' })

  useEffect(() => {
    void hydrateChat(chatId)
  }, [chatId])


  useEffect(() => {
    let alive = true
    host
      .request('model.options', { session_id: chatId })
      .then(res => {
        if (!alive) {
          return
        }
        const providers = (res && res.providers) || []
        const options = []
        for (const provider of providers) {
          if (!provider || provider.authenticated === false) {
            continue
          }
          const list =
            provider.models && provider.models.length
              ? provider.models
              : provider.featured_models || []
          for (const model of list) {
            options.push({
              value: `${provider.slug}\u0000${model}`,
              label: `${provider.name || provider.slug} · ${model}`,
              provider: provider.slug,
              model
            })
          }
        }
        const currentProvider = (res && res.provider) || ''
        const currentModel = (res && res.model) || ''
        const value =
          currentProvider && currentModel
            ? `${currentProvider}\u0000${currentModel}`
            : options[0]?.value || ''
        if (currentProvider && currentModel && !options.some(option => option.value === value)) {
          options.unshift({
            value,
            label: `${currentProvider} · ${currentModel}`,
            provider: currentProvider,
            model: currentModel
          })
        }
        setModels({
          loading: false,
          value,
          label: currentModel || options[0]?.label || '',
          options,
          switching: false,
          error: ''
        })
      })
      .catch(err => {
        if (alive) {
          setModels(state => ({
            ...state,
            loading: false,
            error: (err && err.message) || 'Could not load models'
          }))
        }
      })
    return () => {
      alive = false
    }
  }, [chatId])

  useEffect(() => {
    if (!chat || !chat.busy) {
      return
    }
    let alive = true
    const reconcile = async () => {
      try {
        const hist = await host.request('session.history', { session_id: chatId })
        if (!alive) {
          return
        }
        const all = (hist && hist.messages) || []
        const tail = all.slice(chat.initialCount || 0)
        let lastUser = -1
        let lastAssistant = -1
        let lastText = ''
        for (let i = 0; i < tail.length; i += 1) {
          const message = tail[i]
          if (!message) {
            continue
          }
          if (message.role === 'user') {
            lastUser = i
          } else if (message.role === 'assistant') {
            const text = messageText(message).trim()
            if (text) {
              lastAssistant = i
              lastText = text
            }
          }
        }
        if (lastAssistant > lastUser && lastText) {
          const already = chat.messages.some(
            message => message.role === 'assistant' && message.text === lastText
          )
          if (!already) {
            chat.messages.push({ role: 'assistant', text: lastText })
          }
          chat.streaming = ''
          chat.busy = false
          chat.status = ''
          emitDiscuss()
        }
      } catch {
        /* the next tick retries */
      }
    }
    const timer = window.setInterval(() => void reconcile(), 5000)
    void reconcile()
    return () => {
      alive = false
      window.clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, chat?.busy])

  useEffect(() => {
    const el = scrollRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [chat?.messages.length, chat?.streaming, chat?.busy])

  if (!chat) {
    return jsx('div', {
      style: { padding: '12px', color: 'var(--ui-text-secondary)', fontSize: '12px' },
      children: 'This side chat is no longer available.'
    })
  }

  const canSend = !chat.busy && input.trim().length > 0
  const canCopy =
    !chat.busy &&
    handoff.status !== 'working' &&
    chat.messages.some(message => message.role === 'assistant')

  async function copyHandoff() {
    if (!chat || !canCopy) {
      return
    }
    const transcript = chat.messages
      .filter(message => message.role === 'user' || message.role === 'assistant')
      .map(message => `${message.role === 'user' ? 'USER' : 'ASSISTANT'}: ${message.text}`)
      .join('\n\n')
      .trim()
    if (!transcript) {
      return
    }
    setHandoff({ status: 'working', error: '' })
    try {
      const res = await host.request(
        'llm.oneshot',
        {
          session_id: chatId,
          instructions: HANDOFF_INSTRUCTIONS,
          input: transcript.slice(0, 16000),
          max_tokens: 600,
          temperature: 0.2,
          task: 'title_generation'
        },
        90000
      )
      const summary = res && typeof res.text === 'string' ? res.text.trim() : ''
      if (!summary) {
        throw new Error('The summary came back empty')
      }
      const text = [
        'The user asked a side session about this. The side session advised the following. The user has not necessarily agreed to it. Before acting, confirm the next steps with the user, ideally with a Hermes questionnaire.',
        '',
        'SIDE SESSION SUMMARY',
        summary,
        '',
        'STATUS',
        'No user agreement was recorded in this side session unless DECISIONS says otherwise.',
        '',
        'SIDE DISCUSSION TRANSCRIPT',
        transcript.slice(0, 20000)
      ].join('\n')
      await writeClipboardText(text)
      setHandoff({ status: 'copied', error: '' })
      window.setTimeout(() => setHandoff({ status: 'idle', error: '' }), 2200)
    } catch (err) {
      setHandoff({
        status: 'idle',
        error: (err && err.message) || 'Could not copy the handoff'
      })
    }
  }

  async function changeModel(value) {
    const option = models.options.find(item => item.value === value)
    if (!option) {
      return
    }
    const previous = models.value
    setModels(state => ({ ...state, switching: true, error: '', value }))
    const requestSwitch = confirmed =>
      host.request(
        'config.set',
        {
          key: 'model',
          value: `${option.model} --provider ${option.provider}`,
          session_id: chatId,
          ...(confirmed ? { confirm_expensive_model: true } : {})
        },
        120000
      )
    try {
      const first = await requestSwitch(false)
      if (first && first.confirm_required) {
        const applied = await surfaceModelSwitchConfirm({
          confirmMessage: first.confirm_message,
          failureMessage: 'Could not switch model',
          model: option.model,
          requestConfirmed: () => requestSwitch(true)
        })
        if (!applied) {
          setModels(state => ({ ...state, switching: false, error: '', value: previous }))
          return
        }
      }
      setModels(state => ({ ...state, switching: false, label: option.label }))
    } catch (err) {
      setModels(state => ({
        ...state,
        switching: false,
        value: previous,
        error: (err && err.message) || 'Could not switch model'
      }))
    }
  }

  function send() {
    const text = input.trim()
    if (!text || chat.busy) {
      return
    }
    setInput('')
    chat.messages.push({ role: 'user', text })
    chat.busy = true
    chat.streaming = ''
    chat.error = ''
    chat.status = 'Thinking…'
    emitDiscuss()
    const firstTurn = chat.messages.filter(message => message.role === 'assistant').length === 0
    const seed = firstTurn && chat.seedTranscript
      ? `Session context (compacted transcript):\n${chat.seedTranscript}\n\n`
      : ''
    host
      .request(
        'prompt.submit',
        { session_id: chatId, text: `${DISCUSSION_PREFIX}${seed}${text}` },
        120000
      )
      .catch(err => {
        chat.busy = false
        chat.status = ''
        chat.error = (err && err.message) || 'Could not send'
        emitDiscuss()
      })
  }

  return jsxs('div', {
    style: paneWrap,
    children: [
      jsxs('div', {
        style: paneHeader,
        children: [
          jsx('span', { style: paneTitle, children: 'Side chat' }),
          jsx('span', {
            style: paneMeta,
            children: chat.contextCount ? `${chat.contextCount} messages of context` : 'Side chat'
          })
        ]
      }),
      jsxs('div', {
        style: contextCard,
        children: [
          jsxs('div', {
            style: contextHead,
            onClick: () => setContextOpen(value => !value),
            children: [
              jsx('span', { style: contextLabel, children: 'Session context' }),
              jsx('span', { style: { flex: 1 } }),
              jsx('span', {
                style: { color: 'var(--ui-text-tertiary)', fontSize: '10px' },
                children: contextOpen ? '▾' : '▸'
              })
            ]
          }),
          contextOpen
            ? jsx('div', {
                'data-selectable-text': 'true',
                style: { ...contextText, maxHeight: '72px' },
                children:
                  chat.seedTranscript
                    ? chat.seedTranscript.slice(0, 1200)
                    : 'No main-session context captured yet.'
              })
            : null
        ]
      }),
      jsxs('div', {
        ref: scrollRef,
        style: paneThread,
        children: [
          jsx('div', {
            style: paneNote,
            children:
              "Seeded from the main session's current context. The main chat is untouched. Discussion-only; answers from the context, no tool calls."
          }),
          ...chat.messages.map((message, index) =>
            jsx(
              'div',
              {
                'data-selectable-text': 'true',
                style:
                  message.role === 'user'
                    ? userBubble
                    : { ...assistantBubble, whiteSpace: 'normal' },
                children:
                  message.role === 'assistant'
                    ? jsx(MessageTextContent, { text: message.text, media: false })
                    : message.text
              },
              index
            )
          ),
          chat.streaming
            ? jsx('div', {
                'data-selectable-text': 'true',
                style: { ...assistantBubble, whiteSpace: 'normal' },
                children: jsx(MessageTextContent, { text: chat.streaming, media: false })
              })
            : null,
          chat.busy && !chat.streaming
            ? jsx('div', { style: paneMeta, children: chat.status || 'Thinking…' })
            : null,
          chat.error ? jsx('div', { style: paneError, children: chat.error }) : null
        ]
      }),
      handoff.error ? jsx('div', { style: paneError, children: handoff.error }) : null,
      models.switching ? jsx('div', { style: paneMeta, children: 'Switching model…' }) : null,
      models.error ? jsx('div', { style: paneError, children: models.error }) : null,
      jsxs('div', {
        style: composerBox,
        children: [
          jsx(Textarea, {
            value: input,
            onChange: event => setInput(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                send()
              }
            },
            onPaste: event => {
              const text = event.clipboardData && event.clipboardData.getData('text/plain')
              if (text) {
                event.preventDefault()
                setInput(value => `${value}${text}`)
              }
            },
            placeholder: 'Ask about the decisions, risks, or next steps…',
            rows: 2,
            className:
              'min-h-0 resize-none border-0 bg-transparent text-xs shadow-none focus-visible:ring-0'
          }),
          jsxs('div', {
            style: composerFooter,
            children: [
              jsx(Select, {
                value: models.value,
                onValueChange: value => void changeModel(value),
                disabled: models.loading || models.switching,
                children: [
                  jsx(SelectTrigger, {
                    className:
                      'h-6 w-52 border-0 bg-transparent px-1 text-[10px] shadow-none',
                    children: jsx(SelectValue, {
                      placeholder: models.loading ? 'Loading models…' : 'Model'
                    })
                  }),
                  jsx(SelectContent, {
                    children: models.options.map(option =>
                      jsx(SelectItem, {
                        value: option.value,
                        children: option.label
                      }, option.value)
                    )
                  })
                ]
              }),
              jsx('span', { style: { flex: 1 } }),
              jsx(Button, {
                size: 'sm',
                variant: 'secondary',
                onClick: () => void copyHandoff(),
                disabled: !canCopy,
                title: 'Copy a summary of this side discussion for the main chat',
                children:
                  handoff.status === 'working'
                    ? 'Copying…'
                    : handoff.status === 'copied'
                      ? 'Copied'
                      : 'Copy'
              }),
              jsx(Button, {
                size: 'sm',
                onClick: send,
                disabled: !canSend,
                children: chat.busy ? 'Working…' : 'Send'
              })
            ]
          })
        ]
      }),
    ]
  })
}

function DiscussLauncher() {
  useSyncExternalStore(subscribeDiscussUi, discussUiSnapshot, discussUiSnapshot)
  const sessionId = useValue(host.state.focusedSessionId)
  if (!sessionId) {
    return null
  }
  return jsxs('div', {
    style: launcherBar,
    children: [
      jsx('button', {
        type: 'button',
        style: launcherButton,
        title: 'Open an ephemeral side chat beside this conversation',
        onClick: () => requestDiscuss(),
        disabled: discussUi.busy,
        children: discussUi.busy ? 'Opening…' : 'Side chat'
      }),
      discussUi.error
        ? jsx('span', { style: { color: 'var(--ui-red)', fontSize: '10px' }, children: discussUi.error })
        : null
    ]
  })
}


export default {
  id: ID,
  name: 'Side Chat',
  description: 'A docked side chat beside the main conversation.',
  defaultEnabled: true,
  register(ctx) {
    // Side-chat streams. Only sessions registered by Discuss are tracked, so
    // the main chat's own events pass through untouched.
    ctx.onEvent('message.delta', event => {
      const chat = discussChats.get(event && event.session_id)
      if (!chat) {
        return
      }
      const text = event.payload && typeof event.payload.text === 'string' ? event.payload.text : ''
      if (!text) {
        return
      }
      chat.streaming += text
      chat.busy = true
      chat.status = ''
      emitDiscuss()
    })

    ctx.onEvent('message.complete', event => {
      const chat = discussChats.get(event && event.session_id)
      if (!chat) {
        return
      }
      const payload = (event && event.payload) || {}
      const final = typeof payload.text === 'string' ? payload.text.trim() : ''
      if (final) {
        chat.messages.push({ role: 'assistant', text: final })
      } else if (chat.streaming.trim()) {
        chat.messages.push({ role: 'assistant', text: chat.streaming.trim() })
      }
      chat.streaming = ''
      chat.busy = false
      chat.status = ''
      if (payload.error) {
        chat.error = String(payload.error)
      }
      emitDiscuss()
    })

    ctx.onEvent('tool.start', event => {
      const chat = discussChats.get(event && event.session_id)
      if (!chat) {
        return
      }
      const name = event.payload && event.payload.name ? event.payload.name : 'a tool'
      chat.status = `Using ${name}…`
      emitDiscuss()
    })

    ctx.onEvent('tool.complete', event => {
      const chat = discussChats.get(event && event.session_id)
      if (!chat) {
        return
      }
      chat.status = ''
      emitDiscuss()
    })

    ctx.register({
      id: 'discuss-launcher',
      area: COMPOSER_AREAS.bottom,
      render: () => jsx(DiscussLauncher, {})
    })
  }
}
