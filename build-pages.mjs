import { mkdir, readFile, writeFile } from 'node:fs/promises'

const read = path => readFile(new URL(path, import.meta.url), 'utf8')
const [html, css, workflow, app, logo, car, wallpaper, advisorWallpaper] = await Promise.all([
  read('./public/index.html'), read('./public/style.css'), read('./workflow.mjs'), read('./public/app.js'),
  readFile(new URL('./public/giva-brand.png', import.meta.url)),
  readFile(new URL('./public/swift.jpg', import.meta.url)),
  readFile(new URL('./public/phone-wallpaper.jpg', import.meta.url)),
  readFile(new URL('./public/advisor-wallpaper.webp', import.meta.url)),
])
const localAdapter = `
let visits = newVisits()
let visit = visits['GIVA-1042']

async function request(path, body) {
  let result
  if (path === '/action') {
    if (body.action === 'reset') {
      visits = newVisits()
      visit = visits['GIVA-1042']
    } else if (body.action === 'start_sample_approval') {
      visit = sampleApprovalVisit()
      visits[visit.id] = visit
    } else if (body.action === 'start_booking') {
      const reminder = visits['GIVA-1042']
      if (visit !== reminder && !visit.callEnded && !visit.wrongNumber && ['booking', 'approval', 'waiting'].includes(visit.phase)) {
        throw Error('Finish the current call before running the service check.')
      }
      result = act(reminder, body.action, body.args)
      visit = reminder
    } else if (body.action === 'select_job') {
      const id = body.args?.id
      if (!Object.hasOwn(visits, id) || !visits[id].technician) throw Error('Choose an assigned vehicle.')
      visit = visits[id]
    }
    else result = act(visit, body.action, body.args)
  } else if (path !== '/state') {
    throw Error('Live voice requires the GIVA server and a Gemini API key.')
  }
  return { json: async () => ({ ...workspaceView(visit, visits), voiceAvailable: false, result }) }
}
`
const appWithoutNetwork = app.replace(/async function request\([\s\S]*?\n}\n(?=\nasync function refresh)/, localAdapter)
const combinedScript = workflow.replace(/^export /gm, '') + '\n' +
  appWithoutNetwork
const publicPage = html
  .replace('/swift.jpg', 'data:image/jpeg;base64,' + car.toString('base64'))
  .replace('<link rel="stylesheet" href="/style.css">', () => `<style>\n${css.replaceAll('/giva-brand.png', 'data:image/png;base64,' + logo.toString('base64')).replaceAll('/phone-wallpaper.jpg', 'data:image/jpeg;base64,' + wallpaper.toString('base64')).replaceAll('/advisor-wallpaper.webp', 'data:image/webp;base64,' + advisorWallpaper.toString('base64'))}\n</style>`)
  .replace('<script type="module" src="/app.js"></script>', () => `<script type="module">\n${combinedScript}\n</script>`)
await mkdir(new URL('./docs/', import.meta.url), { recursive: true })
await writeFile(new URL('./docs/index.html', import.meta.url), publicPage)
