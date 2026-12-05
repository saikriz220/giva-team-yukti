const $ = id => document.getElementById(id)
const money = value => '₹' + value.toLocaleString('en-IN')
const deviceTime = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
const deviceDate = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })
const phaseLabels = {
  booked: 'Booked', inspection: 'In inspection', approval: 'Approval pending',
  waiting: 'Retry queued', work: 'Work authorised', review: 'Invoice review', done: 'Ready for pickup',
}
let state
let session = null
let busy = false
let profile = 'advisor'
let advisorHome = false
let advisorActivityMode = 'closed'
const activityEventsRendered = new Map()
let bookingDialogue = []
let selectedJob = null
let showVehicleQueue = false
let queueApprovalsOnly = false
const staffChatStarted = { advisor: false, mechanic: false }
let connectedAt = 0
let responseMs = null
let renderedEvents = 0
let pendingJobCard = null
let pendingRepairCall = null
let findingDraft = null
let checkedFinding = null
let typedFindings = []
let retryAfterError = 0
let ringtone = null
let ringInterval = null
let ringTones = []
let ringtoneMuted = false

function element(tag, content, className) {
  const node = document.createElement(tag)
  node.textContent = content
  if (className) node.className = className
  return node
}

async function request(path, body, options = {}) {
  const response = await fetch(path, body === undefined ? options : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...options,
  })
  if (!response.ok) throw Error((await response.json()).error)
  return response
}

async function refresh() {
  state = await (await request('/state')).json()
  render()
}

async function run(fn) {
  if (busy) return
  busy = true
  $('notice').textContent = ''
  try { await fn() } catch (error) { $('notice').textContent = error.message }
  finally { busy = false; render() }
}

function uiIcon(name) {
  const namespace = 'http://www.w3.org/2000/svg'
  const icon = document.createElementNS(namespace, 'svg')
  icon.setAttribute('class', 'ui-icon')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('aria-hidden', 'true')
  const shape = document.createElementNS(namespace, 'use')
  shape.setAttribute('href', '#icon-' + name)
  icon.append(shape)
  return icon
}

function addButton(text, fn, { secondary = false, target = 'actions', dial = '', icon = '' } = {}) {
  const button = element('button', text, secondary ? 'quiet' : '')
  if (dial) {
    const handset = element('span', '', 'dial-icon')
    handset.setAttribute('aria-hidden', 'true')
    button.className = 'dial ' + dial
    button.prepend(handset)
  }
  if (icon) {
    button.classList.add('button-with-icon')
    button.prepend(uiIcon(icon))
  }
  button.addEventListener('click', () => run(fn))
  $(target).append(button)
}

async function action(name, args) {
  const previousPhase = state.phase
  const previousId = state.id
  state = await (await request('/action', { action: name, args })).json()
  if (state.id !== previousId) {
    renderedEvents = 0
    pendingJobCard = null
    pendingRepairCall = null
    $('transcript').replaceChildren()
  }
  if (state.phase !== previousPhase || state.id !== previousId) {
    if (['booking', 'approval'].includes(state.phase)) responseMs = null
  }
  return state.result
}

function row(label, value, flagged = false) {
  const div = element('div', '', 'row' + (flagged ? ' bad' : ''))
  div.append(element('span', label), element('strong', value))
  return div
}

const activityLog = 'advisor-activity-log'
const bookingStartEvent = 'Service reminders queued · calling Priya first'
const repairStartEvent = 'Inspection complete · approval call ringing'
const inspectionStartEvent = 'Vehicle checked in · inspection started'
const manualReviewEvent = 'Inspection complete · advisor to review findings outside the catalogue'

function chatEntry(name, text, kind, target = 'transcript') {
  const isPerson = kind === 'person'
  const entry = element('div', '', `chat-entry ${isPerson ? '' : 'agent '}${kind}`)
  const body = element('p', text)
  const avatar = element('span', isPerson ? name[0] : '', isPerson ? 'caption-avatar' : 'caption-avatar giva-mark')
  avatar.setAttribute('aria-hidden', 'true')
  const bubble = element('div', '', 'caption-bubble')
  bubble.append(element('strong', name), body)
  entry.append(avatar, bubble)
  const transcript = $(target)
  transcript.append(entry)
  if (target === activityLog) entry.dataset.jobId = state.id
  if (target === activityLog && session?.kind === 'booking' && ['agent', 'person'].includes(kind)) {
    bookingDialogue.push(body)
  }
  transcript.scrollTop = transcript.scrollHeight
  return body
}

function appendJobCardEntry(target, revised = false) {
  const heading = revised ? 'Job card updated' : 'Job card created'
  const body = chatEntry(heading, `${state.id} · ${state.customer}`, 'action job-activity', target)
  if (target === activityLog) {
    const details = element('div', '', 'activity-job-details')
    details.append(...jobCardRows(state))
    body.parentElement.append(details)
    if (revised) {
      body.closest('.chat-entry').classList.add('repair-card')
      const continueButton = element('button', 'Back to job', 'quiet')
      continueButton.type = 'button'
      continueButton.addEventListener('click', () => {
        advisorActivityMode = 'minimized'
        renderAdvisorActivity()
        $('advisor-activity-toggle').focus()
      })
      body.parentElement.append(continueButton)
    } else if (state.phase === 'booked') {
      const mechanic = element('button', 'Open mechanic queue', 'quiet')
      mechanic.type = 'button'
      mechanic.addEventListener('click', openMechanicQueue)
      body.parentElement.append(mechanic)
    }
  } else {
    const button = element('button', 'View job card', 'quiet')
    button.addEventListener('click', () => openJobDialog())
    body.parentElement.append(element('p', `Advisor ${state.advisor} · Mechanic ${state.technician}`), button)
  }
  $(target).scrollTop = $(target).scrollHeight
}

