import { test } from 'node:test'
import assert from 'node:assert/strict'
import { acceptsBookingAsOffered, act, callLanguageFromSpeech, clearlyConfirmsBooking, malayalamAcStatus, mergeInspectionFindings, mentionsDifferentSlot, mentionsSlotTime, newVisit, newVisits, repairQuoteText, sampleApprovalVisit, usesAnotherCallLanguage, view, workspaceView } from './workflow.mjs'

test('repair quote states the approved work, calculated total and full pickup window', () => {
  const visit = sampleApprovalVisit()
  act(visit, 'decide', { decisions: { wiper: 'approved', brakes: 'deferred' } })
  assert.equal(repairQuoteText(visit, 'ml'), 'വൈപ്പർ ബ്ലേഡ് മാത്രം മാറ്റാം. സർവീസ് ഉൾപ്പെടെ മൊത്തം മൂവായിരത്തി തൊള്ളായിരം രൂപയാണ്. വൈകുന്നേരം ആറിനും ഏഴിനും ഇടയിൽ വണ്ടി എടുക്കാം. ഇത് ഉറപ്പിക്കാമോ?')
  assert.equal(repairQuoteText(visit, 'en'), 'We’ll replace only the wiper blade. The updated total including regular service is 3,900 rupees. Estimated pickup is 6:00–7:00 PM. Shall I confirm that?')
  const deferred = sampleApprovalVisit()
  act(deferred, 'decide', { decisions: { wiper: 'deferred', brakes: 'deferred' } })
  assert.match(repairQuoteText(deferred, 'ta'), /3,000.*நான்கு/)
})

test('an additional inspection finding preserves the draft and corrections update only their own part', () => {
  const initial = [{ item: 'wiper', note: 'Blade is damaged.' }, { item: 'ac', note: 'Inspection is ongoing.' }]
  const extended = mergeInspectionFindings(initial, [{ item: 'headlight', note: 'Bulb does not light.' }])
  assert.deepEqual(extended, [...initial, { item: 'headlight', note: 'Bulb does not light.' }])
  const revised = mergeInspectionFindings(extended, [{ item: ' Headlight ', note: 'Left bulb does not light.' }])
  assert.deepEqual(revised, [...initial, { item: 'headlight', note: 'Left bulb does not light.' }])
  assert.equal(initial.length, 2)
  assert.throws(() => mergeInspectionFindings(revised, [{ note: 'Missing part' }]))
})

test('saving mechanic findings on manual end updates the job card and leaves inspection open', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  act(visit, 'book', { slot: 'Saturday 9:00 AM', concern: 'Low AC cooling' })
  act(visit, 'check_in')
  const findings = [{ item: 'wiper', note: 'Blade is damaged.' }, { item: 'ac', note: 'Inspection is ongoing.' }]
  assert.throws(() => act(visit, 'save_findings', { findings: [...findings, { item: 'brakes' }] }))
  assert.deepEqual(visit.items, {})
  act(visit, 'save_findings', { findings })
  assert.equal(visit.items.wiper.note, 'Blade is damaged.')
  assert.equal(visit.ac, 'Inspection is ongoing.')
  assert.equal(visit.phase, 'inspection')
  act(visit, 'confirm_findings', { findings: [{ item: 'brakes', note: 'Pads are worn.' }], viaVoice: true })
  assert.equal(visit.phase, 'approval')
  assert.deepEqual(Object.keys(visit.items).sort(), ['brakes', 'wiper'])
})

test('AC readback follows the recorded inspection status', () => {
  assert.equal(malayalamAcStatus(sampleApprovalVisit().ac), 'progress')
  assert.equal(malayalamAcStatus('Cooling is low, inspection continuing'), 'progress')
  assert.equal(malayalamAcStatus('Awaiting inspection'), 'awaiting')
  assert.equal(malayalamAcStatus('Cooling restored and checked'), 'restored')
  assert.equal(malayalamAcStatus('Technician noted weak cooling'), null)
})

