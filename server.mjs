import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { acceptsBookingAsOffered, act, callLanguageFromSpeech, catalogue, estimate, malayalamAcStatus, malayalamAcUpdates, mergeInspectionFindings, mentionsDifferentSlot, mentionsSlotTime, newVisits, repairQuoteText, sampleApprovalVisit, usesAnotherCallLanguage, view, workspaceView } from './workflow.mjs'
import { connectGemini, liveModel, readRepairChoices, reviewSpokenReply, synthesizeSpeech } from './gemini.mjs'

const port = Number(process.env.PORT || 4173)
const key = process.env.GEMINI_API_KEY?.trim()
const hosted = Boolean(process.env.K_SERVICE)
const newWorkspace = () => {
  const visits = newVisits()
  return { visits, visit: visits['GIVA-1042'], live: null, touched: Date.now() }
}
const localWorkspace = newWorkspace()
const workspaces = new Map()
const voiceStarts = []
const workspaceLifetime = 60 * 60 * 1000

function requestWorkspace(req, res) {
  if (!hosted) return localWorkspace
  const now = Date.now()
  for (const [id, workspace] of workspaces) {
    if (!workspace.live && now - workspace.touched > workspaceLifetime) workspaces.delete(id)
  }
  const id = req.headers.cookie?.match(/(?:^|;\s*)__Host-giva=([\w-]+)(?:;|$)/)?.[1]
  let workspace = workspaces.get(id)
  if (!workspace) {
    if (req.method !== 'GET') return null
    if (workspaces.size >= 100) {
      const idle = [...workspaces].find(([, candidate]) => !candidate.live)
      if (!idle) return null
      workspaces.delete(idle[0])
    }
    const newId = randomUUID()
    workspace = newWorkspace()
    workspaces.set(newId, workspace)
    res.setHeader('Set-Cookie', '__Host-giva=' + newId + '; Path=/; Secure; HttpOnly; SameSite=Lax')
  }
  workspace.touched = now
  return workspace
}

function reserveHostedVoice(workspace) {
  if (!hosted) return true
  const cutoff = Date.now() - workspaceLifetime
  while (voiceStarts.length && voiceStarts[0] < cutoff) voiceStarts.shift()
  const active = [...workspaces.values()].filter(candidate => candidate !== workspace && candidate.live).length
  if (voiceStarts.length >= 30 || active >= 4) return false
  voiceStarts.push(Date.now())
  return true
}

function startHostedVoice(role, workspace) {
  const delivery = { id: randomUUID(), updates: [], done: false, signal: new EventEmitter() }
  startVoice(role, {
    emit(payload) {
      delivery.updates.push(payload)
      delivery.signal.emit('update')
    },
    end() {
      delivery.done = true
      delivery.signal.emit('update')
    },
  }, workspace)
  workspace.delivery = delivery
  return delivery.id
}

const callLines = Object.fromEntries(Object.entries({
  'opening-morning': 'ഹായ്, ഗുഡ് മോർണിംഗ്. ഇത് ഫോക്കസ് സർവീസ് സെന്ററിൽ നിന്നാണ്. പ്രിയ മാഡം തന്നെയാണോ സംസാരിക്കുന്നത്?',
  'opening-afternoon': 'ഹായ്, ഗുഡ് ആഫ്റ്റർനൂൺ. ഇത് ഫോക്കസ് സർവീസ് സെന്ററിൽ നിന്നാണ്. പ്രിയ മാഡം തന്നെയാണോ സംസാരിക്കുന്നത്?',
  'opening-evening': 'ഹായ്, ഗുഡ് ഈവനിംഗ്. ഇത് ഫോക്കസ് സർവീസ് സെന്ററിൽ നിന്നാണ്. പ്രിയ മാഡം തന്നെയാണോ സംസാരിക്കുന്നത്?',
  'closing-booking': 'സ്ഥിരീകരിച്ചതിന് നന്ദി. വേറെ എന്തെങ്കിലും പ്രശ്നമുണ്ടെങ്കിൽ ഞങ്ങളെ ബന്ധപ്പെടാം. ഒരിക്കൽ കൂടി നന്ദി. ശുഭദിനം നേരുന്നു.',
  'closing-wrong-number': 'സോറി, നമ്പർ മാറിപ്പോയതാണ്. ബുദ്ധിമുട്ടിച്ചതിന് ക്ഷമിക്കണം.',
  'closing-en': 'Thank you for confirming. If you need anything, you can call us.',
  'closing-ml': 'സ്ഥിരീകരിച്ചതിന് നന്ദി. കൂടാതെ, എന്തെങ്കിലും ആവശ്യമുണ്ടെങ്കിൽ ധൈര്യമായിട്ട് വിളിക്കാവുന്നതാണ്.',
  'closing-hi': 'बुकिंग पक्की करने के लिए धन्यवाद। कोई सवाल हो तो हमें फ़ोन कर सकते हैं। आपका दिन अच्छा रहे।',
  'closing-ta': 'முன்பதிவுக்கு நன்றி. கேள்விகள் இருந்தால் எங்களை அழைக்கலாம்.',
  'repair-wiper-ml': 'വൈപ്പർ ബ്ലേഡ് മാത്രം മാറ്റാം. സർവീസ് ഉൾപ്പെടെ മൊത്തം മൂവായിരത്തി തൊള്ളായിരം രൂപയാണ്. വൈകുന്നേരം ആറിനും ഏഴിനും ഇടയിൽ വണ്ടി എടുക്കാം. ഇത് ഉറപ്പിക്കാമോ?',
  ...Object.fromEntries(Object.entries(malayalamAcUpdates).map(([status, text]) => ['ac-' + status + '-ml', text])),
  'mechanic-farewell-ml': 'നന്ദി. കണ്ടെത്തലുകൾ ജോബ് കാർഡിൽ ചേർത്തിട്ടുണ്ട്. ഫൈൻഡിംഗ്സ് സെഷൻ ഇവിടെ അവസാനിപ്പിക്കുകയാണ്.',
  'mechanic-review-call-ml': 'വേറെ ഒന്നുമില്ലെങ്കിൽ, കണ്ടെത്തലുകൾ ജോബ് കാർഡിൽ ചേർത്ത് ഈ സെഷൻ അവസാനിപ്പിക്കും. പിന്നെ ഉപഭോക്താവിനെ വിളിക്കും. വേറെ എന്തെങ്കിലും ചേർക്കാനുണ്ടോ?',
  'mechanic-review-save-ml': 'വേറെ ഒന്നുമില്ലെങ്കിൽ, കണ്ടെത്തലുകൾ ജോബ് കാർഡിൽ ചേർത്ത് ഈ സെഷൻ അവസാനിപ്പിക്കും. വേറെ എന്തെങ്കിലും ചേർക്കാനുണ്ടോ?',
  'confirm-booking-hi': 'क्या मैं यह समय बुक कर दूँ?',
  'confirm-booking-ta': 'இந்த நேரத்தைப் பதிவு செய்யட்டுமா?',
  'checking-slot-ml': 'ഒരു നിമിഷം, സമയം ഒഴിവുണ്ടോന്ന് നോക്കട്ടെ.',
  'checking-slot-en': 'One moment while I check the calendar.',
  'checking-slot-hi': 'एक पल, मैं समय देख लेती हूँ।',
  'checking-slot-ta': 'ஒரு நிமிடம், நேரம் இருக்கிறதா என்று பார்க்கிறேன்.',
  'ask-concern-ml': 'വേറെ എന്തെങ്കിലും വണ്ടിയിൽ നോക്കാനുണ്ടോ?',
  'ask-concern-en': 'Is there anything else you’d like us to check on the vehicle?',
  'ask-concern-hi': 'गाड़ी में और कुछ देखना है?',
  'ask-concern-ta': 'வண்டியில் வேறு ஏதாவது பார்க்க வேண்டுமா?',
  'confirm-booking-ml': 'ഈ സമയം ബുക്ക് ചെയ്യട്ടേ?',
  'confirm-booking-en': 'Shall I book that time for you?',
}).map(([id, text]) => [id, { path: `/${id}.wav`, text }]))
const callLanguages = { ml: 'Malayalam', en: 'English', hi: 'Hindi', ta: 'Tamil' }
const repairQuoteAudio = new Map()
const greetingClock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hourCycle: 'h23', hour: 'numeric' })
const conversationStyle = 'Sound like an experienced advisor at a Kerala service centre on a real phone call. Let pitch and pace follow the situation: friendly when greeting, understanding when someone describes a problem or changes plans, and reassuring when explaining a delay. Pause naturally between ideas. Give a complete answer when someone needs an explanation, then ask one clear question if needed. Respond to the question or concern first, then continue the workflow. Avoid canned filler, stiff translations, and reading field names or tool results aloud. Let the feeling come through in your delivery.'
function priyaOpening() {
  const hour = Number(greetingClock.format(new Date()))
  return callLines[hour < 12 ? 'opening-morning' : hour < 17 ? 'opening-afternoon' : 'opening-evening']
}