function syncActions() {
  if (state.events.length < renderedEvents) {
    $('transcript').replaceChildren()
    renderedEvents = 0
    pendingJobCard = null
  }
  const bookingStart = state.events.indexOf(bookingStartEvent)
  const bookingEnd = state.events.findIndex(event => event.startsWith(`Created job card ${state.id}`))
  const inspectionStart = state.events.indexOf(inspectionStartEvent)
  const repairEnd = state.events.indexOf('Mechanic confirmed approved work completed')
  let activityCursor = activityEventsRendered.get(state.id) ?? 0
  const repairCallText = `Inspection complete · calling ${state.customer} for repair approval.`
  for (let index = renderedEvents; index < state.events.length; index++) {
    const event = state.events[index]
    const bookingEvent = bookingStart !== -1 && index >= bookingStart && (bookingEnd === -1 || index <= bookingEnd)
    const repairEvent = inspectionStart !== -1 && index >= inspectionStart && (repairEnd === -1 || index < repairEnd)
    const target = bookingEvent || repairEvent ? activityLog : 'transcript'
    if (event === bookingStartEvent) {
      chatEntry('GIVA', `I’m initiating a booking call to ${state.customer}.`, 'agent advisor-only-entry')
      if (!activityCursor && ['booking', 'waiting'].includes(state.phase)) advisorActivityMode = 'minimized'
    }
    if (target === activityLog) {
      if (index < activityCursor) continue
      activityCursor = index + 1
      if (event === repairStartEvent || event === manualReviewEvent) {
        const saved = chatEntry('Findings saved to job card', `${state.id} · ${state.customer}`, 'action job-activity', activityLog)
        const details = element('div', '', 'activity-job-details')
        details.append(row('AC inspection', state.ac), ...findingNoteRows(state))
        saved.parentElement.append(details)
        if (event === repairStartEvent && (state.retryPhase ?? state.phase) === 'approval') {
          if (session?.role === 'mechanic') {
            pendingRepairCall = state.id
            continue
          }
          advisorActivityMode = 'minimized'
        }
      }
    }
    if (index === bookingEnd) {
      if (session?.role === 'customer' && session.kind === 'booking') pendingJobCard = target
      else appendJobCardEntry(target)
    } else if (event.startsWith('Checked ') && event.includes(' service records')) {
      const text = `I checked the service records. ${state.dueVehicles.length} vehicles are due for service in the next seven days.`
      const body = chatEntry('Service check complete', text, 'action due-activity')
      const button = element('button', '', 'quiet advisor-conversations-link')
      button.type = 'button'
      button.setAttribute('aria-haspopup', 'dialog')
      button.setAttribute('aria-controls', 'advisor-conversations')
      button.append(element('span', `Customer conversations (${state.dueVehicles.length})`), uiIcon('arrow-right'))
      button.addEventListener('click', openAdvisorConversations)
      body.parentElement.append(button)
    } else {
      const label = /^(Checking service calendar|Available ·|No match for)/.test(event) ? 'Calendar check'
        : event.startsWith('Booked ') ? 'Booking confirmed'
          : [bookingStartEvent, repairStartEvent].includes(event) || /^(Booking call|Approval call|Call |Wrong number|Retry ringing)/.test(event) ? 'Call'
            : 'GIVA · Action'
      const text = event === bookingStartEvent ? `Booking call to ${state.customer} initiated.`
        : event === repairStartEvent ? repairCallText : event
      chatEntry(label, text, 'action', target)
    }
  }
  renderedEvents = state.events.length
  activityEventsRendered.set(state.id, activityCursor)
  for (const entry of $(activityLog).children) entry.hidden = entry.dataset.jobId !== state.id
  if (pendingJobCard && !session) {
    appendJobCardEntry(pendingJobCard)
    pendingJobCard = null
  }
  if (!session && pendingRepairCall === state.id) {
    pendingRepairCall = null
    advisorActivityMode = 'minimized'
    chatEntry('Call', repairCallText, 'action', activityLog)
  }
}

function startAdvisorServiceCheck() {
  armRingtone()
  advisorHome = false
  staffChatStarted.advisor = true
  return action('start_booking')
}

function canRunServiceCheck() {
  return state.serviceCheckAvailable ?? state.phase === 'due'
}

function openAdvisorConversations() {
  const drawer = $('advisor-conversations')
  if (drawer.open || profile !== 'advisor') return
  $('advisor-conversations-title').textContent = `Customer conversations (${state.dueVehicles.length})`
  $('advisor-due-list').replaceChildren(...state.dueVehicles.map(vehicle => {
    const card = element('details', '', 'advisor-due-vehicle')
    const title = element('summary', '')
    const details = element('div', '', 'advisor-due-details')
    title.append(element('strong', vehicle.id), element('span', 'Queued'))
    details.append(element('p', `${vehicle.vehicle} · Due ${vehicle.due}`), element('p', 'No conversation recorded yet.'))
    card.append(title, details)
    return card
  }))
  drawer.show()
  syncAdvisorBooking()
  drawer.querySelector('button').focus()
}

function syncAdvisorBooking() {
  if (!$('advisor-conversations').open || state.customer !== 'Priya') return
  const card = $('advisor-due-list').firstElementChild
  if (!card) return
  const status = state.slot ? `Booked · ${state.slot}` : state.wrongNumber ? 'Wrong number'
    : state.callEnded ? 'Call ended' : state.phase === 'waiting' ? 'Retry scheduled'
      : session?.role === 'customer' ? 'On the call' : 'Calling'
  const badge = card.querySelector('summary span')
  if (badge.textContent !== status) badge.textContent = status
  const lines = bookingDialogue.filter(body => body.textContent).map(body => `${body.previousElementSibling.textContent}: ${body.textContent}`)
  if (!lines.length) return
  const details = card.querySelector('.advisor-due-details')
  const list = details.querySelector('ul') ?? element('ul', '')
  const snapshot = lines.join('\n')
  if (list.dataset.snapshot === snapshot) return
  list.dataset.snapshot = snapshot
  list.replaceChildren(...lines.map(line => element('li', line)))
  details.lastElementChild.replaceWith(list)
}

function renderAdvisorActivity() {
  const phase = state.retryPhase ?? state.phase
  const booking = ['booking', 'booked'].includes(phase)
  const inspection = profile === 'mechanic' && selectedJob === state.id && phase === 'inspection'
  const repair = ['approval', 'work'].includes(phase)
  const available = activityEventsRendered.get(state.id) > 0
    && (profile === 'advisor' && booking || inspection || repair)
  const wasExpanded = $('advisor-activity-toggle').getAttribute('aria-expanded') === 'true'
  const visible = available && advisorActivityMode !== 'closed'
  const waitingForPickup = session?.role !== 'mechanic' && ['booking', 'approval'].includes(phase) && !state.callEnded && !state.wrongNumber
    && !(session?.role === 'customer' && session.connected)
  const expanded = visible && advisorActivityMode === 'expanded' && !waitingForPickup
  const activity = $('advisor-activity')
  const toggle = $('advisor-activity-toggle')
  toggle.hidden = waitingForPickup
  activity.hidden = !visible
  activity.classList.toggle('expanded', expanded)
  activity.setAttribute('role', expanded ? 'dialog' : 'region')
  $('advisor-activity-log').hidden = !expanded
  $('advisor-activity-open').hidden = !available || visible
  $('advisor-main-column').inert = expanded
  $('advisor-conversation-open').disabled = expanded
  const parent = expanded ? activity : profile === 'mechanic' && selectedJob === state.id ? $('active-job') : $('activity-panel')
  if ($('notice').parentElement !== parent) parent.append($('notice'))
  $('activity-voice-controls').hidden = !expanded || session?.role !== 'mechanic'
  if (session?.role === 'mechanic') {
    const voiceControls = $(expanded ? 'activity-voice-controls' : 'mechanic-voice')
    if ($('voice').parentElement !== voiceControls) voiceControls.append($('voice'))
  }
  if (toggle.getAttribute('aria-expanded') !== String(expanded)) {
    toggle.setAttribute('aria-expanded', String(expanded))
    toggle.setAttribute('aria-label', expanded ? 'Minimize live activity' : 'Expand live activity')
    toggle.title = expanded ? 'Minimize live activity' : 'Expand live activity'
    toggle.replaceChildren(uiIcon(expanded ? 'minimize' : 'expand'))
  }
  if (expanded && !wasExpanded) $(activityLog).scrollTop = $(activityLog).scrollHeight
  if (!available) return
  const status = session?.role === 'mechanic' ? `Inspection findings · ${$('mode').textContent}`
    : phase === 'inspection' ? 'Inspection findings'
    : session?.role === 'customer' ? session.connected
      ? `On the call with ${state.customer} · ${$('mode').textContent}` : `Connecting to ${state.customer}`
    : state.phase === 'waiting' ? 'Retry scheduled'
      : state.wrongNumber ? 'Wrong number'
        : state.callEnded ? 'Call ended'
          : phase === 'booked' ? 'Booking confirmed'
            : phase === 'work' ? state.events.includes(repairStartEvent) ? 'Repair decisions saved' : 'Findings saved'
              : phase === 'approval' ? `Calling ${state.customer} for repair approval` : `Calling ${state.customer}`
  const indicator = $('advisor-activity-status')
  if (indicator.textContent !== status) indicator.textContent = status
}

function findingNoteRows(job) {
  return [
    ...Object.entries(job.items).map(([id, item]) => row(job.catalogue[id].name + ' finding', item.note)),
    ...job.reviewFindings.map(finding => row(finding.name + ' · Needs advisor review', finding.note)),
  ]
}

