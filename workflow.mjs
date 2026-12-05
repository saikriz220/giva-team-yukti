export const catalogue = {
  wiper: { name: 'Wiper blade', stock: 4, price: 900, minutes: 30 },
  brakes: { name: 'Brake pads', stock: 2, price: 4500, minutes: 45 },
  headlight: { name: 'Headlight bulb', stock: 3, price: 650, minutes: 20 },
}
const slots = ['Friday 9:00 AM', 'Friday 2:00 PM', 'Saturday 9:00 AM', 'Saturday 11:00 AM']
const spokenSlotDays = { Friday: /\bfriday\b|വെള്ളി|शुक्रवार|வெள்ளி/gi, Saturday: /\bsaturday\b|ശനി|शनिवार|சனி/gi }
const spokenSlotHours = {
  2: /(?:\b(?:2(?::00)?|two)\s*(?:p\.?m\.?|o.clock)\b|\b2(?::00)?(?=\s*(?:മണി|बजे|மணி))|രണ്ട[ു്]\s*മണി|दो\s*बजे|இரண்டு\s*மணி)/gi,
  9: /(?:\b(?:9(?::00)?|nine)(?=\s*(?:മണി|बजे|மணி))|\b(?:9(?::00)?|nine)\s*(?:a\.?m\.?|o.clock)\b|ഒ(?:ൻ|ന്)പത്|ഒമ്പത്|ഒമ്പതു|नौ\s*बजे|ஒன்பது\s*மணி)/gi,
  11: /(?:\b(?:11(?::00)?|eleven)(?=\s*(?:മണി|बजे|மணி))|\b(?:11(?::00)?|eleven)\s*(?:a\.?m\.?|o.clock)\b|പതിനൊന്ന്|പതിനൊന്നു|ग्यारह\s*बजे|பதினொன்று\s*மணி)/gi,
}

const languageNames = {
  en: /\benglish\b|ഇംഗ്ലീഷ്|अंग्रे[ज़ज]ी|इंग्लिश|ஆங்கில/i,
  hi: /\bhindi\b|ഹിന്ദി|हि[ंन्]दी|ஹிந்தி|இந்தி/i,
  ta: /\btamil\b|തമിഴ്|तमिल|தமிழ்|தமிழில/i,
  ml: /\bmalayalam\b|മലയാള|मलयालम|மலையாள/i,
}
const callScripts = {
  hi: /[\u0900-\u097f]/g,
  ta: /[\u0b80-\u0bff]/g,
  ml: /[\u0d00-\u0d7f]/g,
}
const latinLetters = /\p{Script=Latin}/gu

export function callLanguageFromSpeech(transcript) {
  const reply = transcript.trim()
  if (/\b(?:speak|continue|switch|talk|respond|prefer|please)\b|സംസാരിക്ക|പറയാ|बात|बोल|பேச|சொல்ல/i.test(reply)) {
    const requested = Object.entries(languageNames).filter(([, name]) => name.test(reply))
    if (requested.length === 1) return requested[0][0]
  }
  const [language, letters] = Object.entries(callScripts).map(([code, script]) => [code, (reply.match(script) ?? []).length])
    .sort((a, b) => b[1] - a[1])[0]
  if (letters >= 7) return language
  if ((reply.match(/\b[a-z]+\b/gi) ?? []).length >= 4
    && (reply.match(/\b(?:i|am|was|not|able|hear|what|you|this|speaking|can|could|would|please|is|the|have|my|want|appointment|available|morning|afternoon)\b/gi) ?? []).length >= 2) return 'en'
  return null
}

export function usesAnotherCallLanguage(transcript, language) {
  const localized = callScripts[language] ? transcript.replace(callScripts[language], '') : transcript
  const unfamiliar = localized.replace(latinLetters, '').match(/\p{L}/gu)
  return (unfamiliar?.length ?? 0) >= 3
}

function lastSpokenMention(transcript, patterns) {
  return Object.entries(patterns).flatMap(([value, pattern]) =>
    [...transcript.matchAll(pattern)].map(match => ({ value, index: match.index })))
    .sort((a, b) => b.index - a.index)[0]?.value
}

export function mentionsDifferentSlot(proposedSlot, transcript) {
  const [day, time] = proposedSlot.split(' ')
  const hour = Number(time?.split(':')[0])
  const statedDay = lastSpokenMention(transcript, spokenSlotDays)
  const statedHour = lastSpokenMention(transcript, spokenSlotHours)
  return Boolean((statedDay && statedDay !== day) || (statedHour && Number(statedHour) !== hour))
}