test('ending a booking or approval call leaves it silent until explicitly restarted', () => {
  const booking = newVisit()
  act(booking, 'start_booking')
  for (const visit of [booking, sampleApprovalVisit()]) {
    const phase = visit.phase
    const attempts = phase === 'booking' ? 'bookingAttempts' : 'attempts'
    const initialAttempts = visit[attempts]
    act(visit, 'end_call')
    act(visit, 'end_call')
    assert.equal(visit.phase, phase)
    assert.equal(visit.callEnded, true)
    assert.equal(visit.retryAt, null)
    assert.equal(visit.events.filter(event => event.startsWith('Call ended')).length, 1)
    assert.throws(() => act(visit, 'retry', {}, 60_000))
    act(visit, 'reopen_call')
    assert.equal(visit.callEnded, false)
    assert.equal(visit[attempts], initialAttempts + 1)
  }
})

test('declining an incoming call allows one retry and then stays silent', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  act(visit, 'miss_call', {}, 100)
  act(visit, 'retry', {}, 10_100)
  act(visit, 'miss_call', {}, 10_200)
  assert.equal(visit.callEnded, true)
  assert.equal(visit.retryAt, null)
})

test('a simple yes can close an offer while a new time or concern still needs interpretation', () => {
  assert.equal(acceptsBookingAsOffered('Yes, please book it.'), true)
  assert.equal(acceptsBookingAsOffered("Yeah, it's fine."), true)
  assert.equal(acceptsBookingAsOffered("Yeah, it's fine, but make it Saturday."), false)
  assert.equal(acceptsBookingAsOffered('അതെ, വേറെ ഒന്നുമില്ല.'), true)
  assert.equal(acceptsBookingAsOffered('ஆம், பதிவு செய்யுங்கள்.'), true)
  assert.equal(acceptsBookingAsOffered('हाँ, बुक कर दीजिए।'), true)
  assert.equal(acceptsBookingAsOffered('Yes, please check the AC.'), false)
  assert.equal(acceptsBookingAsOffered('Yes, Saturday at nine is better.'), false)
})

test('the caller can switch language with a request or a full reply', () => {
  assert.equal(callLanguageFromSpeech('മലയാളം സംസാരിക്കാം'), 'ml')
  assert.equal(callLanguageFromSpeech('Can we continue in English?'), 'en')
  assert.equal(callLanguageFromSpeech('A yes, I am Priya.'), 'en')
  assert.equal(callLanguageFromSpeech("I was not able to hear what you're saying."), 'en')
  assert.equal(callLanguageFromSpeech('Please speak in Tamil.'), 'ta')
  assert.equal(callLanguageFromSpeech('हिंदी में बात कीजिए।'), 'hi')
  assert.equal(callLanguageFromSpeech('शनिवार की सुबह नौ बजे का समय चाहिए।'), 'hi')
  assert.equal(callLanguageFromSpeech('சனிக்கிழமை காலை ஒன்பது மணிக்கு நேரம் வேண்டும்.'), 'ta')
  assert.equal(callLanguageFromSpeech('This is Priya. Saturday morning works for me.'), 'en')
  assert.equal(callLanguageFromSpeech('ഹിന്ദിയിൽ സംസാരിക്കാമോ?'), 'hi')
  assert.equal(callLanguageFromSpeech('OK.'), null)
  assert.equal(callLanguageFromSpeech('Yes, please book it.'), null)
  assert.equal(usesAnotherCallLanguage('சனிக்கிழமை காலை 9 மணி സ്ലോട്ട് ലഭ്യമാണ്.', 'ta'), true)
  assert.equal(usesAnotherCallLanguage('অবশ্যই, தமிழில் பேசலாம்.', 'ta'), true)
  assert.equal(usesAnotherCallLanguage('சனிக்கிழமை காலை 9 மணிக்கு AC service செய்யலாம்.', 'ta'), false)
})