const string = (description) => ({ type: 'STRING', description })
const tool = (name, description, properties, required) => ({
  name, description, parameters: { type: 'OBJECT', properties, required },
})
const declarations = [
  { name: 'read_job_card', description: 'Read the current job card, service history, slots, stock, prices, AC status and pickup estimate.' },
  tool('verify_customer', 'Use after the caller confirms they are the expected customer by name, or after another person confirms the vehicle in the follow-up question.',
    { customer: string('Confirmed name when the expected customer answered'), registration: string('Full vehicle registration confirmed in the follow-up, when someone else answered') }, []),
  { name: 'ask_vehicle', description: 'Look up the registration so you can ask about the vehicle after someone answers that they are not the expected customer.' },
  { name: 'end_wrong_number', description: 'Use only after the caller confirms it is a wrong number or denies knowing the vehicle after the follow-up question.' },
  tool('check_service_slot', 'Look up availability for the caller’s requested day and time. When the caller chooses a time or asks to book it, set intent to select so this same tool verifies the time and prepares the booking readback, without saving. Use availability for questions that only ask what is free.',
    {
      day: string('English day of week, e.g. Saturday'),
      time: string('Exact requested time with AM/PM, morning, afternoon, evening, or empty if unspecified'),
      intent: { type: 'STRING', enum: ['select', 'availability'], description: 'Use select for an actual choice or booking request and availability for a lookup only.' },
      concern: string('Faithful, concise English translation of the caller’s concern for the job card, or empty string if none was reported'),
    }, ['day', 'time', 'intent', 'concern']),
  tool('confirm_booking', 'Save the already checked or offered booking once the caller clearly accepts it. If the caller requests a different time, use check_service_slot.',
    { concern: string('English translation of any new concern in the final reply, or empty if there is none') }, ['concern']),
  tool('propose_findings', 'Check any findings added or corrected in the latest turn. Earlier draft findings are retained, and the tool returns the full, updated review. It saves nothing.',
    { findings: { type: 'ARRAY', items: { type: 'OBJECT', properties: {
      item: string('Use wiper, brakes, headlight or ac for those items. Otherwise use the actual part name in English.'),
      note: string('Faithful, concise English translation of the mechanic’s observation for the job card'),
    }, required: ['item', 'note'] } } }, ['findings']),
  tool('propose_decisions', 'Validate item-level decisions and return the resulting price and pickup time for readback. Omit undecided items.',
    { ...Object.fromEntries(Object.keys(catalogue).map(id => [id, string('approved or deferred')])),
      acStatusRequested: { type: 'BOOLEAN', description: 'True if the caller asks about the air-conditioning, even alongside a parts choice.' } }, []),
  tool('finish_findings_review', 'Use only when the mechanic’s reply to the app’s closing question clearly means they are finished with the reviewed findings and agree to the stated next steps. Understand the intent across languages and phrasings. Saves the reviewed list and ends the session.', {}, []),
  tool('confirm_repair_quote', 'Save the quoted repairs only when the caller’s latest complete spoken reply clearly accepts the quoted work, total and pickup as given. Understand the intent in context across languages and phrasings. A question, uncertain reply, changed choice or conditional acceptance is not approval.', {}, []),
]