export function mentionsSlotTime(slot, transcript) {
  const hour = Number(slot.split(' ')[1]?.split(':')[0])
  return Number(lastSpokenMention(transcript, spokenSlotHours)) === hour && !mentionsDifferentSlot(slot, transcript)
}

export function clearlyConfirmsBooking(transcript) {
  const reply = transcript.trim()
  if (/[?？]|\b(?:no|not|but|if|instead|maybe|wait)\b|അല്ല|വേണ്ട|പക്ഷേ|പറ്റില്ല|എങ്കിൽ|മാറ്റാ|ആണോ|ഉണ്ടോ|പറ്റുമോ|ചെയ്യാമോ|नहीं|लेकिन|अगर|बदल|வேண்டாம்|இல்லை|ஆனால்|மாற்ற|முடியுமா|இருக்கா/i.test(reply)) return false
  return /^(?:അതെ|അതേ|ശരി|ഓക്കേ|ഒക്കെ|ഓകെ|yes\b|okay\b|ok\b|sure\b|हाँ|हां|जी ह[ाँां]+|ठीक है|ஆமாம்|ஆம்|சரி)|(?:ബുക്ക്|കൺഫേം|കണ്‍ഫേം|ഉറപ്പിച്ച്)\s*(?:ചെയ്തോളൂ|ചെയ്തോ|ക്കോളൂ)|(?:बुक|पक्का)\s*कर\s*(?:दीजिए|दो|दें)|(?:பதிவு|புக்)\s*(?:செய்யுங்கள்|செய்ங்க|பண்ணுங்க)|\b(?:please book|go ahead|book it)\b/i.test(reply)
}

export function acceptsBookingAsOffered(transcript) {
  const reply = transcript.trim().replace(/[.!।]+$/u, '')
  return /^(?:(?:yes|yeah|yep|sure|okay|ok|sounds good|(?:that|it)(?:'s| is) fine|please go ahead|go ahead)(?:[,. ]+(?:please book it|book it|go ahead|do it|that works|nothing else|no other issues|thank you|(?:that|it)(?:'s| is) fine))*|(?:അതെ|അതേ|ശരി|ഓക്കെ|ഓക്കേ)(?:[,. ]+(?:വേറെ ഒന്നുമില്ല|ബുക്ക് ചെയ്തോളൂ|ചെയ്തോളൂ|ശരി|നന്ദി))*|(?:हाँ|हां|ठीक है)(?:[,.। ]+(?:बुक कर दीजिए|कर दीजिए|और कुछ नहीं|धन्यवाद))*|(?:ஆம்|ஆமாம்|சரி)(?:[,. ]+(?:பதிவு செய்யுங்கள்|செய்யுங்கள்|வேறு எதுவும் இல்லை|நன்றி))*)$/iu.test(reply)
}
const regularPickup = '4:00 PM'
const repairTiming = { additionalHours: '2–3 hours', pickup: '6:00–7:00 PM' }
const sampleServiceHistory = Array.from({ length: 24 }, (_, index) => ({
  customerId: index === 0 ? 'priya' : `sample-${index + 1}`,
  dueInDays: index < 20 ? index % 7 : 21 + index,
}))
const dueInNextWeek = sampleServiceHistory.filter(record => record.dueInDays < 7)
const dueVehicles = dueInNextWeek.map(({ customerId, dueInDays }, index) => ({
  id: customerId === 'priya' ? 'Priya' : `Vehicle ${index + 1}`,
  vehicle: index === 0 ? 'Hatchback · KL 12' : ['Hatchback', 'Sedan', 'Compact SUV'][index % 3],
  due: index === 0 ? 'Next Tuesday' : dueInDays === 0 ? 'Today' : `In ${dueInDays} day${dueInDays === 1 ? '' : 's'}`,
}))

export function newVisit() {
  return {
    id: 'GIVA-1042', customer: 'Priya', vehicle: 'Hatchback · KL 12', registration: 'KL 12 AB 1042', serviceDue: 'Next Tuesday',
    phase: 'due', slot: null, concern: null, ac: 'Awaiting inspection',
    advisor: null, technician: null, items: {}, reviewFindings: [],
    retryAt: null, retryPhase: null, bookingAttempts: 0, attempts: 0, draft: null, events: [],
    lastSlotCheck: null, wrongNumber: false, callEnded: false, callRetried: false,
  }
}