function jobCardRows(job) {
  return [
    row('Vehicle registration', job.registration), row('Appointment', job.slot), row('Customer concern', job.concern ?? 'None reported'),
    row('Service advisor', job.advisor), row('Mechanic', job.technician),
    row('AC inspection', job.ac), row('Estimated total', money(job.estimate.total)),
    row('Estimated pickup', job.estimate.pickup),
    ...Object.entries(job.items).map(([id, item]) => row(job.catalogue[id].name, item.decision)),
    ...findingNoteRows(job),
  ]
}

function openJobDialog(reviewInvoice = false) {
  if (!state.slot) return
  $('dialog-reference').textContent = state.id
  $('dialog-title').textContent = state.customer + ' · ' + state.vehicle
  const details = $('dialog-details')
  const actions = $('dialog-actions')
  details.replaceChildren()
  actions.replaceChildren()
  if (reviewInvoice && state.invoice.length) {
    details.append(element('h3', state.phase === 'done' ? 'Final invoice' : 'Draft invoice'),
      ...state.invoice.map(line => row(line.name, money(line.price) + (line.flagged ? ' · Check approval' : ''), line.flagged)),
      row('Invoice total', money(state.invoice.reduce((sum, line) => sum + line.price, 0))))
  } else {
    details.append(...jobCardRows(state))
  }
  if (profile === 'advisor' && state.phase === 'review') {
    const change = state.draft ? 'finalize' : 'load_draft'
    addButton(state.draft ? 'Verify & finalise bill' : 'Load draft invoice', async () => {
      await action(change)
      openJobDialog(true)
    }, { target: 'dialog-actions' })
  }
  if (!$('job-dialog').open) $('job-dialog').showModal()
}

async function openAdvisorJob(id, reviewInvoice = false) {
  if (id !== state.id) {
    if (session || !state.callEnded && !state.wrongNumber && ['booking', 'approval', 'waiting'].includes(state.phase)) {
      throw Error('Finish the current call before opening another job card.')
    }
    await action('select_job', { id })
  }
  openJobDialog(reviewInvoice)
}

function latestAssignedJob() {
  return state.assignedJobs.toSorted((a, b) => (b.bookedAt ?? 0) - (a.bookedAt ?? 0) || b.id.localeCompare(a.id))[0]
}

function render() {
  if (!state) return
  const mechanic = profile === 'mechanic'
  const queue = mechanic && showVehicleQueue && !selectedJob
  const mechanicJob = mechanic && selectedJob === state.id
  const home = mechanic ? !staffChatStarted[profile] && !queue && !selectedJob
    : !staffChatStarted.advisor && (advisorHome || !state.events.includes(bookingStartEvent))
  document.body.classList.toggle('workshop', mechanic)
  document.body.classList.toggle('mechanic-job-detail', mechanicJob)
  $('advisor-view').setAttribute('aria-pressed', String(!mechanic))
  $('mechanic-view').setAttribute('aria-pressed', String(mechanic))
  $('workspace-user').textContent = 'Arun Kumar · Mechanic'
  $('workspace-title').textContent = queue ? queueApprovalsOnly ? 'Awaiting approval' : 'Assigned vehicles' : selectedJob ? 'Vehicle inspection' : 'Mechanic workspace'
  $('workspace-subtitle').textContent = queue ? queueApprovalsOnly ? 'Jobs waiting for a customer decision.' : 'Open an assigned vehicle to review its job card.'
    : selectedJob ? 'Record or type the inspection findings.' : 'Find assigned vehicles and open job cards.'
  $('page-heading').hidden = !mechanic || home
  $('giva-start').hidden = !home
  $('conversation-header').hidden = home
  $('activity-panel').setAttribute('aria-labelledby', home ? 'welcome-title' : 'conversation-title')
  $('welcome-title').textContent = mechanic ? 'Good morning, Arun' : 'Good morning, Meera'
  $('tablet-initials').textContent = mechanic ? 'AK' : 'MN'
  $('tablet-person').textContent = mechanic ? 'Arun Kumar' : 'Meera Nair'
  $('tablet-role').textContent = mechanic ? 'Mechanic' : 'Service Advisor'
  $('home-shortcuts').hidden = mechanic
  $('mechanic-shortcuts').hidden = !mechanic
  const latest = latestAssignedJob()
  $('mechanic-latest').disabled = !latest
  $('mechanic-latest-caption').textContent = latest ? `${latest.customer} · ${latest.id}` : 'No assigned job cards yet.'
  $('run-check').hidden = mechanic || !canRunServiceCheck()
  $('advisor-conversation-open').hidden = mechanic || !home || !$('transcript').childElementCount
  $('back-vehicles').hidden = !mechanic || (queue ? !queueApprovalsOnly : !selectedJob)
  $('activity-panel').hidden = queue || mechanicJob
  const composer = $(home ? 'welcome-composer' : 'activity-composer')
  if ($('staff-chat').parentElement !== composer) composer.append($('staff-chat'))
  $('activity-composer').hidden = home
  $('staff-message').placeholder = mechanic ? 'Ask GIVA about your assigned vehicles' : 'Ask GIVA about bookings, job cards or billing…'
  updateVoiceIndicator(session)
  $('jobs-panel').hidden = !queue
  if (queue) renderJobs()
  renderJob()
  renderPhone()
  syncActions()
  renderCallActivity()
  renderAdvisorActivity()
  syncAdvisorBooking()
}

function renderJobs() {
  const jobs = queueApprovalsOnly
    ? state.assignedJobs.filter(job => job.phase === 'approval' || job.phase === 'waiting')
    : state.assignedJobs
  if (!jobs.length) {
    $('job-list').replaceChildren(element('p', queueApprovalsOnly ? 'No jobs are waiting for approval.' : 'No vehicles are assigned.'))
    return
  }
  $('job-list').replaceChildren(...jobs.map(job => {
    const button = element('button', '', 'assigned-job')
    const heading = element('span', '', 'assigned-job-heading')
    heading.append(element('span', job.id, 'eyebrow'),
      element('span', job.phase === 'booked' ? 'Ready for inspection' : phaseLabels[job.phase], 'pill'))
    const inspectionLink = element('span', 'Open inspection', 'assigned-job-link')
    inspectionLink.append(uiIcon('arrow-right'))
    button.append(heading, element('strong', job.customer), element('span', job.vehicle, 'assigned-job-vehicle'),
      element('span', job.concern || 'Routine service', 'assigned-job-concern'),
      inspectionLink)
    button.addEventListener('click', () => run(() => openAssignedJob(job.id)))
    return button
  }))
}

async function openAssignedJob(id) {
  if (selectedJob === id) return
  if (id !== state.id) {
    endVoice()
    await action('select_job', { id })
  }
  selectedJob = id
  showVehicleQueue = false
  resetFindingDraft()
  typedFindings = []
}

function openMechanicQueue() {
  advisorActivityMode = 'minimized'
  switchProfile('mechanic')
  openVehicleQueue()
}

function openVehicleQueue(approvalsOnly = false) {
  queueApprovalsOnly = approvalsOnly
  if (session?.role === 'mechanic') endVoice()
  showVehicleQueue = true
  selectedJob = null
  render()
}