test('an explicit yes can finish a spoken booking, while a correction or question cannot', () => {
  assert.equal(clearlyConfirmsBooking('അതെ, ശനിയാഴ്ച രാവിലെ ഒമ്പത് മണിക്ക് ബുക്ക് ചെയ്തോളൂ. നന്ദി.'), true)
  assert.equal(clearlyConfirmsBooking('ശരി.'), true)
  assert.equal(clearlyConfirmsBooking('Yes, go ahead.'), true)
  assert.equal(clearlyConfirmsBooking('ശരി, പക്ഷേ രാവിലെ വേണ്ട.'), false)
  assert.equal(clearlyConfirmsBooking('ശരി, 11 മണിക്ക് മാറ്റാമോ?'), false)
  assert.equal(clearlyConfirmsBooking('Yes, but is there another slot?'), false)
  assert.equal(clearlyConfirmsBooking('നന്ദി.'), false)
  assert.equal(clearlyConfirmsBooking('हाँ, बुक कर दीजिए।'), true)
  assert.equal(clearlyConfirmsBooking('हाँ, लेकिन शनिवार को नहीं।'), false)
  assert.equal(clearlyConfirmsBooking('ஆம், பதிவு செய்யுங்கள்.'), true)
  assert.equal(clearlyConfirmsBooking('சரி, ஆனால் சனிக்கிழமை வேண்டாம்.'), false)
})

test('a spoken change takes precedence over the earlier proposed time', () => {
  const correction = '11 വേണ്ട. ശനിയാഴ്ച രാവിലെ ഒൻപത് മണിക്ക് മാറ്റാമോ?'
  assert.equal(mentionsDifferentSlot('Saturday 11:00 AM', correction), true)
  assert.equal(mentionsDifferentSlot('Saturday 9:00 AM', correction), false)
  assert.equal(mentionsDifferentSlot('Saturday 11:00 AM', 'Yes, Saturday at 9 AM.'), true)
  assert.equal(mentionsDifferentSlot('Saturday 9:00 AM', 'Friday no, Saturday at 9 AM.'), false)
  assert.equal(mentionsDifferentSlot('Saturday 9:00 AM', 'Yes, please book it.'), false)
  assert.equal(mentionsSlotTime('Saturday 9:00 AM', '11 വേണ്ട. ശനിയാഴ്ച രാവിലെ 9 മണിക്ക് മാറ്റാമോ?'), true)
  assert.equal(mentionsSlotTime('Saturday 11:00 AM', correction), false)
  assert.equal(mentionsSlotTime('Saturday 9:00 AM', 'Any Saturday slots?'), false)
  assert.equal(mentionsSlotTime('Saturday 9:00 AM', 'शनिवार सुबह नौ बजे चाहिए।'), true)
  assert.equal(mentionsDifferentSlot('Saturday 11:00 AM', 'சனிக்கிழமை காலை ஒன்பது மணிக்கு வேண்டும்.'), true)
})

test('one mechanic voice confirmation saves the findings and rings the customer', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  act(visit, 'book', { slot: 'Saturday 9:00 AM' })
  act(visit, 'check_in')
  assert.equal(visit.attempts, 0)
  act(visit, 'confirm_findings', { viaVoice: true, findings: [{ item: 'wiper', note: 'Damaged blade' }] })
  assert.equal(visit.items.wiper.note, 'Damaged blade')
  assert.equal(visit.events.at(-2), 'Mechanic confirmed findings and authorised the call by voice')
  assert.equal(visit.phase, 'approval')
  assert.equal(visit.attempts, 1)
})

test('a wrong number leaves the booking untouched and does not queue a retry', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  act(visit, 'wrong_number')
  assert.equal(visit.wrongNumber, true)
  assert.equal(visit.slot, null)
  assert.equal(visit.retryAt, null)
  assert.throws(() => act(visit, 'miss_call'), /no call waiting/)
})