export function newVisits() {
  const priya = newVisit()
  return {
    [priya.id]: priya,
    'GIVA-1040': {
      ...newVisit(), id: 'GIVA-1040', customer: 'Rahul', vehicle: 'Compact SUV · KL 01', registration: 'KL 01 AB 1040', phase: 'booked',
      slot: 'Friday 2:00 PM', concern: 'Steering vibration at highway speed', advisor: 'Meera Nair', technician: 'Arun Kumar',
      events: ['Scheduled inspection · assigned to Arun Kumar'],
    },
    'GIVA-1041': {
      ...newVisit(), id: 'GIVA-1041', customer: 'Anjali', vehicle: 'Sedan · KL 11', registration: 'KL 11 AB 1041', phase: 'booked',
      slot: 'Saturday 9:00 AM', concern: 'Scheduled oil and filter service', advisor: 'Meera Nair', technician: 'Arun Kumar',
      events: ['Scheduled inspection · assigned to Arun Kumar'],
    },
  }
}

export function estimate(visit) {
  const approved = Object.entries(visit.items).filter(([, item]) => item.decision === 'approved')
  const total = approved.reduce((sum, [id]) => sum + catalogue[id].price, 3000)
  return { total, pickup: approved.length ? repairTiming.pickup : regularPickup }
}

const repairQuoteCopy = {
  ml: {
    parts: { wiper: 'വൈപ്പർ ബ്ലേഡ്', brakes: 'ബ്രേക്ക് പാഡുകൾ', headlight: 'ഹെഡ്‌ലൈറ്റ് ബൾബ്' },
    work: (names, count) => count === 1 ? names + ' മാത്രം മാറ്റാം.' : count ? names + ' മാറ്റാം.' : 'അധികമായി പണികളൊന്നും ചെയ്യേണ്ടതില്ല.',
    total: amount => 'സർവീസ് ഉൾപ്പെടെ മൊത്തം ' + (amount === '3,900' ? 'മൂവായിരത്തി തൊള്ളായിരം' : amount) + ' രൂപയാണ്.',
    pickup: time => time === regularPickup ? 'വൈകുന്നേരം നാലുമണിക്ക് വണ്ടി എടുക്കാം.' : 'വൈകുന്നേരം ആറിനും ഏഴിനും ഇടയിൽ വണ്ടി എടുക്കാം.',
    confirm: 'ഇത് ഉറപ്പിക്കാമോ?',
  },
  en: {
    parts: Object.fromEntries(Object.entries(catalogue).map(([id, part]) => [id, part.name.toLowerCase()])),
    work: (names, count) => count === 1 ? 'We’ll replace only the ' + names + '.' : count ? 'We’ll replace the ' + names + '.' : 'There’s no additional work selected.',
    total: amount => 'The updated total including regular service is ' + amount + ' rupees.',
    pickup: time => 'Estimated pickup is ' + time + '.',
    confirm: 'Shall I confirm that?',
  },
  hi: {
    parts: { wiper: 'वाइपर ब्लेड', brakes: 'ब्रेक पैड', headlight: 'हेडलाइट बल्ब' },
    work: (names, count) => count === 1 ? 'सिर्फ़ ' + names + ' बदलेंगे।' : count ? names + ' बदलेंगे।' : 'कोई अतिरिक्त काम नहीं करेंगे।',
    total: amount => 'सर्विस समेत नया कुल ' + amount + ' रुपये है।',
    pickup: time => time === regularPickup ? 'गाड़ी शाम चार बजे ले सकते हैं।' : 'गाड़ी शाम छह से सात बजे के बीच ले सकते हैं।',
    confirm: 'क्या मैं पुष्टि कर दूँ?',
  },
  ta: {
    parts: { wiper: 'வைப்பர் பிளேடு', brakes: 'பிரேக் பேடுகள்', headlight: 'ஹெட்லைட் பல்பு' },
    work: (names, count) => count === 1 ? names + ' மட்டும் மாற்றலாம்.' : count ? names + ' மாற்றலாம்.' : 'கூடுதல் வேலை எதுவும் இல்லை.',
    total: amount => 'சர்வீஸ் உட்பட புதிய மொத்தம் ' + amount + ' ரூபாய்.',
    pickup: time => time === regularPickup ? 'மாலை நான்கு மணிக்கு வண்டியை எடுத்துக்கொள்ளலாம்.' : 'மாலை ஆறு முதல் ஏழு மணிக்குள் வண்டியை எடுத்துக்கொள்ளலாம்.',
    confirm: 'இதை உறுதி செய்யட்டுமா?',
  },
}
const partList = Object.fromEntries(Object.keys(repairQuoteCopy).map(language => [language, new Intl.ListFormat(language, { type: 'conjunction' })]))