async function handleStaffMessage(message) {
  const mechanic = profile === 'mechanic'
  const speaker = mechanic ? 'Arun' : 'Meera'
  staffChatStarted[profile] = true
  if (!mechanic) advisorHome = false
  const words = message.toLowerCase()
  const job = state.assignedJobs.find(candidate =>
    words.includes(candidate.id.toLowerCase()) || new RegExp(`\\b${candidate.customer.toLowerCase()}\\b`).test(words))

  if (mechanic && /latest|newest|most recent/.test(words)) {
    const latest = latestAssignedJob()
    if (latest) await openAssignedJob(latest.id)
    else chatEntry('GIVA', 'There are no assigned job cards yet.', 'agent')
    return
  }
  if (mechanic && /awaiting approval|waiting for approval|pending approval/.test(words)) {
    openVehicleQueue(true)
    return
  }
  if (mechanic && job && /\b(open|select|inspect|record)\b|job card/.test(words)) {
    await openAssignedJob(job.id)
    syncActions()
    chatEntry(speaker, message, 'person')
    chatEntry('GIVA', `Opened ${job.id} for ${job.customer}. ${job.concern ?? 'Routine service.'}`, 'agent')
    return
  }
  chatEntry(speaker, message, 'person')
  if (!mechanic && (words === 'find a job card' || job && /job card|invoice|bill/.test(words))) {
    if (job) {
      await openAdvisorJob(job.id, /invoice|bill/.test(words))
    } else {
      const body = chatEntry('GIVA', state.assignedJobs.length ? 'Choose a job card.' : 'Job cards appear here when a service is booked.', 'agent')
      for (const assigned of state.assignedJobs) {
        const button = element('button', `${assigned.customer} · ${assigned.id}`, 'quiet advisor-conversations-link')
        button.type = 'button'
        button.addEventListener('click', () => run(() => openAdvisorJob(assigned.id)))
        body.parentElement.append(button)
      }
    }
  } else if (!mechanic && words === 'review bill') {
    if (state.slot) openJobDialog(true)
    else chatEntry('GIVA', 'Open a job card to review the estimate or invoice.', 'agent')
  } else if (!mechanic && words === 'draft a service update') {
    chatEntry('GIVA', state.slot ? 'Draft for ' + state.customer + ': Your vehicle is ' + (phaseLabels[state.phase]?.toLowerCase() ?? 'booked') + '. Estimated pickup is ' + state.estimate.pickup + '.'
      : 'Run the service check and confirm a booking to draft an update for that visit.', 'agent')
  } else if (mechanic && /\b(assigned|queue|list|show my vehicles)\b/.test(words) && !job) {
    chatEntry('GIVA', `You have ${state.assignedJobs.length} assigned vehicles.`, 'agent')
    openVehicleQueue()
  } else if (!mechanic && /\b(run|start|check)\b/.test(words) && /\b(service|reminders|due)\b/.test(words)) {
    if (canRunServiceCheck()) {
      await startAdvisorServiceCheck()
    } else chatEntry('GIVA', 'The service check has already run for this visit.', 'agent')
  } else if (job && /concern|issue|complaint|appointment|status/.test(words)) {
    chatEntry('GIVA', `${job.id} · ${job.customer} · ${phaseLabels[job.phase]}. Customer concern: ${job.concern ?? 'None reported'}.`, 'agent')
  } else if (/calendar|available|appointment|slots/.test(words)) {
    chatEntry('GIVA', `The service calendar shows ${state.slots.join(', ')}.`, 'agent')
  } else if (/concern|issue|complaint/.test(words) && state.slot) {
    chatEntry('GIVA', `${state.customer}’s concern: ${state.concern ?? 'None reported'}.`, 'agent')
  } else if (/due|reminder/.test(words) && state.phase !== 'due') {
    chatEntry('GIVA', `${state.insights.due} vehicles are due in the next seven days. Open the service check in this chat for the list.`, 'agent')
  } else {
    chatEntry('GIVA', mechanic
      ? 'Try “Latest job card”, “Show assigned vehicles” or “Awaiting approval”.'
      : 'Try “Run service check”, “What slots are available?” or ask for a customer’s concern.', 'agent')
  }
}

function renderJob() {
  const mechanic = profile === 'mechanic'
  const job = mechanic && selectedJob === state.id ? state : null
  $('active-job').hidden = !job || !state.slot
  const canInspect = mechanic && job === state && ['booked', 'inspection'].includes(state.phase)
  $('inspection-entry').hidden = !canInspect || !(findingDraft || session?.role === 'mechanic')
  $('inspection-toolbar').hidden = !canInspect || Boolean(session)
  $('job-vehicle-photo').hidden = !mechanic || !job
  $('actions').replaceChildren()
  $('inspection-actions').replaceChildren()
  $('inspection-toolbar').replaceChildren()
  $('invoice').replaceChildren()
  $('invoice').className = ''
  if ($('active-job').hidden) return
  $('job-reference').textContent = job.id
  $('job-title').textContent = job.customer + ' · ' + job.vehicle
  $('job-status').textContent = job.status ?? phaseLabels[state.phase] ?? 'Scheduled'
  const record = $('record')
  record.replaceChildren(row('Customer concern', job.concern ?? 'None reported'))
  record.append(row('Vehicle registration', job.registration), row('Appointment', state.slot), row('Service advisor', state.advisor),
    row('Mechanic', state.technician), row('AC inspection', state.ac),
    row('Estimated total', money(state.estimate.total)), row('Estimated pickup', state.estimate.pickup))
  for (const [id, item] of Object.entries(state.items)) {
    const part = state.catalogue[id]
    const entry = element('div', '', 'item')
    entry.append(row(part.name, item.completed ? 'Completed' : item.decision[0].toUpperCase() + item.decision.slice(1)),
      element('p', item.note), element('p', money(part.price) + ' · ' + part.stock + ' in stock · ' + part.minutes + ' min'))
    record.append(entry)
  }
  for (const finding of state.reviewFindings) {
    const entry = element('div', '', 'item review-item')
    entry.append(row(finding.name, 'Needs advisor review'), element('p', finding.note))
    record.append(entry)
  }
  if (state.invoice.length) {
    const invoice = $('invoice')
    invoice.className = 'invoice'
    invoice.append(element('strong', state.phase === 'done' ? 'Final invoice' : 'Draft invoice'),
      ...state.invoice.map(line => row(line.name, money(line.price) + (line.flagged ? ' · Check approval' : ''), line.flagged)),
      row('Invoice total', money(state.invoice.reduce((sum, line) => sum + line.price, 0))))
  }

  if (session) return
  if (mechanic && ['booked', 'inspection'].includes(state.phase)) {
    addButton('Note findings', async () => {
      if (!state.voiceAvailable) throw Error('Live recording needs the Gemini API key. You can type the findings instead.')
      armRingtone()
      if (state.phase === 'booked') await action('check_in')
      advisorActivityMode = 'expanded'
      await openVoice('mechanic')
      $('advisor-activity-title').focus()
    }, { target: 'inspection-toolbar', icon: 'mic' })
    addButton('Type findings', async () => {
      if (state.phase === 'booked') await action('check_in')
      findingDraft ??= { part: '', note: '' }
    }, { target: 'inspection-toolbar', secondary: true, icon: 'edit' })
    if (state.phase === 'inspection' && !findingDraft && Object.values(state.items).some(item => item.decision === 'pending')) {
      addButton(`Call ${state.customer} for approval`, () => {
        armRingtone()
        return action('finish_inspection')
      }, { target: 'inspection-toolbar', secondary: true })
    }
    if (findingDraft) renderFindingFields()
    if (typedFindings.length) renderFindingReview(typedFindings)
    if (typedFindings.length || checkedFinding) {
      addButton(`Confirm & call ${state.customer}`, async () => {
        armRingtone()
        const findings = [...typedFindings, ...(currentCheckedFinding() ? [checkedFinding] : [])]
        if (!checkedFinding && (findingDraft?.part.trim() || findingDraft?.note.trim())) {
          throw Error('Check the current finding before confirming.')
        }
        await action('confirm_findings', { findings: findings.map(({ item, note }) => ({ item, note })) })
        resetFindingDraft()
        typedFindings = []
      }, { target: 'inspection-actions' })
    }
  }
  if (mechanic && state.phase === 'work') addButton('Confirm completed work', () => action('complete'))
}