function atApproval() {
  const visit = newVisit()
  assert.throws(() => act(visit, 'book', { slot: 'Saturday 9:00 AM' }))
  act(visit, 'start_booking')
  assert.throws(() => act(visit, 'book', { slot: 'Saturday 10:00 AM' }))
  act(visit, 'book', { slot: 'Saturday 9:00 AM', concern: 'Weak AC cooling' })
  act(visit, 'check_in')
  act(visit, 'finding', { item: 'wiper', note: 'Damaged' })
  act(visit, 'finding', { item: 'brakes', note: 'Wear reported' })
  act(visit, 'finding', { item: 'ac', note: 'Work underway' })
  act(visit, 'finish_inspection')
  act(visit, 'miss_call', {}, 1)
  assert.equal(visit.retryAt, 10001)
  assert.throws(() => act(visit, 'retry', {}, 10000), /not due/)
  act(visit, 'retry', {}, 10001)
  assert.equal(visit.attempts, 2)
  assert.equal(visit.retryAt, null)
  return visit
}

test('Priya’s AC concern, single approval, revised pickup and flagged brake charge stay on one visit', () => {
  const visit = atApproval()
  assert.throws(() => act(visit, 'decide', { decisions: { wiper: 'approved', brakes: 'maybe' } }))
  assert.equal(visit.items.wiper.decision, 'pending')
  act(visit, 'decide', { decisions: { wiper: 'approved' } })
  assert.equal(visit.phase, 'approval')
  assert.throws(() => act(visit, 'complete'))
  act(visit, 'decide', { decisions: { brakes: 'deferred' } })
  assert.equal(visit.concern, 'Weak AC cooling')
  assert.deepEqual(view(visit).estimate, { total: 3900, pickup: '6:00–7:00 PM' })
  act(visit, 'complete')
  act(visit, 'load_draft')
  assert.deepEqual(view(visit).invoice.filter(line => line.flagged).map(line => line.name), ['Brake pads'])
  act(visit, 'finalize')
  assert.equal(visit.ac, 'Cooling restored and checked')
  assert.equal(view(visit).invoice.reduce((sum, line) => sum + line.price, 0), 3900)
  assert.equal(visit.phase, 'done')
})

test('Both repairs use the listed prices and the repair pickup window', () => {
  const visit = atApproval()
  act(visit, 'decide', { decisions: { wiper: 'approved', brakes: 'approved' } })
  assert.deepEqual(view(visit).estimate, { total: 8400, pickup: '6:00–7:00 PM' })
  act(visit, 'complete')
  act(visit, 'load_draft')
  assert.equal(view(visit).invoice.filter(line => line.flagged).length, 0)
})

test('deferring every repair keeps the regular pickup time', () => {
  const visit = atApproval()
  assert.deepEqual(view(visit).repairTiming, { additionalHours: '2–3 hours', pickup: '6:00–7:00 PM' })
  act(visit, 'decide', { decisions: { wiper: 'deferred', brakes: 'deferred' } })
  assert.deepEqual(view(visit).estimate, { total: 3000, pickup: '4:00 PM' })
})

test('An unlisted finding goes to the advisor and leaves verified repairs available for approval', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  act(visit, 'book', { slot: 'Saturday 9:00 AM', concern: 'Knock when turning left' })
  act(visit, 'check_in')
  act(visit, 'finding', { item: 'Alternator', note: 'Inspect for replacement' })
  act(visit, 'finding', { item: 'headlight', note: 'Left bulb failed' })
  act(visit, 'finish_inspection')
  assert.equal(visit.phase, 'approval')
  assert.deepEqual(visit.reviewFindings, [{ name: 'Alternator', note: 'Inspect for replacement' }])
  assert.throws(() => act(visit, 'decide', { decisions: { Alternator: 'approved' } }))
  act(visit, 'decide', { decisions: { headlight: 'approved' } })
  assert.deepEqual(view(visit).estimate, { total: 3650, pickup: '6:00–7:00 PM' })
  act(visit, 'complete')
  act(visit, 'load_draft')
  assert.deepEqual(view(visit).invoice.map(({ name }) => name), ['Regular service', 'Headlight bulb'])
})

