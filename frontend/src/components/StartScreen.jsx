// ── StartScreen ───────────────────────────────────────────────────────────────
// One tap to start. The tap is also what lets browsers (iPad Safari in
// particular) play the AI's voice and open the microphone.
// Looks like an exercise book: the label on the cover, and a page of worked
// ink marked in the AI's green pen. Styles are in theme.css.

export function StartScreen({ onStart }) {
  return (
    <div className="book cover">
      <main className="label">
        <h1>Alpona</h1>
        <p>Write with your pencil or finger. The AI reads your ink and answers beside it.</p>
        <button type="button" className="primary" onClick={() => onStart({ voiceEnabled: true })}>
          Start with voice
        </button>
        <button type="button" onClick={() => onStart({ voiceEnabled: false })}>
          Start without voice
        </button>
      </main>
      <div className="page" aria-hidden="true">
        <p className="extra">
          12 × 8 = 96
          <span className="tick"><svg viewBox="0 0 56 48"><path d="M4 28C10 31 14 36 18 44C26 26 36 13 52 4" /></svg></span>
        </p>
        <p>3x + 5 = 20</p>
        <p>
          <span className="circled">
            x = 4
            <svg viewBox="0 0 150 96" preserveAspectRatio="none">
              <path vectorEffect="non-scaling-stroke" d="M20 28C50 2 124 4 138 40C146 78 88 92 48 86C8 80 -6 44 32 20" />
            </svg>
          </span>
        </p>
        <p className="ai">Nearly. Put 4 back in for x and see what you get.</p>
      </div>
    </div>
  )
}