function renderFindingReview(findings, target = $('inspection-actions')) {
  const list = element('ul', '', 'finding-review')
  for (const finding of findings) {
    const entry = element('li', '')
    entry.append(element('strong', finding.label), element('p', finding.note), element('p', finding.result))
    list.append(entry)
  }
  target.append(list)
}

function resetFindingDraft() {
  findingDraft = null
  checkedFinding = null
}

function currentCheckedFinding() {
  if (!checkedFinding) return null
  if (findingDraft.part.trim() !== checkedFinding.name || findingDraft.note.trim() !== checkedFinding.note) {
    throw Error('The finding changed. Check stock and price again before confirming.')
  }
  return checkedFinding
}

function prepareFinding(name, note) {
  const match = Object.entries(state.catalogue).find(([id, part]) =>
    [id, part.name.toLowerCase()].includes(name.toLowerCase()))
  const item = match?.[0] ?? (name.toLowerCase() === 'ac' ? 'ac' : name)
  const result = match ? `${match[1].stock} in stock · ${money(match[1].price)}`
    : item === 'ac' ? 'Linked to the customer’s original concern' : 'Needs advisor review · no catalogue match'
  return { item, label: match?.[1].name ?? name, name, note, result }
}

function renderFindingFields() {
  const fields = element('div', '', 'finding-fields')
  const part = document.createElement('input')
  const note = document.createElement('textarea')
  part.maxLength = 80
  note.maxLength = 220
  part.value = findingDraft.part
  note.value = findingDraft.note
  part.addEventListener('input', () => { findingDraft.part = part.value })
  note.addEventListener('input', () => { findingDraft.note = note.value })
  const partLabel = element('label', 'Part or system')
  const noteLabel = element('label', 'Finding')
  partLabel.append(part)
  noteLabel.append(note)
  fields.append(partLabel, noteLabel)
  if (checkedFinding) fields.append(element('p', checkedFinding.result))
  $('inspection-actions').append(fields)
  addButton('Check stock and price', () => {
    const name = findingDraft.part.trim()
    const note = findingDraft.note.trim()
    if (!name || !note) throw Error('Enter a part and a finding first.')
    checkedFinding = prepareFinding(name, note)
    chatEntry('GIVA · Stock check', `${checkedFinding.label} · ${checkedFinding.result}`, 'action')
  }, { target: 'inspection-actions', secondary: true })
  if (checkedFinding) addButton('Add another finding', () => {
    typedFindings.push(currentCheckedFinding())
    findingDraft = { part: '', note: '' }
    checkedFinding = null
  }, { target: 'inspection-actions', secondary: true })
}

function renderPhone() {
  const canCall = !state.wrongNumber && session?.role !== 'mechanic' && ['booking', 'approval'].includes(state.phase)
  const ended = canCall && state.callEnded
  const incoming = canCall && !ended
  const connected = Boolean(session?.role === 'customer')
  const ringing = incoming && !connected
  const waiting = state.phase === 'waiting'
  $('drawer').classList.toggle('ringing', ringing)
  $('drawer').classList.toggle('connected', connected)
  $('drawer').classList.toggle('idle', !incoming && !connected && !waiting && !ended)
  $('lock-screen').hidden = incoming || connected || waiting || ended
  $('phone-title').textContent = ringing || connected || waiting || ended ? `${state.customer}’s phone` : 'Customer phone'
  $('call-title').textContent = ringing || connected || waiting || ended ? 'Focus Service Centre' : `${state.customer}’s phone`
  const kind = session?.kind ?? state.retryPhase ?? state.phase
  $('call-sub').textContent = kind === 'booking' ? 'GIVA · Service reminder'
    : incoming || waiting || connected || ended ? 'GIVA · Repair approval' : 'Waiting for a call'
  if (session?.role === 'mechanic') $('mechanic-voice').append($('voice'))
  else $('customer-voice').append($('voice'))
  $('hangup').textContent = session?.role === 'mechanic' ? 'Finish & save findings' : 'End call'
  $('voice').hidden = !session
  $('call-actions').replaceChildren()
  if (ringing) {
    addButton('Pick up', () => pickup(), { target: 'call-actions', dial: 'pickup' })
    addButton('Decline', () => action('miss_call'), { target: 'call-actions', dial: 'decline' })
  } else if (ended && !connected) {
    addButton('Call again', () => { armRingtone(); return action('reopen_call') }, { target: 'call-actions', secondary: true })
  }
  $('latency').textContent = responseMs === null ? '' : `Latest voice response · ${responseMs.toLocaleString('en-IN')} ms`
  updatePhoneClock()
  syncRingtone(ringing)
}

function renderCallActivity() {
  const decisions = Object.entries(state.items)
    .filter(([, item]) => item.decision !== 'pending')
    .map(([id, item]) => `${state.catalogue[id].name} ${item.decision}`)
  const outcome = $('call-outcome')
  const heading = 'Repair decisions saved'
  const summary = decisions.length ? `${decisions.join(' · ')}. ${money(state.estimate.total)} · Pickup ${state.estimate.pickup}` : ''
  const tracked = state.events.includes(repairStartEvent)
  outcome.hidden = !summary || tracked
  if (tracked && state.phase === 'work' && summary && session?.role !== 'customer'
    && !Array.from($(activityLog).querySelectorAll('.repair-card')).some(entry => entry.dataset.jobId === state.id)) {
    appendJobCardEntry(activityLog, true)
  }
  if (!tracked && summary && outcome.textContent !== heading + summary) {
    outcome.replaceChildren(element('strong', heading), element('p', summary))
  }

}

function pickup() {
  if (session) return
  if (!state.voiceAvailable) throw Error('Connect a Gemini API key to answer calls by voice.')
  connectedAt = Date.now()
  return openVoice('customer')
}