test('The quick demo opens the same approval workflow with an incoming call', () => {
  const visit = sampleApprovalVisit()
  assert.equal(visit.phase, 'approval')
  assert.equal(visit.concern, 'Weak AC cooling')
  act(visit, 'miss_call', {}, 1)
  act(visit, 'retry', {}, 10001)
  assert.equal(visit.attempts, 2)
})

test('The service check queues Priya, retries the booking and assigns the shared job card', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  assert.deepEqual(view(visit).insights, { due: 20, booked: 0, calls: 1 })
  act(visit, 'miss_call', {}, 2000)
  assert.throws(() => act(visit, 'retry', {}, 11999), /not due/)
  act(visit, 'retry', {}, 12000)
  assert.equal(visit.phase, 'booking')
  assert.equal(visit.bookingAttempts, 2)
  act(visit, 'book', { slot: 'Saturday 9:00 AM', concern: 'Weak AC cooling' })
  assert.equal(visit.advisor, 'Meera Nair')
  assert.equal(visit.technician, 'Arun Kumar')
  assert.equal(view(visit).insights.booked, 1)
  assert.throws(() => act(visit, 'retry', {}, 22000), /not due/)
})

test('One confirmation saves the complete mechanic batch and starts Priya’s approval call', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  act(visit, 'book', { slot: 'Saturday 9:00 AM', concern: 'Weak AC cooling' })
  act(visit, 'check_in')
  const wiper = { item: 'wiper', note: 'Damaged blade' }
  assert.throws(() => act(visit, 'confirm_findings', { findings: [wiper, { item: 'brakes', note: '' }] }), /needs a note/)
  assert.deepEqual(visit.items, {})
  act(visit, 'confirm_findings', { findings: [wiper, { item: 'Alternator', note: 'Needs further inspection' }] })
  assert.equal(visit.phase, 'approval')
  assert.equal(visit.attempts, 1)
  assert.equal(visit.items.wiper.decision, 'pending')
  assert.equal(visit.reviewFindings[0].name, 'Alternator')
})

test('An alternate appointment is checked visibly and only saved by the booking action', () => {
  const visit = newVisit()
  act(visit, 'start_booking')
  assert.equal(view(visit).dueVehicles.length, 20)
  assert.equal(view(visit).dueVehicles[0].id, 'Priya')
  const unavailable = act(visit, 'check_slot', { day: 'Saturday', time: '4 PM' })
  assert.deepEqual(unavailable.available, [])
  assert.deepEqual(unavailable.alternatives, ['Saturday 9:00 AM', 'Saturday 11:00 AM'])
  const available = act(visit, 'check_slot', { day: 'Saturday', time: '11 am' })
  assert.deepEqual(available.available, ['Saturday 11:00 AM'])
  assert.ok(visit.events.includes('Checking service calendar · Saturday 11 am'))
  assert.ok(visit.events.includes('Available · Saturday 11:00 AM'))
  assert.equal(visit.slot, null)
  act(visit, 'book', { slot: available.available[0], concern: 'Weak AC cooling' })
  assert.equal(visit.slot, 'Saturday 11:00 AM')
})

test('Assigned sample vehicles save findings and retry calls independently', () => {
  const visits = newVisits()
  const priya = visits['GIVA-1042']
  const anjali = visits['GIVA-1041']
  assert.deepEqual(workspaceView(priya, visits).assignedJobs.map(job => job.customer), ['Rahul', 'Anjali'])
  act(anjali, 'check_in')
  act(anjali, 'confirm_findings', { findings: [{ item: 'wiper', note: 'Replace damaged blade' }] })
  act(anjali, 'miss_call', {}, 3000)
  act(anjali, 'retry', {}, 13000)
  assert.equal(anjali.events.at(-1), 'Retry ringing · repair approval call to Anjali')
  assert.equal(priya.phase, 'due')
  assert.deepEqual(priya.items, {})
})
