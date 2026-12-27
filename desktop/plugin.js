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
  useValue
} from '@hermes/plugin-sdk'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'side-chat'
const DISCUSSION_PREFIX =
  '[Discussion-only side session. Do not call tools. Do not modify files. Answer from the provided session context. If the context is insufficient, say so plainly.]\n\n'
const DISCUSSION_SEED_MAX_MESSAGES = 80
const DISCUSSION_SEED_MAX_CHARS = 25000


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

// ── UI ──────────────────────────────────────────────────────────────────────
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

/** One line that stands for a tool row in the seed: the tool name and a short
 *  preview of its arguments or result. The full tool output is not kept. */
function toolLine(message) {
  const name = message.name || 'tool'
  const context = typeof message.context === 'string' ? message.context.trim() : ''
  if (context) {
    return `TOOL: ${name} ${context}`.trim()
  }
  let args = ''
  if (message.args && typeof message.args === 'object') {
    try {
      args = JSON.stringify(message.args)
    } catch {
      args = ''
    }
  }
  if (!args && typeof message.content === 'string') {
    args = message.content
  }
  const preview = args.replace(/\s+/g, ' ').trim().slice(0, 160)
  return preview ? `TOOL: ${name} ${preview}` : `TOOL: ${name}`
}

/** Newest-biased seed from the LIVE session history: user and assistant
 *  messages, plus a one-line summary for each tool row. */
function buildDiscussSeed(messages) {
  const rows = []
  for (const message of messages || []) {
    if (!message) {
      continue
    }
    if (message.role === 'tool') {
      rows.push({ role: 'tool', content: toolLine(message) })
      continue
    }
    if (message.role !== 'user' && message.role !== 'assistant') {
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

/** Read the parent transcript again and return the rows that are newer than
 *  the ones already seeded into this side chat. Rows are compared by role and
 *  text, so a re-read is safe even when the parent was compacted. */
async function refreshSeed(chat) {
  if (!chat || !chat.parentSessionId) {
    return []
  }
  let history
  try {
    history = await host.request(
      'session.history',
      { session_id: chat.parentSessionId },
      60000
    )
  } catch {
    return []
  }
  const rows = buildDiscussSeed((history && history.messages) || [])
  const seen = chat.seededRows || []
  const key = row => `${row.role}\u0000${row.content}`
  // If the previous seed is a prefix of the new rows, only the rows after it
  // are new. Otherwise fall back to a key set, which also covers a parent that
  // was compacted between turns.
  let fresh = []
  if (seen.length && seen.length <= rows.length) {
    let aligned = true
    for (let i = 0; i < seen.length; i += 1) {
      if (key(seen[i]) !== key(rows[i])) {
        aligned = false
        break
      }
    }
    if (aligned) {
      fresh = rows.slice(seen.length)
    }
  }
  if (!fresh.length) {
    const seenKeys = new Set(seen.map(key))
    fresh = rows.filter(row => !seenKeys.has(key(row)))
  }
  if (!fresh.length) {
    return []
  }
  chat.seededRows = rows
  chat.seedCount = rows.length
  return fresh
}

/** First-turn fallback: if the seed built at open time is empty (the parent
 *  history read failed or came back empty), try once more at send time. */
async function loadSeedOnDemand(chat) {
  if (!chat || chat.seedTranscript) {
    return chat && chat.seedTranscript
  }
  if (!chat.parentSessionId) {
    return ''
  }
  try {
    const history = await host.request(
      'session.history',
      { session_id: chat.parentSessionId },
      60000
    )
    const rows = buildDiscussSeed((history && history.messages) || [])
    if (!rows.length) {
      return ''
    }
    chat.seededRows = rows
    chat.seedCount = rows.length
    chat.seedTranscript = rows
      .map(row => `${row.role.toUpperCase()}: ${row.content}`)
      .join('\n\n')
    return chat.seedTranscript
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
    let history = null
    let historyErr = ''
    try {
      history = await host.request(
        'session.history',
        { session_id: parent.sessionId },
        60000
      )
    } catch (err) {
      historyErr = (err && err.message) || String(err)
    }
    const messages = (history && history.messages) || []
    if (historyErr) {
      console.warn('[side-chat] session.history failed', historyErr)
    }
    const seed = buildDiscussSeed(messages)
    const seedTranscript = seed
      .map(message => `${message.role.toUpperCase()}: ${message.content}`)
      .join('\n\n')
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
    const initialCount = created.message_count || 0
    const finalTitle = fallbackTitle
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
      seedTranscript,
      seedCount: seed.length,
      seedRows: seed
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
      seedTranscript,
      seedCount: seed.length,
      seedRows: seed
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
      seedTranscript: options.seedTranscript || '',
      seedCount: options.seedCount || 0,
      seededRows: options.seedRows || [],
      summaryLoading: false,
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
    if (options.seedTranscript) {
      chat.seedTranscript = options.seedTranscript
    }
    if (options.seedCount) {
      chat.seedCount = options.seedCount
    }
    if (options.seedRows) {
      chat.seededRows = options.seedRows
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
  // Ephemeral: close the live session, then delete its stored row. Fire and
  // forget; the pane is already gone. session.delete refuses a live session,
  // so it runs after the close settles.
  host
    .request('session.close', { session_id: record.childRuntimeId }, 60000)
    .catch(() => undefined)
    .then(() =>
      host.request('session.delete', { session_id: record.childStoredId }, 60000)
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

const contextText = {
  fontSize: '11px',
  lineHeight: 1.4,
  color: 'var(--ui-text-secondary)',
  whiteSpace: 'pre-wrap',
  overflow: 'auto',
  userSelect: 'text'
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

  async function send() {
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
    let initialSeed = firstTurn && chat.seedTranscript
    if (firstTurn && !initialSeed) {
      initialSeed = await loadSeedOnDemand(chat)
    }
    let fresh = []
    if (!firstTurn) {
      try {
        fresh = await refreshSeed(chat)
      } catch {
        fresh = []
      }
    }
    const freshText = fresh
      .map(row => `${row.role.toUpperCase()}: ${row.content}`)
      .join('\n\n')
    const context =
      (initialSeed
        ? `Session context (compacted transcript):\n${chat.seedTranscript}`
        : '') +
      (freshText ? `\n\nNew context from the main chat since the last turn:\n${freshText}` : '')
    const prefix = context ? `${context}\n\n` : ''
    host
      .request(
        'prompt.submit',
        { session_id: chatId, text: `${DISCUSSION_PREFIX}${prefix}${text}` },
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
                onClick: () => void send(),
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