export const malayalamAcUpdates = {
  progress: 'എസിയുടെ പരിശോധന ഇപ്പോഴും നടന്നുകൊണ്ടിരിക്കുകയാണ്.',
  awaiting: 'എസിയുടെ പരിശോധനാ ഫലം ഇതുവരെ ജോബ് കാർഡിൽ ചേർത്തിട്ടില്ല.',
  restored: 'എസിയുടെ തണുപ്പ് ശരിയാക്കി പരിശോധിച്ചതായി ജോബ് കാർഡിൽ രേഖപ്പെടുത്തിയിട്ടുണ്ട്.',
}

export function malayalamAcStatus(note) {
  if (/^Cooling restored and checked$/i.test(note)) return 'restored'
  if (/\b(?:in progress|ongoing|underway|continues?|continuing|still being checked)\b|തുടരുകയാ|നടന്നുകൊണ്ടിരി/iu.test(note)) return 'progress'
  if (note === 'Awaiting inspection') return 'awaiting'
  return null
}

export function repairQuoteText(visit, language) {
  const copy = repairQuoteCopy[language]
  const selected = Object.entries(visit.items).filter(([, item]) => item.decision === 'approved').map(([id]) => id)
  const { total, pickup } = estimate(visit)
  const names = partList[language].format(selected.map(id => copy.parts[id]))
  return [copy.work(names, selected.length), copy.total(total.toLocaleString('en-IN')), copy.pickup(pickup), copy.confirm].join(' ')
}

export function mergeInspectionFindings(previous, changes) {
  if (!Array.isArray(changes) || !changes.length) throw Error('Provide at least one inspection finding.')
  const key = item => item.trim().replace(/\s+/g, ' ').toLowerCase()
  const findings = new Map(previous.map(finding => [key(finding.item), finding]))
  for (const finding of changes) {
    if (typeof finding?.item !== 'string' || !finding.item.trim()) throw Error('Give the finding a part name.')
    const part = key(finding.item)
    const item = part === 'ac' || Object.hasOwn(catalogue, part) ? part : finding.item.trim()
    findings.set(part, { item, note: finding.note })
  }
  return [...findings.values()]
}

