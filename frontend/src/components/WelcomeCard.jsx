// ── WelcomeCard ───────────────────────────────────────────────────────────────
// First-run examples on an empty board. Tapping an example writes it on the
// board and lets the AI respond in the current mode, so the first minute shows
// what the product does instead of a blank canvas. Reopen it from the main
// menu ("Show examples").

import { useCallback } from "react"
import { createShapeId, toRichText, useEditor } from "tldraw"
import { Calculator, CircleHelp, ClipboardCheck, PenLine } from "lucide-react"

import { askAboutShapes } from "../ink/askAi"
import { setInkState, useInkState } from "../ink/inkStore"
import { MODE_INFO, MODE_ORDER } from "./modeInfo"

const EXAMPLES = [
  {
    id: "solve", Icon: Calculator, title: "Solve a problem", text: "12 × 8 =",
    hint: "The AI answers next to it, or hints in Tutor mode.",
    question: "",
  },
  {
    id: "check", Icon: ClipboardCheck, title: "Check my work", text: "3x + 5 = 20\nx = 4",
    hint: "There's a mistake. Watch the AI mark it.",
    question: "Check this work.",
  },
  {
    id: "ask", Icon: CircleHelp, title: "Ask a question", text: "Why is the sky blue?",
    hint: "Get a short handwritten answer.",
    question: "",
  },
]

function placeExample(editor, example) {
  const vp = editor.getViewportPageBounds()
  // Left of centre, leaving room for the AI's reply on the right.
  const id = createShapeId()
  editor.createShape({
    id, type: "text",
    x: vp.x + vp.w * 0.22, y: vp.y + vp.h * 0.32,
    props: { richText: toRichText(example.text), font: "draw", size: "xl", color: "black" },
    meta: { addedBy: "demo", semanticRole: "example" },
  })
  return editor.getShape(id)
}

function close(caption = "") {
  setInkState({
    welcomeOpen: false, welcomed: true,
    ...(caption ? { caption, captionAt: Date.now() } : {}),
  })
}

export function WelcomeCard({ sendMessage, syncBoard, connected, aiProblem }) {
  const editor = useEditor()
  const { welcomeOpen, mode } = useInkState()

  // showModal() keeps focus inside and the board out of reach until it closes.
  const openDialog = useCallback((dialog) => {
    if (!dialog) return
    // tldraw hears keys on its container; Escape here must not change the drawing tool.
    const keepKeys = (e) => e.stopPropagation()
    dialog.addEventListener("keydown", keepKeys)
    dialog.showModal()
    return () => { dialog.removeEventListener("keydown", keepKeys); editor.focus() }
  }, [editor])

  if (!welcomeOpen) return null

  const runExample = async (example) => {
    const shape = placeExample(editor, example)
    close(!connected
      ? "The AI is offline, so it can't answer yet. Check that the backend is running."
      : aiProblem || `${example.hint} Then write your own with your pencil and pause.`)
    if (!connected || !shape) return
    syncBoard()  // make sure the agent's board summary includes the example
    await new Promise(r => setTimeout(r, 300))
    try { await askAboutShapes(editor, [shape], sendMessage, example.question) }
    catch (err) { console.warn("[Welcome] Example failed", err) }
  }

  return (
    <dialog
      ref={openDialog}
      className="book welcome"
      aria-label="Try an example"
      onCancel={(e) => { e.preventDefault(); close() }}
    >
      <section>
        <h2>Try one</h2>
        <p>Tap an example and the AI answers on the board.</p>
        {EXAMPLES.map(ex => (
          <button key={ex.id} type="button" className="example" onClick={() => runExample(ex)}>
            <ex.Icon size={24} />
            <span>
              {ex.title}
              <small>{ex.text.replace("\n", ", ")}</small>
            </span>
          </button>
        ))}
      </section>

      <section>
        <p id="welcome-mode">How should the AI help? You can change this later.</p>
        <div className="modes" role="radiogroup" aria-labelledby="welcome-mode">
          {MODE_ORDER.map(m => {
            const { label, Icon } = MODE_INFO[m]
            return (
              <label key={m}>
                <input type="radio" name="welcome-mode" checked={m === mode} onChange={() => setInkState({ mode: m })} />
                <Icon size={20} /> {label}
              </label>
            )
          })}
        </div>
        <p>{MODE_INFO[mode].blurb}</p>
        <button type="button" className="primary" onClick={() => close()}>
          <PenLine size={20} /> Start with a blank board
        </button>
      </section>
    </dialog>
  )
}
