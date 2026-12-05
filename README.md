# GIVA — Intelligent Vehicle Advisor

**Team YUKTI · Build with Google Gemini · PS 02**

GIVA is a Gemini-powered voice agent for vehicle service centres. It checks service history and appointment availability, calls the customer, records their concerns, and creates a job card. The mechanic can dictate findings. GIVA checks the relevant parts and prices, then calls the customer for item-by-item decisions and updates the job card and pickup estimate.

**[Open the live reviewer demo](https://giva-97988225966.asia-south1.run.app/)**

The hosted demo opens without sign-in or an API key. Use Chrome, allow microphone access, and wait for GIVA to finish speaking before replying. The browser simulates the service centre tablet and customer phone. The voice conversation uses Gemini Live.

## Reviewer walkthrough

1. **Book Priya’s service.** In **Advisor**, select **Run service check** and pick up the call. Say “പ്രിയയാണ് സംസാരിക്കുന്നത്.” Ask for Saturday at 9 AM, then confirm the offered slot and mention that the AC is barely cooling. GIVA thanks you, hangs up, and displays the job card.
2. **Record the inspection.** Switch to **Mechanic**, open Priya’s job card, and select **Note findings**. After the beep, report a damaged wiper blade, worn brake pads, and that the AC inspection is still in progress. After the readback, say “പറയാനുള്ള കാര്യങ്ങൾ എല്ലാം പറഞ്ഞിട്ടുണ്ട്. ഇനി അത്രയും മതി.” GIVA saves the findings, closes the mechanic session, and rings Priya. **Finish & save findings** also saves the captured findings and starts the approval call when there are repairs for Priya to review.
3. **Get repair approval.** Answer the second call as Priya. Say “വൈപ്പർ മാത്രം മാറ്റിയാൽ മതി. ബ്രേക്ക് പാഡ് ഇപ്പോൾ മാറ്റണ്ട. എസി നോക്കിയോ?” GIVA answers the AC question first, then quotes **₹3,900** and a **6–7 PM** pickup. Say “അങ്ങനെ തന്നെ ചെയ്തോളൂ.” GIVA thanks you, hangs up, and marks the wiper approved and the brake pads deferred.
4. **Check the bill.** In **Mechanic**, select **Confirm completed work**. In **Advisor**, choose **Review bill**, then **Load draft invoice** and **Verify & finalise bill**. The invoice review flags the deferred brake-pad charge and reconciles the bill to **₹3,900**.

## Run locally

Use Node.js 22 or newer. There are no packages to install.

### With live voice

Create a Gemini Developer API key in Google AI Studio. Copy the empty template, add your key in the local `.env`, and run the server. [Google AI Studio API keys](https://aistudio.google.com/apikey)

```sh
cp .env.example .env
node --env-file=.env server.mjs
```

Open [GIVA on localhost](http://127.0.0.1:4173/). To check your Gemini connection separately, run `node --env-file=.env check-voice.mjs`. Keep `.env` local. The hosted app reads its key from Google Cloud Secret Manager.

### Without a key

Run `node server.mjs` for a local rehearsal, or open `docs/index.html` for the standalone walkthrough. The standalone walkthrough uses simulated interactions. Regenerate it with `node build-pages.mjs`.

### Workflow checks

```sh
node --test workflow.test.mjs
```

## How it works

- **`public/`** contains the advisor, mechanic and phone interfaces, microphone capture, live captions and audio playback.
- **`server.mjs`** manages calls, Gemini tool requests, readbacks and confirmations. The hosted app keeps reviewer visits separate by browser session.
- **`gemini.mjs`** connects to Gemini Live, checks the intent of spoken replies when needed and prepares quote audio.
- **`workflow.mjs`** owns the appointment, stock and pricing checks, job-card changes, repair approvals and invoice reconciliation.

The prototype uses synthetic service records and in-memory state, which resets when the server restarts. Its calls run inside the browser. Use sample information in the demo since live voice sends the conversation to Gemini.

Vehicle reference photo by Suzuki-Ham. [CC0 source on Wikimedia Commons](https://commons.wikimedia.org/wiki/File:SUZUKI_SWIFT_XR-Limited_2018_Front.jpg)