function updatePhoneClock() {
  if (!state) return
  const clock = $('device-clock')
  const time = deviceTime.format(Date.now())
  if (clock.textContent !== time) clock.textContent = time
  if ($('lock-time').textContent !== time) {
    $('lock-time').textContent = time
    $('lock-date').textContent = deviceDate.format(Date.now())
  }
  const status = $('call-status')
  const connected = session?.role === 'customer'
  let text
  if (connected) {
    const seconds = Math.max(0, Math.floor((Date.now() - connectedAt) / 1000))
    text = session.ready
      ? `Connected · ${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
      : session.connected ? session.opening ? 'Connected · Welcome' : 'Connected · Opening microphone' : 'Connecting voice…'
  } else if (state.phase === 'waiting') {
    const seconds = Math.max(0, Math.ceil((state.retryAt - Date.now()) / 1000))
    text = `Retry in ${seconds}s`
    if (seconds === 0 && !busy && Date.now() > retryAfterError) {
      retryAfterError = Date.now() + 2000
      void run(() => action('retry'))
    }
  } else {
    text = !state.wrongNumber && session?.role !== 'mechanic' && ['booking', 'approval'].includes(state.phase)
      ? state.callEnded ? 'Call ended' : 'Incoming call' : 'Standby'
  }
  if (status.textContent !== text) status.textContent = text
}

function armRingtone() {
  try {
    ringtone ??= new AudioContext()
    void ringtone.resume().then(() => syncRingtone($('drawer').classList.contains('ringing'))).catch(() => {})
  } catch { /* The visual call state stays available. */ }
}

function ring() {
  if (!ringtone || ringtone.state !== 'running') return
  ringTones = []
  for (const [index, frequency] of [587.33, 739.99, 880, 739.99, 880].entries()) {
    const tone = ringtone.createOscillator()
    const overtone = ringtone.createOscillator()
    const volume = ringtone.createGain()
    const warmth = ringtone.createGain()
    const start = ringtone.currentTime + index * .18 + (index > 2 ? .18 : 0)
    tone.frequency.value = frequency
    overtone.frequency.value = frequency * 2
    warmth.gain.value = .16
    overtone.connect(warmth).connect(volume)
    volume.gain.setValueAtTime(.001, start)
    volume.gain.exponentialRampToValueAtTime(.105, start + .025)
    volume.gain.exponentialRampToValueAtTime(.001, start + .34)
    tone.connect(volume).connect(ringtone.destination)
    tone.start(start)
    overtone.start(start)
    tone.stop(start + .35)
    overtone.stop(start + .35)
    ringTones.push(tone, overtone)
  }
}

function syncRingtone(ringing) {
  if (!ringing || ringtoneMuted) {
    clearInterval(ringInterval)
    ringInterval = null
    for (const tone of ringTones) tone.stop()
    ringTones = []
  } else if (ringtone?.state === 'running' && ringInterval === null) {
    ring()
    ringInterval = setInterval(ring, 4000)
  }
}

function switchProfile(next) {
  $('job-dialog').close()
  if (next === 'mechanic') $('advisor-conversations').close()
  if (next === 'advisor') advisorHome = true
  if (session?.role === 'mechanic') endVoice()
  profile = next
  selectedJob = null
  showVehicleQueue = false
  staffChatStarted[next] = false
  render()
}
function toBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let str = ''
  for (const byte of bytes) str += String.fromCharCode(byte)
  return btoa(str)
}

function stopPlayback(current) {
  for (const source of current.sources) source.stop()
  current.sources.clear()
  current.nextAudio = 0
  updateVoiceIndicator(current)
}

function play(current, data, mimeType) {
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0))
  const rate = Number(/rate=(\d+)/.exec(mimeType)?.[1] ?? 24000)
  const samples = new Int16Array(bytes.buffer)
  const buffer = current.context.createBuffer(1, samples.length, rate)
  const pcm = buffer.getChannelData(0)
  samples.forEach((sample, index) => { pcm[index] = sample / 32768 })
  queuePlayback(current, buffer)
}

function queuePlayback(current, buffer, onEnded) {
  const source = current.context.createBufferSource()
  source.buffer = buffer
  source.connect(current.voiceGain)
  current.sources.add(source)
  source.onended = () => {
    current.sources.delete(source)
    current.listenAfter = performance.now() + 250
    onEnded?.()
    if (current === session) updateVoiceIndicator(current)
  }
  const now = current.context.currentTime
  const start = current.nextAudio > now + 0.006 ? current.nextAudio : now + 0.14
  source.start(start)
  if (current.lastReplySpeechAt !== undefined) {
    responseMs = Math.round(performance.now() + (start - now) * 1000 - current.lastReplySpeechAt)
    current.lastReplySpeechAt = undefined
    $('latency').textContent = `Latest voice response · ${responseMs.toLocaleString('en-IN')} ms`
  }
  current.nextAudio = start + buffer.duration
  updateVoiceIndicator(current)
}

function updateVoiceIndicator(current) {
  const badge = $('mode')
  const live = Boolean(current)
  const status = !live ? ''
    : current.opening ? 'GIVA speaking'
      : !current.ready ? 'Connecting voice'
      : current.recording ? (current.role === 'mechanic' ? 'Listening to mechanic' : `Listening to ${current.customer}`)
        : current.sources.size || current.modelSpeaking ? 'GIVA speaking'
          : current.awaitingReply ? 'GIVA preparing a reply'
            : current.role === 'customer' ? `Listening for ${current.customer}` : 'Listening for mechanic'
  badge.classList.toggle('live-caption-status', live)
  badge.hidden = !live
  badge.title = live ? 'Gemini Live audio and captions' : ''
  if (badge.textContent !== status) badge.textContent = status
  const motion = $('activity-voice-motion')
  motion.hidden = !live
  if (live) {
    let voiceState = 'waiting'
    if (current.opening || current.sources.size || current.modelSpeaking) voiceState = 'speaking'
    else if (current.recording) voiceState = 'listening'
    else if (current.awaitingReply) voiceState = 'checking'
    if (motion.dataset.state !== voiceState) motion.dataset.state = voiceState
  }
  if (state) renderAdvisorActivity()
}

function showLiveCaptions(current, content) {
  const target = activityLog
  const partial = content.interimInputTranscription?.text
  const final = content.inputTranscription?.text
  if (partial || final) {
    if (!current.inputLine) {
      const speaker = current.role === 'customer' ? current.speaker ?? 'Caller' : 'Mechanic'
      const body = chatEntry(speaker, '', 'person', target)
      current.finalCaption = document.createTextNode('')
      current.interimCaption = element('span', '', 'caption-interim')
      body.append(current.finalCaption, current.interimCaption)
      current.inputLine = body
    }
    if (partial) current.interimCaption.textContent = partial
    if (final) {
      current.finalCaption.appendData(final)
      current.interimCaption.textContent = ''
    }
  }
  const reply = content.outputTranscription?.text
  if (reply) {
    current.agentLine ??= chatEntry('GIVA', '', 'agent', target)
    current.agentLine.append(document.createTextNode(reply))
  }
  if (content.generationComplete || content.interrupted || content.turnComplete) current.agentLine = null
  if (!(partial || final || reply)) return
  $(target).scrollTop = $(target).scrollHeight
}

function endVoice() {
  const current = session
  if (!current) return
  session = null
  current.controller.abort()
  if (current.voiceId) {
    void request('/voice-events', { voiceId: current.voiceId, stop: true }, { keepalive: true }).catch(() => {})
  }
  current.media?.getTracks().forEach(track => track.stop())
  current.context.close().catch(() => {})
  render()
}

async function openVoice(role) {
  const current = {
    role,
    customer: state.customer,
    kind: state.phase,
    controller: new AbortController(), context: new AudioContext(),
    sources: new Set(), nextAudio: 0, send: Promise.resolve(), chunks: [], ready: false,
  }
  session = current
  $('notice').textContent = 'Connecting to Gemini Live…'
  render()
  try { await current.context.resume() } catch (error) { endVoice(); throw error }
  const voiceGain = current.context.createGain()
  const compressor = current.context.createDynamicsCompressor()
  voiceGain.gain.value = 1.8
  compressor.threshold.value = -9
  compressor.ratio.value = 4
  compressor.attack.value = 0.003
  compressor.release.value = 0.13
  voiceGain.connect(compressor).connect(current.context.destination)
  current.voiceGain = voiceGain
  current.workletReady = current.context.audioWorklet.addModule('/mic.js').then(() => true, () => false)
  void readVoice(current, role)
}

async function readVoice(current, role) {
  try {
    const options = { signal: current.controller.signal }
    const response = await request('/voice', { role }, options)
    const reader = await voiceReader(response, current, options)
    let pending = ''
    while (session === current) {
      const { value, done } = await reader.read()
      if (done) break
      pending += value
      let boundary
      while (session === current && (boundary = pending.indexOf('\n\n')) >= 0) {
        const message = JSON.parse(pending.slice(6, boundary))
        pending = pending.slice(boundary + 2)
        if (message.error) throw Error(message.error)
        if (message.recovering) $('notice').textContent = 'GIVA is retrying its reply…'
        if (message.calendarLine) await playRecordedLine(current, message.calendarLine)
        if (message.ready) {
          current.opening = Boolean(message.opening)
          if (current.role === 'customer') {
            current.connected = true
            advisorActivityMode = 'expanded'
            chatEntry('Call', `${current.customer} picked up.`, 'action', activityLog)
            updatePhoneClock()
            updateVoiceIndicator(current)
            $('advisor-activity-title').focus()
          }
          if (message.opening) {
            $('notice').textContent = ''
            await playRecordedLine(current, message.opening, { waitForPlayback: true })
            current.opening = false
            // Microphone capture starts after the welcome has fully played.
            current.listenAfter = 0
          }
          if (session !== current) return
          updateVoiceIndicator(current)
          $('notice').textContent = 'Opening the microphone…'
          if (!await prepareMicrophone(current)) return
          if (role === 'mechanic') await playMechanicCue(current)
          if (session !== current) return
          current.ready = true
          updateVoiceIndicator(current)
          updatePhoneClock()
          $('notice').textContent = role === 'mechanic'
            ? 'Speak after the beep. Pause to let GIVA check your findings.'
            : ''
        }
        if (message.speaker && !current.speaker) {
          current.speaker = message.speaker
          const entry = current.inputLine?.closest('.chat-entry')
          if (entry) {
            entry.querySelector('.caption-bubble > strong').textContent = current.speaker
            entry.querySelector('.caption-avatar').textContent = current.speaker[0]
          }
        }
        if (message.jobState) {
          state = message.jobState
          render()
        } else if (message.changed) {
          await refresh().catch(error => {
            if (!message.complete) throw error
          })
          if (session !== current) return
        }
        if (message.mechanicComplete) {
          endVoice()
          $('notice').textContent = ''
          return
        }
        if (message.findings) {
          const review = chatEntry('Findings ready for review', '', 'action job-activity', activityLog)
          review.hidden = true
          renderFindingReview(message.findings, review.parentElement)
          $(activityLog).scrollTop = $(activityLog).scrollHeight
        }
        const readback = message.mechanicReadback ?? message.repairReadback
        if (readback) {
          current.modelSpeaking = true
          if (message.repairReadback) stopPlayback(current)
          for (const line of readback) {
            await playRecordedLine(current, line, { waitForPlayback: true })
          }
          if (session !== current) return
          current.modelSpeaking = false
          current.awaitingReply = false
          updateVoiceIndicator(current)
        }
        if (message.complete) {
          await closeAfterFarewell(current, message.complete.line)
          return
        }
        if (message.content && !current.closing) {
          const content = message.content
          if (content.interrupted) {
            current.modelSpeaking = false
            stopPlayback(current)
          }
          showLiveCaptions(current, content)
          for (const part of content.modelTurn?.parts ?? []) {
            if (part.inlineData?.data && part.inlineData.mimeType?.startsWith('audio/') && !current.recording) {
              current.modelSpeaking = true
              $('notice').textContent = ''
              play(current, part.inlineData.data, part.inlineData.mimeType)
            }
          }
          if (content.waitingForInput || content.turnComplete || content.generationComplete) {
            current.modelSpeaking = Boolean(message.confirmationLine || message.concernLine)
            current.awaitingReply = false
            updateVoiceIndicator(current)
          }
          if (message.confirmationLine || message.concernLine) {
            for (const line of [message.confirmationLine, message.concernLine]) if (line) await playRecordedLine(current, line)
            current.modelSpeaking = false
          }
          if (content.turnComplete) {
            if (session === current) updateVoiceIndicator(current)
          }
        }
      }
    }
    if (session === current && !current.closing) throw Error('Voice session ended. Pick up again to reconnect.')
  } catch (error) {
    if (session !== current || current.closing) return
    endVoice()
    $('notice').textContent = error.message
  }
}

async function voiceReader(response, current, options) {
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    return response.body.pipeThrough(new TextDecoderStream()).getReader()
  }
  const { voiceId } = await response.json()
  current.voiceId = voiceId
  let done = false
  return {
    async read() {
      if (done) return { done: true }
      const response = await request('/voice-events', { voiceId }, options)
      const batch = await response.json()
      done = batch.done
      return { value: batch.events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), done: false }
    },
  }
}

async function closeAfterFarewell(current, line) {
  if (session !== current || current.closing) return
  current.closing = true
  current.media?.getTracks().forEach(track => track.stop())
  stopPlayback(current)
  $('notice').textContent = ''
  let timer
  try {
    if (line) await Promise.race([
      playRecordedLine(current, line, { waitForPlayback: true }),
      new Promise(resolve => { timer = setTimeout(resolve, 12000) }),
    ])
  } catch {
    if (session === current) $('notice').textContent = 'The call ended, but the farewell audio could not play.'
  } finally {
    clearTimeout(timer)
    if (session === current) endVoice()
  }
}

async function playRecordedLine(current, line, { waitForPlayback = false } = {}) {
  try {
    const signal = current.controller.signal
    let bytes
    if (line.audio) bytes = Uint8Array.from(atob(line.audio), character => character.charCodeAt(0)).buffer
    else {
      const response = await fetch(line.path, { signal })
      if (!response.ok) throw Error('Recorded audio unavailable')
      bytes = await response.arrayBuffer()
    }
    const buffer = await current.context.decodeAudioData(bytes)
    if (session !== current) return
    chatEntry('GIVA', line.text, 'agent', activityLog)
    if (!waitForPlayback) {
      queuePlayback(current, buffer)
      return
    }
    await new Promise(resolve => {
      const finished = () => {
        signal.removeEventListener('abort', finished)
        resolve()
      }
      signal.addEventListener('abort', finished, { once: true })
      queuePlayback(current, buffer, finished)
    })
  } catch {
    if (session !== current) return
    if (waitForPlayback) throw Error('The recorded call audio could not play.')
    $('notice').textContent = 'The recorded call audio was unavailable.'
  }
}

function playMechanicCue(current) {
  const cue = current.context.createOscillator()
  const gain = current.context.createGain()
  const now = current.context.currentTime
  cue.frequency.value = 730
  gain.gain.setValueAtTime(.08, now)
  gain.gain.exponentialRampToValueAtTime(.001, now + .14)
  cue.connect(gain).connect(current.context.destination)
  return new Promise(resolve => {
    cue.onended = resolve
    cue.start()
    cue.stop(now + .14)
  })
}

function sendAudio(current, { start = false, end = false } = {}) {
  const chunks = current.chunks.splice(0)
  current.send = current.send.then(() => request('/audio', { chunks, start, end, voiceId: current.voiceId }, { signal: current.controller.signal }))
    .catch(error => {
      if (session !== current) return
      endVoice()
      $('notice').textContent = error.message
    })
  return current.send
}

async function prepareMicrophone(current) {
  let media
  let permissionTimer
  const retry = current.role === 'mechanic' ? 'select Note findings again' : 'pick up again'
  if (!navigator.mediaDevices?.getUserMedia) throw Error('Microphone access is unavailable in this browser. Open GIVA in Chrome and try again.')
  const microphone = navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  })
  try {
    media = await Promise.race([microphone, new Promise((_, reject) => {
      permissionTimer = setTimeout(() => reject(Error('Microphone access timed out.')), 12000)
    })])
  } catch (error) {
    void microphone.then(stream => stream.getTracks().forEach(track => track.stop()), () => {})
    if (error.name === 'NotFoundError' || error.name === 'NotReadableError') {
      throw Error(`Chrome could not open the microphone. Check the input device and ${retry}.`)
    }
    throw Error(`Allow microphone access in Chrome, then ${retry}.`)
  } finally {
    clearTimeout(permissionTimer)
  }
  if (session !== current) {
    media.getTracks().forEach(track => track.stop())
    return false
  }
  current.media = media
  if (!await current.workletReady) throw Error(`Chrome could not start voice capture. Please ${retry}.`)
  if (session !== current) return false
  for (const track of media.getAudioTracks()) track.addEventListener('ended', () => {
    if (session !== current || current.closing) return
    endVoice()
    $('notice').textContent = `The microphone disconnected. Check the input device and ${retry}.`
  }, { once: true })
  current.worklet = new AudioWorkletNode(current.context, 'microphone')
  current.source = current.context.createMediaStreamSource(media)
  current.preRoll = []
  current.worklet.port.onmessage = ({ data }) => detectSpeech(current, data)
  current.source.connect(current.worklet).connect(current.context.destination)
  return true
}

function startSpeech(current) {
  current.recording = true
  current.inputLine = null
  current.lastReplySpeechAt = undefined
  current.lastVoicedAt = performance.now()
  updateVoiceIndicator(current)
}

function finishSpeech(current) {
  current.recording = false
  current.awaitingReply = true
  current.lastReplySpeechAt = current.lastVoicedAt
  updateVoiceIndicator(current)
  return sendAudio(current, { end: true })
}

function detectSpeech(current, buffer) {
  if (session !== current || !current.ready || current.closing) return
  if (!current.recording &&
      (current.modelSpeaking || current.sources.size || current.awaitingReply || performance.now() < (current.listenAfter ?? 0))) return
  // The microphone worklet emits 100 ms of signed PCM per message.
  const samples = new Int16Array(buffer)
  const meanSquare = samples.reduce((power, sample) => power + (sample / 32768) ** 2, 0) / samples.length
  const voiced = meanSquare >= (current.role === 'customer' ? 0.0075 : 0.010) ** 2
  if (!current.recording) {
    current.preRoll.push(buffer)
    if (current.preRoll.length > 4) current.preRoll.shift()
    current.voicedFrames = voiced ? (current.voicedFrames ?? 0) + 1 : 0
    if (current.voicedFrames < 2 && meanSquare < 0.020 ** 2) return
    startSpeech(current)
    current.silentFrames = 0
    current.chunks.push(...current.preRoll.splice(0).map(toBase64))
    void sendAudio(current, { start: true })
    return
  }
  current.chunks.push(toBase64(buffer))
  if (voiced) current.lastVoicedAt = performance.now()
  current.silentFrames = voiced ? 0 : current.silentFrames + 1
  if (current.silentFrames >= (current.role === 'customer' ? 8 : 10)) {
    current.voicedFrames = 0
    void finishSpeech(current)
  } else if (current.chunks.length >= 2) void sendAudio(current)
}

$('hangup').addEventListener('click', () => {
  const current = session
  if (current?.role === 'mechanic') {
    if (current.closing || busy) return
    if (current.recording || current.awaitingReply) {
      $('notice').textContent = 'Wait for GIVA to capture the current finding, then save and end the session.'
      return
    }
    armRingtone()
    void run(async () => {
      current.closing = true
      try {
        const result = await action('end_mechanic_voice')
        if (session !== current) return
        if (result?.saved) {
          render()
          current.closing = false
          await closeAfterFarewell(current, result.line)
        } else {
          endVoice()
          $('notice').textContent = 'No new findings were captured. Record or type the findings to continue.'
        }
      } finally {
        current.closing = false
      }
    })
    return
  }
  if (current?.role !== 'customer' || current.closing) {
    endVoice()
    $('notice').textContent = ''
    return
  }
  current.closing = true
  state.callEnded = true
  current.media?.getTracks().forEach(track => track.stop())
  stopPlayback(current)
  void action('end_call')
    .catch(error => { if (session === current) $('notice').textContent = error.message })
    .finally(() => { if (session === current) endVoice() })
})
$('ringtone-mute').addEventListener('click', event => {
  ringtoneMuted = !ringtoneMuted
  event.currentTarget.setAttribute('aria-pressed', String(ringtoneMuted))
  event.currentTarget.title = ringtoneMuted ? 'Unmute ringtone' : 'Mute ringtone'
  if (!ringtoneMuted) armRingtone()
  syncRingtone($('drawer').classList.contains('ringing'))
})
for (const shortcut of $('home-shortcuts').querySelectorAll('[data-shortcut]')) {
  shortcut.addEventListener('click', () => { if (state) void run(() => handleStaffMessage(shortcut.dataset.shortcut)) })
}
$('run-check').addEventListener('click', () => {
  if (state) void run(startAdvisorServiceCheck)
})
$('advisor-home').addEventListener('click', () => {
  if (!state) return
  if (profile === 'mechanic') {
    showVehicleQueue = false
    selectedJob = null
    staffChatStarted.mechanic = false
    render()
    return
  }
  advisorHome = true
  staffChatStarted.advisor = false
  render()
})
$('mechanic-latest').addEventListener('click', () => {
  if (!state || busy) return
  const latest = latestAssignedJob()
  if (latest) void run(() => openAssignedJob(latest.id))
})
$('mechanic-assigned').addEventListener('click', () => { if (state && !busy) openVehicleQueue() })
$('mechanic-approvals').addEventListener('click', () => { if (state && !busy) openVehicleQueue(true) })
$('advisor-conversation-open').addEventListener('click', () => {
  advisorHome = false
  staffChatStarted.advisor = true
  render()
})
$('advisor-activity-close').addEventListener('click', () => {
  advisorActivityMode = 'closed'
  renderAdvisorActivity()
  $('advisor-activity-open').focus()
})
$('advisor-activity-open').addEventListener('click', () => {
  advisorActivityMode = 'expanded'
  renderAdvisorActivity()
  $(activityLog).scrollTop = $(activityLog).scrollHeight
  $($('advisor-activity-toggle').hidden ? 'advisor-activity-title' : 'advisor-activity-toggle').focus()
})
$('advisor-activity-toggle').addEventListener('click', () => {
  advisorActivityMode = advisorActivityMode === 'expanded' ? 'minimized' : 'expanded'
  renderAdvisorActivity()
  $(activityLog).scrollTop = $(activityLog).scrollHeight
})
$('advisor-activity').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('advisor-activity-toggle').hidden) $('advisor-activity-toggle').click()
})
$('advisor-conversations').addEventListener('keydown', event => {
  if (event.key === 'Escape') $('advisor-conversations').close()
})
new MutationObserver(syncAdvisorBooking).observe($(activityLog), { childList: true, subtree: true, characterData: true })
$('staff-chat').addEventListener('submit', event => {
  event.preventDefault()
  const input = $('staff-message')
  const message = input.value.trim()
  if (!state || busy || !message) return
  input.value = ''
  void run(() => handleStaffMessage(message))
})
$('advisor-view').addEventListener('click', () => { if (state && !busy) switchProfile('advisor') })
$('mechanic-view').addEventListener('click', () => { if (state && !busy) switchProfile('mechanic') })
$('back-vehicles').addEventListener('click', () => { if (state && !busy) openVehicleQueue() })
$('reset').addEventListener('click', () => {
  if (!state) return
  void run(async () => {
    endVoice()
    await action('reset')
    showVehicleQueue = false
    staffChatStarted.advisor = false
    staffChatStarted.mechanic = false
    responseMs = null
    profile = 'advisor'
    advisorHome = false
    advisorActivityMode = 'closed'
    activityEventsRendered.clear()
    $(activityLog).replaceChildren()
    bookingDialogue = []
    $('advisor-conversations').close()
    selectedJob = null
    findingDraft = null
    checkedFinding = null
    typedFindings = []
    renderedEvents = 0
    pendingJobCard = null
    pendingRepairCall = null
    $('transcript').replaceChildren()
  })
})
const motionMark = $('giva-motion-mark')
for (const placement of document.querySelectorAll('[data-giva-motion]')) {
  placement.append(motionMark.content.cloneNode(true))
}
setInterval(updatePhoneClock, 250)
refresh().catch(error => { $('notice').textContent = error.message })