function startVoice(role, output, workspace) {
  if (!key) throw Error('Set GEMINI_API_KEY to enable Live voice.')
  if (!['customer', 'mechanic'].includes(role)) throw Error('Choose a voice role.')
  workspace.live?.stop()
  const { visit } = workspace
  const ws = connectGemini(key)
  ws.binaryType = 'arraybuffer'
  let ready = false
  let stopped = false
  let spokenTurns = 0
  let callerCaption = ''
  let inputActive = false
  let reviewedTurn = 0
  let repairChoicesTurn = 0
  let callLanguage = 'ml'
  let bookingReplies = [[]]
  let bookingReplySent = false
  let bookingLiveCaption = null
  let bookingToolResolved = false
  let calendarPromptPlayed = false
  let previousBooking = null
  let checkedCorrection = null
  let askedToMatchLanguage = false
  let proposal = null
  let customerVerified = false
  let vehicleCheckTurn = null
  let completion = null
  let farewellSent = false
  let replyTimer
  let replyRetried = false
  let awaitingReply = false
  let readbackAudio = false
  let replyDelivered = false
  let deferredReply = []
  let repairIntroTurn = null
  const callKind = visit.phase
  const standardSlot = role === 'customer' && callKind === 'booking'
    ? act(visit, 'check_slot', { day: 'Friday', time: '9:00 AM' }).available[0] : null
  const opening = role === 'customer' && visit.customer === 'Priya' ? priyaOpening() : null
  const identityTools = ['read_job_card', 'verify_customer', 'ask_vehicle', 'end_wrong_number']
  const allowed = role === 'mechanic'
    ? ['read_job_card', 'propose_findings', 'finish_findings_review']
    : callKind === 'booking' ? [...identityTools, 'check_service_slot', 'confirm_booking']
      : [...identityTools, 'propose_decisions', 'confirm_repair_quote']
  const customerJob = () => {
    const job = view(visit)
    if (!customerVerified) return { customer: job.customer }
    if (callKind === 'booking') {
      return { customer: job.customer, registration: job.registration, serviceDue: job.serviceDue, pickup: job.estimate.pickup }
    }
    return job
  }
  const asksToConfirm = caption => /ചെയ്യട്ടേ|ചെയ്യാമോ|എടുക്കാമോ|ഉറപ്പിക്കാമോ|ഉറപ്പിക്കണോ|വേണോ|സൗകര്യമാണോ|പറ്റുമോ|shall I|should I|would[^.!?]*work|does[^.!?]*work|suit you|(?:book|schedule|reserve)[^.!?]*\?|कर दूँ|कर दूं|पक्का करूँ|समय[^।?]*ठीक|செய்யட்டுமா|செய்யலாமா|பண்ணட்டுமா|சரியா/i.test(caption)
    || caption.split(/(?<=[?？])/u).some(sentence => /[?？]/.test(sentence) && !asksAboutVehicle(sentence))
  const asksAboutVehicle = caption => /anything (?:else|to check)|other (?:issues?|concerns?)|something else|(?:വേറെ|മറ്റെന്തെങ്കിലും|എന്തെങ്കിലും).*(?:നോക്ക|പരിശോധി|പ്രശ്ന)|(?:और कुछ|कोई और|दिक्कत|समस्या).*(?:देख|जाँच|है)|(?:வேறு|ஏதாவது).*(?:பார்க்க|சோதிக்க|பிரச்சினை)/i.test(caption)
  const bookingQuestions = caption => ({
    confirmationLine: asksToConfirm(caption) ? undefined : callLines['confirm-booking-' + callLanguage],
    concernLine: asksAboutVehicle(caption) ? undefined : callLines['ask-concern-' + callLanguage],
  })
  const { emit } = output
  const send = (payload) => ws.send(JSON.stringify(payload))
  const stopWaitingForReply = () => {
    awaitingReply = false
    clearTimeout(replyTimer)
  }
  const repairSpeech = async (text) => {
    let audio = repairQuoteAudio.get(text)
    if (!audio) {
      audio = synthesizeSpeech(key, text)
      repairQuoteAudio.set(text, audio)
      void audio.catch(() => repairQuoteAudio.delete(text))
    }
    return { text, audio: await audio }
  }
  const publishRepairQuote = async (draft, preview, acStatusRequested) => {
    stopWaitingForReply()
    const text = repairQuoteText(preview, callLanguage)
    const cachedQuote = callLines['repair-wiper-ml']
    const acStatus = callLanguage === 'ml' ? malayalamAcStatus(preview.ac) : null
    try {
      const lines = await Promise.all([
        ...(acStatusRequested ? [acStatus ? callLines['ac-' + acStatus + '-ml'] : repairSpeech(preview.ac)] : []),
        text === cachedQuote.text ? cachedQuote : repairSpeech(text),
      ])
      if (stopped || proposal !== draft) return
      draft.readBack = true
      replyDelivered = true
      emit({ repairReadback: lines })
    } catch {
      if (stopped || proposal !== draft) return
      emit({ error: 'GIVA could not play the repair quote. No new approval was saved. Pick up again to retry.' })
      stop()
    }
  }
  const prepareRepairQuote = (decisions, acStatusRequested) => {
    const previous = proposal?.action === 'decide' && proposal.readBack ? proposal.args.decisions : null
    if (previous && Object.keys(previous).length === Object.keys(decisions).length
      && Object.entries(decisions).every(([item, decision]) => previous[item] === decision)) {
      return { saved: false, next: 'This same quote has already been read back. If the caller accepts it, use confirm_repair_quote. If they ask a question, answer it without repeating the confirmation prompt.' }
    }
    const preview = structuredClone(visit)
    act(preview, 'decide', { decisions })
    proposal = { action: 'decide', args: { decisions }, turn: spokenTurns }
    deferredReply = []
    void publishRepairQuote(proposal, preview, acStatusRequested === true ||
      /\b(?:a\.?\s*c\.?|air conditioning)\b|എ\s*സി|ए\s*सी|ஏ\s*சி/iu.test(callerCaption))
    visit.events.push(`GIVA prepared a readback for ${visit.customer}`)
    const estimated = estimate(preview)
    return {
      saved: false, details: decisions, estimated,
      quote: {
        selectedWork: Object.entries(preview.items).filter(([, item]) => item.decision === 'approved').map(([id]) => catalogue[id].name),
        deferredWork: Object.keys(decisions).filter(id => decisions[id] === 'deferred').map(id => catalogue[id].name),
        updatedTotal: `₹${estimated.total.toLocaleString('en-IN')}`, estimatedPickup: estimated.pickup,
      },
      next: 'The app will read the complete quote and ask for confirmation. Stay silent and wait for the caller’s reply.',
    }
  }
  const recoverRepairChoices = async () => {
    if (callKind !== 'approval' || repairIntroTurn === null || spokenTurns <= repairIntroTurn
      || proposal || inputActive || !callerCaption.trim() || repairChoicesTurn === spokenTurns) return false
    const turn = spokenTurns
    repairChoicesTurn = turn
    const pending = Object.fromEntries(Object.entries(visit.items)
      .filter(([, item]) => item.decision === 'pending').map(([id]) => [id, catalogue[id].name]))
    clearTimeout(replyTimer)
    const result = await readRepairChoices(key, pending, callerCaption.trim()).catch(() => null)
    if (stopped || spokenTurns !== turn || proposal || inputActive) return true
    const decisions = Object.fromEntries(Object.entries(result?.decisions ?? {})
      .filter(([id, decision]) => Object.hasOwn(pending, id) && ['approved', 'deferred'].includes(decision)))
    if (!Object.keys(decisions).length) {
      armReplyTimer()
      return false
    }
    prepareRepairQuote(decisions, result.acStatusRequested)
    emit({ changed: true })
    return true
  }
  const retryReply = () => {
    if (!awaitingReply || stopped || completion) return
    if (replyRetried) {
      emit({ error: 'GIVA did not get a voice reply. Pick up again to reconnect.' })
      stop()
      return
    }
    replyRetried = true
    emit({ recovering: true })
    const guidance = role === 'mechanic' ? 'If the mechanic adds a finding, call propose_findings. If the mechanic clearly means they are done with the findings and agree to the stated next steps, use finish_findings_review and stay silent.'
      : callKind === 'booking' ? 'If they accepted the offered slot, call confirm_booking. For another time use check_service_slot.'
        : 'If the whole reply clearly accepts the latest quote as given, use confirm_repair_quote silently. If it asks about the AC or anything else, answer from the job card first. Clarify any uncertainty.'
    send({ realtimeInput: { text: 'Continue from the last spoken turn in ' + callLanguages[callLanguage] + '. Respond once, without restarting the conversation. ' + guidance } })
    armReplyTimer()
  }
  const armReplyTimer = () => {
    clearTimeout(replyTimer)
    if (awaitingReply) replyTimer = setTimeout(retryReply, replyRetried ? 10000 : 6000)
  }
  const finishBooking = () => {
    act(visit, 'book', proposal.args)
    proposal = null
    completion = { line: callLines[callLanguage === 'ml' ? 'closing-booking' : 'closing-' + callLanguage] }
  }
  const finishMechanicFindings = () => {
    act(visit, proposal.action, { ...proposal.args, viaVoice: true })
    proposal = null
    completion = { line: callLines['mechanic-farewell-ml'] }
  }
  const finishRepairQuote = () => {
    act(visit, 'decide', proposal.args)
    proposal = null
    if (visit.phase === 'work') completion = { line: callLines['closing-' + callLanguage] }
    return Boolean(completion)
  }
  const awaitingConfirmation = () => proposal?.readBack && spokenTurns > proposal.turn && !inputActive
  const reviewUnresolvedConfirmation = async () => {
    if (!awaitingConfirmation() || !callerCaption.trim() || reviewedTurn === spokenTurns) return false
    const draft = proposal
    const completableRepair = draft.action !== 'decide' || Object.entries(visit.items)
      .every(([id, item]) => item.decision !== 'pending' || Object.hasOwn(draft.args.decisions, id))
    if (!completableRepair) return false
    const turn = spokenTurns
    reviewedTurn = turn
    const transcript = callerCaption.trim()
    const context = draft.action === 'book' ? { booking: draft.args.slot }
      : draft.action === 'decide' ? { repairDecisions: draft.args.decisions }
        : { inspectedFindingsReadBack: true, endingSavesFindings: true, callsCustomer: draft.callsCustomer }
    clearTimeout(replyTimer)
    const accepted = draft.action === 'book' && acceptsBookingAsOffered(transcript)
      ? { concern: '' } : await reviewSpokenReply(key, context, transcript).catch(() => null)
    if (stopped || spokenTurns !== turn || proposal !== draft || inputActive) return true
    if (!accepted) {
      armReplyTimer()
      return false
    }
    if (draft.action === 'book') {
      if (accepted.concern && !usesAnotherCallLanguage(accepted.concern, 'en')) draft.args.concern = accepted.concern
      finishBooking()
    } else if (draft.action === 'decide') finishRepairQuote()
    else finishMechanicFindings()
    sendFarewell()
    return true
  }
  const sendFarewell = () => {
    if (farewellSent) return
    farewellSent = true
    stopWaitingForReply()
    bookingReplies = [[]]
    emit({
      changed: true, content: { turnComplete: true }, complete: completion,
      ...(role === 'mechanic' ? { jobState: { ...workspaceView(visit, workspace.visits), voiceAvailable: Boolean(key) } } : {}),
    })
    stop()
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    clearTimeout(timeout)
    clearTimeout(sessionLimit)
    stopWaitingForReply()
    ws.close()
    output.end()
    if (workspace.live?.stop === stop) workspace.live = null
  }
  const timeout = setTimeout(() => { emit({ error: 'Gemini did not connect in time. Pick up again to retry.' }); stop() }, 12000)
  const sessionLimit = hosted ? setTimeout(() => {
    emit({ error: 'This voice session reached its time limit. Pick up again to continue.' })
    stop()
  }, 4 * 60 * 1000) : undefined
  workspace.live = { stop, finishFindings() {
    if (role !== 'mechanic') throw Error('There is no open mechanic voice session.')
    if (inputActive) throw Error('Wait until GIVA has captured the current finding before ending.')
    if (proposal?.action !== 'confirm_findings') return { saved: false }
    finishMechanicFindings()
    return { saved: true, calling: visit.phase === 'approval', line: completion.line }
  }, input(chunks, start, end) {
    if (!ready || ws.readyState !== WebSocket.OPEN) throw Error('Voice is still connecting.')
    if (start) {
      stopWaitingForReply()
      inputActive = true
      callerCaption = ''
      bookingReplies = [[]]
      bookingReplySent = false
      bookingLiveCaption = null
      bookingToolResolved = false
      calendarPromptPlayed = false
      replyRetried = false
      previousBooking = null
      checkedCorrection = null
      askedToMatchLanguage = false
      readbackAudio = false
      replyDelivered = false
      deferredReply = []
      send({ realtimeInput: { activityStart: {} } })
    }
    for (const data of chunks) send({ realtimeInput: { audio: { data, mimeType: 'audio/pcm;rate=16000' } } })
    if (end) {
      inputActive = false
      spokenTurns++
      send({ realtimeInput: { activityEnd: {} } })
      awaitingReply = true
      armReplyTimer()
    }
  } }
  output.onClose?.(stop)
  ws.addEventListener('open', () => send({
    setup: {
      model: 'models/' + liveModel,
      generationConfig: { responseModalities: ['AUDIO'] },
      systemInstruction: { parts: [{ text: conversationStyle }, { text: role === 'customer'
        ? `You are GIVA from Focus Service Centre on a synthetic customer call. Start in Malayalam. When the caller requests or starts speaking English, Hindi, Tamil or Malayalam, immediately reply in that language and continue in it until they clearly switch again. If a tool returns replyLanguage, use that language for every sentence of this turn. Stay entirely in that language, without alternate-language phrases. Common English vehicle terms are fine. Brief acknowledgements like OK and names for vehicle parts do not switch the language. Speak the appointment details naturally in the chosen language while using English calendar values in tools. After the opening question, talk directly to the customer without repeating their name or using titles. ${opening ? `The app already greeted Priya in Malayalam, introduced Focus Service Centre and asked if she is Priya. The first audio answers that identity question. Do not greet again.` : 'First read_job_card, greet the caller and ask if they are the named customer. Do not mention the registration yet.'} If the person confirms they are the named customer, call verify_customer with their canonical name, ${visit.customer}, regardless of the spoken language. If someone else answers or says no, call ask_vehicle, ask if this number is the contact for that vehicle, then wait. If they confirm they can speak about the vehicle, call verify_customer with the registration. If they say it is the wrong number or they do not know the vehicle, call end_wrong_number. The app plays the apology, so stay silent after that tool. Share no service details until verified.`
          + (callKind === 'booking'
            ? ' This is a booking call. After identity verification, mention the registration prefix and due day, offer the prechecked Friday slot, ask if you may book it and if there is anything else to check on the vehicle. Ask both in the same turn. If the customer agrees, call confirm_booking right away with any concern they mention in English. Do not check Friday again, repeat the questions or speak after confirming. If they ask for another day or time, call check_service_slot immediately before speaking. The app says one moment while the calendar is checked. Once the tool returns, explain the options briefly, offer the suggested verified time, and ask if you may book it and whether there is anything else to check. If no time is available, explain and offer only the returned alternatives without promising a booking. Use natural phrasing. For Malayalam, ask once in everyday speech whether to book and whether the vehicle needs anything else checked. Save a faithful English translation of any concern, keeping the spoken answer in the caller’s language. Leave prices out.'
            : ' This is a repair approval call. In at most two short sentences, explain the repair findings and item prices and ask which items the customer wants replaced. Leave out registration digits and save the AC update for when asked. Do not request permission to do them all. Answer the latest question before asking for a decision. If the customer asks how long the extra work takes, explain repairTiming.additionalHours and repairTiming.pickup as an estimate. For an AC question, answer from the current job card first. If the caller also gives clear repair choices, pass acStatusRequested to the quote tool so its spoken AC answer comes before the work, total, pickup and single confirmation question. If the caller asks about the AC after hearing a quote and keeps the same selection, give the recorded AC status first, then restate the unchanged total and pickup from the latest quote and leave the approval open. Do not repeat the confirmation question for that same quote. If the AC status only says checked or in progress, do not infer a cause or claim it is fixed. When the choices are clear, silently call propose_decisions as your first action, with no spoken preamble. Set acStatusRequested to true when the customer asks about the AC in the same reply. The app will read back the exact work, total and pickup and ask the only confirmation question. Never say the work is approved before confirmation. Keep undecided items pending and keep advisor review items out of the quote. If everything is deferred, use the regular pickup estimate.')
          + ' Treat the latest complete spoken reply as controlling. If it is cut off, unclear, or does not answer the question, ask a short follow-up about the missing information rather than guessing or jumping to a standard reply. Never repeat a suggestion the caller just rejected.'
          + (callKind === 'booking'
            ? ' Finish tool calls before speaking a readback. Ask for confirmation once in a single response, then wait for the caller. If the speaker corrects you, check the corrected details. Call confirm_booking immediately after clear spoken agreement to the latest readback, bringing along any new vehicle concern. Do not ask again or speak on that turn. The app plays the thank-you line after saving.'
            : ' Use the meaning of the whole spoken reply to determine whether they accept the latest quote. Do not require a specific word or phrase. A new question, condition, or different choice requires a response or a revised quote before saving. When the caller clearly accepts, call confirm_repair_quote silently. The app plays the thank-you line and ends the call when all item decisions are saved.')
        : 'You are GIVA in the mechanic app. Match the mechanic’s language, using natural Malayalam by default. Read the job card first. Preserve every dictated finding and clarify anything ambiguous. Call propose_findings with every finding added or corrected in the latest mechanic reply. Write all part names and notes in English for the job card, and keep the spoken conversation in the mechanic’s language. Read back the complete updated list from the tool, including earlier findings, with the verified stock and price, or say an item needs advisor review. Read the list in declarative sentences only. Do not ask any question at the end of the readback. The app asks whether there is anything else and explains that if there is nothing else it will save the job card, close the session, and call the customer if needed. Interpret the entire spoken reply in context. If it clearly means the mechanic is finished and accepts the stated next steps, silently call finish_findings_review even if their wording is different. Do not require particular words or ask for another yes. If they add or correct a finding, update the list. If they ask a different question, answer it and keep the session open. If their intent is unclear or they decline to save or, where applicable, ask to delay the call, ask a brief clarifying question and keep the session open. The app plays the thank-you and closes the mechanic session before ringing the customer. When the mechanic adds or corrects another finding, call propose_findings with the new or corrected item, then read back the whole updated list and let the app ask if there is anything else. Do not infer a diagnosis.' }] },
      tools: [{ functionDeclarations: declarations.filter(({ name }) => allowed.includes(name)) }],
      inputAudioTranscription: {}, outputAudioTranscription: {},
      realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
    },
  }))
  ws.addEventListener('message', async ({ data }) => {
    try {
      const msg = JSON.parse(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'))
      if (stopped) return
      if ('setupComplete' in msg) {
        clearTimeout(timeout)
        ready = true
        if (opening) visit.events.push('GIVA checked the customer record')
        emit({ ready: true, ...(opening ? { opening, changed: true } : {}) })
        if (role === 'customer' && !opening) send({ realtimeInput: { text: 'Look up the customer name and ask if you are speaking with them. Wait for their answer.' } })
      }
      if (msg.serverContent?.inputTranscription?.text) callerCaption += msg.serverContent.inputTranscription.text
      if (role === 'customer' && (msg.toolCall || msg.serverContent?.generationComplete || msg.serverContent?.turnComplete)) {
        callLanguage = callLanguageFromSpeech(callerCaption) ?? callLanguage
      }
      if ((msg.toolCall || msg.serverContent?.generationComplete || msg.serverContent?.turnComplete) && proposal?.action === 'book'
        && spokenTurns > proposal.turn && mentionsDifferentSlot(proposal.args.slot, callerCaption)) {
        previousBooking = proposal.args
        proposal = null
      }
      if (msg.toolCall) {
        armReplyTimer()
        const functionResponses = msg.toolCall.functionCalls.map(({ id, name, args }) => {
          try {
            if (!allowed.includes(name)) throw Error('This tool is unavailable in this conversation.')
            if (completion) throw Error('The conversation is closing.')
            if (role === 'customer' && !customerVerified && !identityTools.includes(name)) {
              throw Error('Verify the customer or vehicle contact before discussing or changing the visit.')
            }
            let response
            if (name === 'read_job_card') {
              visit.events.push('GIVA looked up the job card')
              response = { job: role === 'customer' ? customerJob() : view(visit) }
            } else if (name === 'verify_customer') {
              if (!spokenTurns || (vehicleCheckTurn !== null && spokenTurns <= vehicleCheckTurn)) {
                throw Error('Wait for a spoken answer to the identity question.')
              }
              const registration = value => String(value ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase()
              const matches = vehicleCheckTurn === null
                ? args?.customer?.trim().toLowerCase() === visit.customer.toLowerCase()
                : registration(args?.registration) === registration(visit.registration)
              if (!matches) throw Error('The confirmed details do not match the customer record.')
              if (!customerVerified) visit.events.push(vehicleCheckTurn === null ? 'GIVA verified the customer name' : 'GIVA verified the vehicle contact')
              if (!customerVerified && standardSlot) {
                proposal = { action: 'book', args: { slot: standardSlot, concern: '' }, turn: spokenTurns }
                bookingReplies = [[]]
                bookingToolResolved = true
              }
              if (!customerVerified && callKind === 'approval') repairIntroTurn = spokenTurns
              customerVerified = true
              response = { verified: true, callKind, job: customerJob(), suggestedSlot: standardSlot }
            } else if (name === 'ask_vehicle') {
              if (!spokenTurns || customerVerified) throw Error('Use this only after someone else answers.')
              vehicleCheckTurn = spokenTurns
              response = { registration: visit.registration }
            } else if (name === 'end_wrong_number') {
              if (customerVerified || vehicleCheckTurn === null || spokenTurns <= vehicleCheckTurn) {
                throw Error('Ask about the vehicle and wait for an answer before ending as a wrong number.')
              }
              act(visit, 'wrong_number')
              completion = { line: callLines['closing-wrong-number'] }
              response = { closing: true }
            } else if (name === 'check_service_slot') {
              const time = String(args.time ?? '').toUpperCase().replace(/\s/g, '').replace(/^(\d{1,2})(AM|PM)$/, '$1:00$2')
              const day = String(args.day ?? '').trim()
              const previouslyChecked = visit.lastSlotCheck?.available.find(slot => {
                const [slotDay, ...slotTime] = slot.split(' ')
                return slotDay.toLowerCase() === day.toLowerCase() && slotTime.join('') === time
              })
              if (!previouslyChecked && !calendarPromptPlayed) {
                emit({ calendarLine: callLines['checking-slot-' + callLanguage] })
                calendarPromptPlayed = true
              }
              response = previouslyChecked
                ? { requested: previouslyChecked, available: [previouslyChecked], alternatives: [] }
                : act(visit, 'check_slot', args)
              bookingToolResolved = true
              bookingReplies = [[]]
              if (proposal?.action === 'book' && !response.available.includes(proposal.args.slot)) {
                previousBooking = proposal.args
                proposal = null
              }
              const [checkedSlot] = response.available
              if (previouslyChecked && proposal?.args.slot === checkedSlot && proposal.readBack && spokenTurns > proposal.turn) {
                response = { ...response, next: 'The offered time is already checked. If the caller accepts, call confirm_booking now with any concern. Do not ask again.' }
              } else if (checkedSlot && !mentionsDifferentSlot(checkedSlot, callerCaption)) {
                const concern = String(args.concern || previousBooking?.concern || proposal?.args.concern || '').trim()
                if (/[\u0900-\u097f\u0b80-\u0bff\u0d00-\u0d7f]/.test(concern)) {
                  throw Error('Translate the concern to English for the job card, then call check_service_slot with intent select again. Continue the call in the caller’s language.')
                }
                proposal = { action: 'book', args: { slot: checkedSlot, concern }, turn: spokenTurns }
                bookingReplies = [[]]
                visit.events.push(`GIVA prepared a readback for ${visit.customer}`)
                response = { ...response, available: [checkedSlot], proposed: { slot: checkedSlot, concern, pickup: estimate(visit).pickup }, next: 'Offer this one exact time as available. Ask if you may book it and if there is anything else to check on the vehicle, then wait for one answer. Nothing is reserved or booked.' }
              } else if (previousBooking && response.available.length === 1 && /\d/.test(args.time ?? '')) {
                checkedCorrection = { ...previousBooking, slot: checkedSlot }
                bookingReplies = [[]]
              }
            } else if (name === 'finish_findings_review') {
              if (proposal?.action !== 'confirm_findings' || !awaitingConfirmation()) {
                throw Error('Wait for the mechanic’s spoken reply to the closing question before saving the reviewed findings.')
              }
              finishMechanicFindings()
              response = { saved: true, calling: visit.phase === 'approval' }
            } else if (name === 'confirm_repair_quote' || name === 'confirm_booking') {
              if (!awaitingConfirmation()) throw Error('Wait for the caller to accept the readback after it has finished.')
              if (name === 'confirm_booking') {
                if (proposal.action !== 'book') throw Error('A checked booking slot is required.')
                const concern = String(args.concern ?? '').trim()
                if (usesAnotherCallLanguage(concern, 'en')) throw Error('Translate the concern into English before saving.')
                if (concern) proposal.args.concern = concern
                finishBooking()
                response = { saved: true, finished: true, job: customerJob() }
              } else {
                if (proposal.action !== 'decide') {
                  throw Error('Wait for the caller’s spoken acceptance of the repair readback before saving.')
                }
                const finished = finishRepairQuote()
                response = { saved: true, finished, job: customerJob() }
              }
            } else if (name === 'propose_decisions') {
              const { acStatusRequested, ...decisions } = args ?? {}
              response = prepareRepairQuote(decisions, acStatusRequested)
            } else {
              const action = 'confirm_findings'
              const earlier = proposal?.args.findings ?? []
              const findings = mergeInspectionFindings(earlier, args?.findings)
              if (findings.some(({ item, note }) => [item, note].some(text => usesAnotherCallLanguage(String(text ?? ''), 'en')))) {
                throw Error('Translate the updated finding names and notes into English and submit them again. Keep speaking in the mechanic’s language.')
              }
              const actionArgs = { findings }
              const preview = structuredClone(visit)
              act(preview, action, actionArgs)
              proposal = { action, args: actionArgs, turn: spokenTurns, callsCustomer: preview.phase === 'approval' }
              replyDelivered = false
              readbackAudio = false
              deferredReply = []
              const review = findings.map(({ item, note }) => {
                const match = Object.hasOwn(catalogue, item) ? catalogue[item] : null
                const label = match?.name ?? item
                const result = match ? `${match.stock} in stock · ₹${match.price.toLocaleString('en-IN')}`
                  : item === 'ac' ? 'AC update linked to the customer’s concern' : 'Needs advisor review · no catalogue match'
                const check = `${label} · ${result}`
                if (!visit.events.includes(check)) visit.events.push(check)
                return { label, note, result }
              })
              response = { saved: false, details: actionArgs, estimated: view(preview).estimate, findings: review }
              emit({ findings: review })
            }
            if (!completion) emit({
              changed: true,
              ...(name === 'verify_customer' && vehicleCheckTurn === null ? { speaker: visit.customer } : {}),
            })
            return { id, name, response: role === 'customer' ? { ...response, replyLanguage: callLanguages[callLanguage] } : response }
          } catch (error) { return { id, name, response: { error: error.message } } }
        })
        if (ws.readyState === WebSocket.OPEN) send({ toolResponse: { functionResponses } })
        if (completion) {
          sendFarewell()
          return
        }
      }
      if (msg.serverContent) {
        if (farewellSent) return
        const turnFinished = msg.serverContent.generationComplete || msg.serverContent.turnComplete
        if (msg.serverContent.turnComplete && awaitingConfirmation()) {
          if (msg.serverContent.inputTranscription) emit({ content: { inputTranscription: msg.serverContent.inputTranscription } })
          if (await reviewUnresolvedConfirmation()) return
          // The final input caption has already been forwarded during the review.
          delete msg.serverContent.inputTranscription
        }
        if (role === 'customer' && callKind === 'booking') {
          const { modelTurn, outputTranscription, generationComplete, waitingForInput, turnComplete, ...callerContent } = msg.serverContent
          if (Object.keys(callerContent).length) emit({ content: callerContent })
          if (completion) return
          if (callerContent.interrupted) bookingReplies = [[]]
          if (modelTurn || outputTranscription) {
            const content = { modelTurn, outputTranscription }
            if (bookingLiveCaption !== null) {
              bookingLiveCaption += outputTranscription?.text ?? ''
              emit({ content })
            } else if (!bookingReplySent) {
              const draft = bookingReplies.at(-1)
              draft.push(content)
              const caption = draft.map(part => part.outputTranscription?.text ?? '').join('')
              const hasAudio = draft.some(part => part.modelTurn?.parts?.some(audio => audio.inlineData?.data))
              const finalDecisionPending = proposal?.readBack && spokenTurns > proposal.turn
              if (bookingToolResolved && !finalDecisionPending && hasAudio && caption.trim().length >= 25
                && (callLanguage === 'en' || callLanguageFromSpeech(caption) === callLanguage)
                && !usesAnotherCallLanguage(caption, callLanguage)) {
                bookingLiveCaption = caption
                for (const part of draft) emit({ content: part })
                bookingReplies = [[]]
              }
            }
            armReplyTimer()
          }
          if (generationComplete && bookingReplies.at(-1).length) bookingReplies.push([])
          if (generationComplete || turnComplete) {
            if (bookingLiveCaption !== null) {
              let questions
              if (proposal?.turn === spokenTurns) {
                proposal.readBack = true
                questions = bookingQuestions(bookingLiveCaption)
              }
              bookingLiveCaption = null
              bookingReplySent = true
              stopWaitingForReply()
              emit({ content: { generationComplete, turnComplete, waitingForInput: true }, ...questions })
              return
            }
            if (!proposal && checkedCorrection && mentionsSlotTime(checkedCorrection.slot, callerCaption)) {
              // Carry the existing concern through a calendar-verified time correction.
              proposal = { action: 'book', args: checkedCorrection, turn: spokenTurns }
            }
            if (bookingReplySent) {
              if (turnComplete) emit({ content: { turnComplete, waitingForInput } })
              return
            }
            const spokenReplies = bookingReplies.filter(reply => reply.length)
            const spokenCaption = spokenReplies.flat().map(content => content.outputTranscription?.text ?? '').join('')
            if (!turnComplete && (!customerVerified || !bookingToolResolved || spokenCaption.trim().length < 25 || !/[.?!।！。]$/.test(spokenCaption.trim())
              || usesAnotherCallLanguage(spokenCaption, callLanguage))) return
            if (!askedToMatchLanguage && usesAnotherCallLanguage(spokenCaption, callLanguage)) {
              askedToMatchLanguage = true
              bookingReplies = [[]]
              send({ realtimeInput: { text: 'Answer the last caller turn once again, entirely in ' + callLanguages[callLanguage] + '. Keep the same verified details and single question. Do not start over or repeat any tool calls already completed.' } })
              armReplyTimer()
              return
            }
            const audibleReplies = spokenReplies.filter(reply => reply.some(content => content.modelTurn?.parts?.some(part => part.inlineData?.data)))
            if (!audibleReplies.length) {
              if (turnComplete && !replyRetried) retryReply()
              return
            }
            let replies = audibleReplies
            let questions
            if (proposal?.turn === spokenTurns) {
              // A tool follow-up can produce two drafts. Play a single validated readback.
              const captionOf = reply => reply.map(content => content.outputTranscription?.text ?? '').join('')
              const asksConfirmation = reply => asksToConfirm(captionOf(reply))
              const readback = audibleReplies.findLast(asksConfirmation) ?? audibleReplies.at(-1)
              replies = readback ? [readback] : []
              proposal.readBack = Boolean(readback)
              if (readback) {
                const caption = captionOf(readback)
                questions = bookingQuestions(caption)
              }
            }
            bookingReplySent = true
            stopWaitingForReply()
            for (const reply of replies) {
              for (const content of reply) emit({ content })
              emit({ content: { generationComplete: true } })
            }
            bookingReplies = [[]]
            emit({ content: { turnComplete, waitingForInput: waitingForInput ?? !turnComplete }, ...questions })
          }
          return
        }
        if (msg.serverContent.turnComplete && await recoverRepairChoices()) {
          if (msg.serverContent.inputTranscription) emit({ content: { inputTranscription: msg.serverContent.inputTranscription } })
          return
        }
        if (proposal?.action === 'decide' && proposal.turn === spokenTurns) {
          const { inputTranscription, interimInputTranscription } = msg.serverContent
          if (inputTranscription || interimInputTranscription) emit({ content: { inputTranscription, interimInputTranscription } })
          return
        }
        if ((role === 'customer' && callKind === 'approval' && repairIntroTurn !== null && spokenTurns > repairIntroTurn)
          || (role === 'mechanic' && awaitingConfirmation())) {
          const { modelTurn, outputTranscription, ...content } = msg.serverContent
          if (modelTurn || outputTranscription) deferredReply.push({ modelTurn, outputTranscription })
          if (!content.turnComplete) {
            if (content.inputTranscription || content.interimInputTranscription) emit({ content })
            if (modelTurn || outputTranscription) armReplyTimer()
            return
          }
          for (const part of deferredReply) emit({ content: part })
          if (deferredReply.some(part => part.modelTurn?.parts?.some(audio => audio.inlineData?.data))) stopWaitingForReply()
          deferredReply = []
          replyDelivered = true
          emit({ content })
          if (awaitingReply && !replyRetried) retryReply()
          return
        }
        if (proposal?.turn === spokenTurns && deferredReply.length) deferredReply = []
        if (replyDelivered) {
          const { inputTranscription, interimInputTranscription, turnComplete, waitingForInput } = msg.serverContent
          emit({ content: { inputTranscription, interimInputTranscription, turnComplete, waitingForInput } })
          return
        }
        const hasAudio = msg.serverContent.modelTurn?.parts?.some(part => part.inlineData?.data)
        readbackAudio ||= Boolean(hasAudio)
        if (turnFinished && readbackAudio) {
          replyDelivered = true
          if (proposal?.turn === spokenTurns) {
            proposal.readBack = true
            if (role === 'mechanic') {
              stopWaitingForReply()
              emit({ content: msg.serverContent })
              emit({ mechanicReadback: [callLines[proposal.callsCustomer ? 'mechanic-review-call-ml' : 'mechanic-review-save-ml']] })
              return
            }
          }
        }
        if (msg.serverContent.modelTurn?.parts?.some(part => part.inlineData?.data) || completion) stopWaitingForReply()
        if (msg.serverContent.turnComplete && awaitingReply) {
          if (!replyRetried) retryReply()
          return
        }
        const complete = msg.serverContent.turnComplete && completion
        emit({ content: msg.serverContent, ...(complete ? { complete } : {}) })
        if (complete) completion = null
      }
    } catch {
      emit({ error: 'Gemini returned an unreadable response. Pick up again to retry.' })
      stop()
    }
  })
  ws.addEventListener('error', () => { emit({ error: 'Gemini connection failed. Check the key, model and network.' }); stop() })
  ws.addEventListener('close', ({ code }) => {
    if (stopped) return
    emit({ error: ready
      ? 'Gemini voice disconnected. Pick up again to reconnect.'
      : `Gemini closed the connection before setup completed (code ${code}). Check model access and API key.` })
    stop()
  })
}

const files = { '/': ['index.html', 'text/html'], '/style.css': ['style.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'], '/mic.js': ['mic.js', 'text/javascript'], '/giva-brand.png': ['giva-brand.png', 'image/png'], '/swift.jpg': ['swift.jpg', 'image/jpeg'], '/phone-wallpaper.jpg': ['phone-wallpaper.jpg', 'image/jpeg'], '/advisor-wallpaper.webp': ['advisor-wallpaper.webp', 'image/webp'] }
for (const line of Object.values(callLines)) files[line.path] = [line.path.slice(1), 'audio/wav']
const server = createServer(async (req, res) => {
  const json = (status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  try {
    const host = req.headers.host ?? ''
    const allowedHost = hosted ? /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/i.test(host)
      : [`127.0.0.1:${port}`, `localhost:${port}`].includes(host)
    if (!allowedHost || (req.headers.origin && req.headers.origin !== (hosted ? 'https://' : 'http://') + host)) {
      return json(403, { error: 'Open GIVA directly in your browser.' })
    }
    const url = new URL(req.url, 'http://localhost')
    if (req.method === 'GET' && files[url.pathname]) {
      const [name, type] = files[url.pathname]
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' })
      return res.end(await readFile(new URL('./public/' + name, import.meta.url)))
    }
    if (req.method === 'GET' && url.pathname === '/state') {
      const workspace = requestWorkspace(req, res)
      if (!workspace) return json(503, { error: 'GIVA is busy. Try again in a moment.' })
      return json(200, { ...workspaceView(workspace.visit, workspace.visits), voiceAvailable: Boolean(key) })
    }
    if (req.method !== 'POST' || !['/action', '/voice', '/audio', '/voice-events'].includes(url.pathname)) return json(404, { error: 'Not found' })
    if (!req.headers['content-type']?.startsWith('application/json') || req.headers['sec-fetch-site'] === 'cross-site') return json(403, { error: 'Open GIVA to continue.' })
    let raw = ''
    for await (const chunk of req) {
      raw += chunk
      if (raw.length > 350_000) return json(413, { error: 'Payload too large' })
    }
    const data = JSON.parse(raw || '{}')
    const workspace = requestWorkspace(req, res)
    if (!workspace) return json(409, { error: 'Refresh GIVA to start a new visit.' })
    let { visit, visits, live } = workspace
    if (url.pathname === '/voice') {
      if (!key || !['customer', 'mechanic'].includes(data.role)) return json(400, { error: 'Live voice requires a key and a valid role.' })
      if (data.role === 'customer' ? visit.wrongNumber || visit.callEnded || !['booking', 'approval'].includes(visit.phase) : visit.phase !== 'inspection') {
        return json(400, { error: 'The job card has no active conversation for this role.' })
      }
      if (!reserveHostedVoice(workspace)) return json(429, { error: 'Voice capacity is temporarily full. Please try again later.' })
      if (hosted) return json(200, { voiceId: startHostedVoice(data.role, workspace) })
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
      })
      res.flushHeaders()
      return startVoice(data.role, {
        emit(payload) { if (!res.writableEnded) res.write(`data: ${JSON.stringify(payload)}\n\n`) },
        end() { res.end() },
        onClose(stop) { res.on('close', stop) },
      }, workspace)
    }
    if (url.pathname === '/voice-events') {
      const { delivery } = workspace
      if (!delivery || data.voiceId !== delivery.id) return json(409, { error: 'Pick up again to reconnect your voice session.' })
      if (data.stop) live?.stop()
      if (!delivery.updates.length && !delivery.done) {
        await once(delivery.signal, 'update', { signal: AbortSignal.timeout(900) }).catch(error => {
          if (error.name !== 'AbortError') throw error
        })
      }
      return json(200, { events: delivery.updates.splice(0), done: delivery.done })
    }
    if (url.pathname === '/audio') {
      if (hosted && data.voiceId !== workspace.delivery?.id) return json(409, { error: 'Pick up again to reconnect your voice session.' })
      if (hosted && workspace.delivery?.done) return json(200, { ok: true })
      if (!live || !Array.isArray(data.chunks) || data.chunks.some(chunk => typeof chunk !== 'string')) return json(400, { error: 'No active voice session.' })
      live.input(data.chunks, data.start, data.end)
      return json(200, { ok: true })
    }
    let result
    if (data.action === 'reset') {
      live?.stop()
      visits = newVisits()
      visit = visits['GIVA-1042']
    } else if (data.action === 'end_mechanic_voice') {
      result = live ? live.finishFindings() : { saved: false }
      live?.stop()
    } else if (data.action === 'start_sample_approval') {
      live?.stop()
      visit = sampleApprovalVisit()
      visits[visit.id] = visit
    } else if (data.action === 'start_booking') {
      const reminder = visits['GIVA-1042']
      if (live || visit !== reminder && !visit.callEnded && !visit.wrongNumber && ['booking', 'approval', 'waiting'].includes(visit.phase)) {
        throw Error('Finish the current call before running the service check.')
      }
      result = act(reminder, data.action, data.args)
      visit = reminder
    } else if (data.action === 'select_job') {
      const id = data.args?.id
      if (!Object.hasOwn(visits, id) || !visits[id].technician) throw Error('Choose an assigned vehicle.')
      live?.stop()
      visit = visits[id]
    } else {
      result = act(visit, data.action, data.args)
      if (data.action === 'end_call') live?.stop()
    }
    workspace.visit = visit
    workspace.visits = visits
    return json(200, { ...workspaceView(visit, visits), voiceAvailable: Boolean(key), result })
  } catch (error) {
    if (!res.headersSent) json(400, { error: error.message })
    else res.end()
  }
})
server.listen(port, hosted ? '0.0.0.0' : '127.0.0.1', () =>
  console.log(`GIVA · Port ${port} · ${key ? 'Live voice enabled' : 'rehearsal mode'}`))