export function act(visit, action, args = {}, now = Date.now()) {
  const require = (condition, message) => { if (!condition) throw Error(message) }
  const log = (message) => visit.events.push(message)
  switch (action) {
    case 'start_booking':
      require(visit.phase === 'due', 'The booking call has already started.')
      require(dueInNextWeek.some(record => record.customerId === 'priya'), 'Priya has no service reminder due.')
      visit.phase = 'booking'
      visit.bookingAttempts = 1
      log(`Checked ${sampleServiceHistory.length} service records · ${dueInNextWeek.length} cars due in the next 7 days`)
      log('Service reminders queued · calling Priya first')
      break
    case 'check_slot': {
      require(visit.phase === 'booking', 'Open the service booking call first.')
      const day = String(args.day ?? '').trim().slice(0, 30)
      require(day, 'Specify the requested day.')
      const time = String(args.time ?? '').trim().slice(0, 24)
      const requested = [day, time].filter(Boolean).join(' ')
      const sameDay = slots.filter(slot => slot.split(' ')[0].toLowerCase() === day.toLowerCase())
      const normalizedTime = time.toUpperCase().replace(/\s/g, '').replace(/^(\d{1,2})(AM|PM)$/, '$1:00$2')
      const availability = sameDay.filter(slot => {
        if (!normalizedTime) return true
        if (normalizedTime === 'MORNING') return slot.endsWith('AM')
        if (normalizedTime === 'AFTERNOON') return slot.endsWith('PM')
        return slot.slice(day.length + 1).replace(/\s/g, '') === normalizedTime
      })
      const result = { requested, available: availability, alternatives: availability.length ? [] : sameDay.length ? sameDay : slots }
      if (visit.lastSlotCheck?.requested.toLowerCase() !== requested.toLowerCase()) {
        log(`Checking service calendar · ${requested}`)
        log(availability.length ? `Available · ${availability.join(' · ')}`
          : `No match for ${requested} · Available alternatives: ${result.alternatives.join(' · ')}`)
      }
      visit.lastSlotCheck = result
      return result
    }
    case 'book':
      require(visit.phase === 'booking' && slots.includes(args.slot), 'Choose an available booking slot.')
      visit.slot = args.slot
      visit.bookedAt = now
      visit.concern = String(args.concern ?? '').trim().slice(0, 180) || null
      visit.advisor = 'Meera Nair'
      visit.technician = 'Arun Kumar'
      visit.phase = 'booked'
      log(`Booked ${visit.slot}${visit.concern ? ' · concern added to job card' : ''}`)
      log(`Created job card ${visit.id} · assigned advisor ${visit.advisor} and mechanic ${visit.technician}`)
      break
    case 'check_in':
      require(visit.phase === 'booked', 'Book the visit before check-in.')
      visit.phase = 'inspection'
      log('Vehicle checked in · inspection started')
      break
    case 'finding': {
      require(visit.phase === 'inspection', 'Check in the vehicle before adding findings.')
      const note = String(args.note ?? '').trim().slice(0, 220)
      require(note, 'A finding needs a note.')
      if (args.item === 'ac') {
        visit.ac = note
        log('AC technician updated the original concern')
        break
      }
      require(typeof args.item === 'string' && args.item.trim(), 'Give the finding a part name.')
      if (!Object.hasOwn(catalogue, args.item)) {
        const name = args.item.trim().slice(0, 80)
        visit.reviewFindings.push({ name, note })
        log(`${name} finding saved · needs advisor review`)
        break
      }
      visit.items[args.item] = { note, decision: 'pending', completed: false }
      log(`${catalogue[args.item].name} finding saved · ${catalogue[args.item].stock} in stock · ₹${catalogue[args.item].price.toLocaleString('en-IN')}`)
      break
    }
    case 'finish_inspection':
      require(visit.phase === 'inspection', 'The vehicle must be in inspection.')
      require(Object.keys(visit.items).length || visit.reviewFindings.length || visit.ac !== 'Awaiting inspection', 'Record an inspection finding first.')
      if (Object.keys(visit.items).length) {
        visit.phase = 'approval'
        visit.callEnded = false
        visit.callRetried = false
        visit.attempts = 1
        log('Inspection complete · approval call ringing')
      } else {
        visit.phase = 'work'
        log('Inspection complete · advisor to review findings outside the catalogue')
      }
      break
    case 'save_findings':
    case 'confirm_findings': {
      require(Array.isArray(args.findings) && args.findings.length > 0 && args.findings.length <= 12,
        'Provide between one and twelve findings.')
      const updated = structuredClone(visit)
      for (const finding of args.findings) act(updated, 'finding', finding, now)
      if (action === 'confirm_findings') {
        if (args.viaVoice) updated.events.push('Mechanic confirmed findings and authorised the call by voice')
        act(updated, 'finish_inspection', {}, now)
      } else {
        updated.events.push('Findings saved to job card · inspection remains open')
      }
      Object.assign(visit, updated)
      break
    }
    case 'miss_call':
      require(!visit.callEnded && !visit.wrongNumber && (visit.phase === 'booking' ||
        (visit.phase === 'approval' && Object.values(visit.items).some(item => item.decision === 'pending'))),
      'There is no call waiting to be answered.')
      if (visit.callRetried) {
        visit.callEnded = true
        log('Call declined · no further retry scheduled')
        break
      }
      visit.retryPhase = visit.phase
      visit.retryAt = now + 10_000
      visit.phase = 'waiting'
      log(`${visit.retryPhase === 'booking' ? 'Booking' : 'Approval'} call declined · retry in 10 seconds`)
      break
    case 'end_call':
      if (['booking', 'approval'].includes(visit.phase) && !visit.wrongNumber && !visit.callEnded) {
        visit.callEnded = true
        visit.retryAt = null
        visit.retryPhase = null
        log('Call ended · no automatic callback')
      }
      break
    case 'reopen_call':
      require(visit.callEnded && !visit.wrongNumber && ['booking', 'approval'].includes(visit.phase), 'There is no ended call to restart.')
      visit.callEnded = false
      visit.callRetried = false
      if (visit.phase === 'booking') visit.bookingAttempts += 1
      else visit.attempts += 1
      log(`Call restarted by the service centre · ringing ${visit.customer}`)
      break
    case 'wrong_number':
      require(['booking', 'approval'].includes(visit.phase), 'No customer call to close.')
      visit.wrongNumber = true
      log('Wrong number confirmed · advisor to check the contact details')
      break
    case 'retry':
      require(visit.phase === 'waiting' && now >= visit.retryAt, 'The retry is not due.')
      if (visit.retryPhase === 'booking') visit.bookingAttempts += 1
      else visit.attempts += 1
      visit.phase = visit.retryPhase
      visit.callRetried = true
      visit.retryAt = null
      visit.retryPhase = null
      log(`Retry ringing · ${visit.phase === 'booking' ? 'booking' : 'repair approval'} call to ${visit.customer}`)
      break
    case 'decide': {
      require(visit.phase === 'approval', 'Open the approval call first.')
      const entries = Object.entries(args.decisions ?? {})
      require(entries.length > 0 && entries.every(([id, choice]) =>
        Object.hasOwn(catalogue, id) && visit.items[id]?.decision === 'pending' &&
        (choice === 'deferred' || (choice === 'approved' && catalogue[id].stock > 0))),
      'Choose approved or deferred for a pending item with confirmed availability.')
      for (const [id, choice] of entries) {
        visit.items[id].decision = choice
        log(`${catalogue[id].name} ${choice} by ${visit.customer}`)
      }
      if (Object.values(visit.items).every(item => item.decision !== 'pending')) visit.phase = 'work'
      break
    }
    case 'complete':
      require(visit.phase === 'work', 'Resolve the customer decisions before completing work.')
      for (const item of Object.values(visit.items)) item.completed = item.decision === 'approved'
      if (visit.ac !== 'Awaiting inspection') visit.ac = 'Cooling restored and checked'
      visit.phase = 'review'
      log('Mechanic confirmed approved work completed')
      break
    case 'load_draft':
      require(visit.phase === 'review', 'Complete the work before checking the draft bill.')
      visit.draft = ['service', ...Object.keys(visit.items)]
      log('Draft invoice imported for reconciliation')
      break
    case 'finalize':
      require(visit.phase === 'review' && visit.draft, 'Load the draft invoice before review.')
      visit.draft = ['service', ...Object.keys(visit.items).filter(id => visit.items[id].completed)]
      visit.phase = 'done'
      log('Advisor verified approved and completed work · final bill ready')
      break
    default:
      throw Error('Unknown visit action.')
  }
}

