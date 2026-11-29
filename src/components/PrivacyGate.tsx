import { useState } from 'react'
import App from '../App'

const CONSENT_KEY = 'common-ground-public.privacy-consent.v1'

export default function PrivacyGate() {
  const [accepted, setAccepted] = useState(() => {
    try { return localStorage.getItem(CONSENT_KEY) === 'accepted' }
    catch { return false }
  })
  const [checked, setChecked] = useState(false)

  if (!accepted) return <main className="privacy-gate">
    <section className="privacy-card">
      <span className="privacy-eyebrow">BEFORE YOU LISTEN</span>
      <h1>Welcome to SoundTube</h1>
      <p>This app searches YouTube and SoundCloud through the playback PC. It stores your searches, follows, listening history, mixes, and preferences in this browser. A shared party queue is stored on the playback PC. Provider players and images contact those services directly.</p>
      <p>Read the <a href="/privacy.html" target="_blank" rel="noreferrer">privacy notice</a>, <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms</a>, and <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a>. By continuing, you agree to the privacy notice and agree to be bound by the YouTube Terms when using YouTube features.</p>
      <div className="privacy-check"><input id="privacy-agreement" type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} /><label htmlFor="privacy-agreement">I have read and agree to the privacy notice and terms above.</label></div>
      <button type="button" disabled={!checked} onClick={() => { try { localStorage.setItem(CONSENT_KEY, 'accepted') } catch { /* This session can continue without persistence. */ }; setAccepted(true) }}>Continue</button>
    </section>
  </main>

  return <><App /><a className="always-privacy-link" href="/privacy.html" target="_blank" rel="noreferrer">Privacy & terms</a></>
}
