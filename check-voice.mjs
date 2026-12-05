import { connectGemini, liveModel } from './gemini.mjs'

const key = process.env.GEMINI_API_KEY?.trim()
if (!key) {
  console.error('Add your Gemini API key to .env and rerun the check.')
  process.exit(1)
}

const socket = connectGemini(key)
let finished = false
const timeout = setTimeout(() => finish('Timed out connecting to Gemini. Check internet access and the chosen model.'), 15000)

function finish(error) {
  if (finished) return
  finished = true
  clearTimeout(timeout)
  socket.close()
  if (error) {
    console.error(error)
    process.exitCode = 1
  } else {
    console.log(`Gemini Live returned audio using ${liveModel}. You can now test the microphone in Chrome.`)
  }
}

socket.addEventListener('open', () => socket.send(JSON.stringify({
  setup: {
    model: 'models/' + liveModel,
    generationConfig: { responseModalities: ['AUDIO'] },
  },
})))
socket.addEventListener('message', async ({ data }) => {
  try {
    const message = JSON.parse(typeof data === 'string' ? data : await data.text())
    if (finished) return
    if ('setupComplete' in message) {
      socket.send(JSON.stringify({ realtimeInput: { text: 'Say exactly one word: hello.' } }))
    }
    if (message.serverContent?.modelTurn?.parts?.some(part => part.inlineData?.mimeType?.startsWith('audio/'))) finish()
  } catch {
    finish('Gemini returned an unreadable response.')
  }
})
socket.addEventListener('error', () => finish('Gemini WebSocket failed. Check your internet connection, API key and project access.'))
socket.addEventListener('close', ({ code }) => finish(`Gemini closed before returning audio (code ${code}). Check key permissions and model availability.`))