export function view(visit) {
  return {
    ...visit, catalogue, slots, dueVehicles, estimate: estimate(visit), repairTiming,
    insights: { due: dueInNextWeek.length, booked: Number(Boolean(visit.slot)), calls: visit.bookingAttempts + visit.attempts },
    invoice: visit.draft?.map(id => id === 'service'
      ? { name: 'Regular service', price: 3000, flagged: false }
      : { name: catalogue[id].name, price: catalogue[id].price,
          flagged: !(visit.items[id].decision === 'approved' && visit.items[id].completed) }) ?? [],
  }
}

export function workspaceView(visit, visits) {
  return {
    ...view(visit),
    serviceCheckAvailable: visits['GIVA-1042'].phase === 'due',
    assignedJobs: Object.values(visits).filter(job => job.technician)
      .map(({ id, customer, vehicle, phase, concern, bookedAt }) => ({ id, customer, vehicle, phase, concern, bookedAt })),
  }
}

export function sampleApprovalVisit() {
  const visit = newVisit()
  act(visit, 'start_booking')
  act(visit, 'book', { slot: 'Saturday 9:00 AM', concern: 'Weak AC cooling' })
  act(visit, 'check_in')
  act(visit, 'finding', { item: 'wiper', note: 'Wiper blade damaged. Recommend replacement.' })
  act(visit, 'finding', { item: 'brakes', note: 'Brake-pad wear reported. Replacement recommended.' })
  act(visit, 'finding', { item: 'ac', note: 'Cooling issue confirmed. AC work in progress.' })
  act(visit, 'finish_inspection')
  return visit
}
