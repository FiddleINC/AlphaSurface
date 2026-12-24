// ── ExplainPanel ──────────────────────────────────────────────────────────────
// Shows the "Explain my board" summary: overview, key points, open questions
// and next steps, with Copy / Markdown / PDF. Opens from the dock, the main
// menu, or by voice ("explain my board").

import { useState } from "react"
import { useEditor } from "tldraw"
import { Copy, Download, Loader2, RefreshCw, X } from "lucide-react"

import { closeExplain, explainBoard, saveMarkdown, savePdf } from "../board/explainBoard"
import { useInkState } from "../ink/inkStore"
import { useModal } from "./useModal"

function Section({ title, items }) {
  if (!items?.length) return null
  return (
    <section>
      <h3>{title}</h3>
      <ul>{items.map((it, i) => <li key={i}>{it}</li>)}</ul>
    </section>
  )
}

export function ExplainPanel() {
  const editor = useEditor()
  const { explain } = useInkState()
  const [note, setNote] = useState("")
  const openDialog = useModal()

  if (!explain) return null
  const data = explain.data

  const flash = (msg) => { setNote(msg); setTimeout(() => setNote(n => (n === msg ? "" : n)), 2000) }
  const handleCopy = async () => {
    try { await navigator.clipboard.writeText(data.markdown); flash("Copied") }
    catch { flash("Copy is blocked here. Save as Markdown instead.") }
  }
  const handlePdf = async () => {
    try { await savePdf(editor, data) }
    catch (err) { console.warn("[Explain] PDF failed", err); flash("PDF export failed") }
  }

  return (
    <dialog
      ref={openDialog}
      className="book summary"
      aria-label="Board summary"
      onCancel={(e) => { e.preventDefault(); closeExplain() }}
      onPointerDown={(e) => { if (e.target === e.currentTarget) closeExplain() }}
    >
      {/* Fills the dialog, so a tap on the dialog itself is a tap outside the card. */}
      <div className="card">
        <header>
          <h2>{explain.status === "done" ? data.title || "Board summary" : "Explain my board"}</h2>
          <button type="button" className="quiet" aria-label="Close" onClick={closeExplain}><X size={22} /></button>
        </header>

        {explain.status === "loading" && (
          <p className="loading"><Loader2 size={20} /> Reading your board and writing a summary…</p>
        )}

        {explain.status === "error" && (
          <>
            <p>{explain.error}</p>
            <div className="actions">
              <button type="button" className="primary" onClick={() => explainBoard(editor)}>Try again</button>
            </div>
          </>
        )}

        {explain.status === "done" && (
          <>
            <p>{data.overview}</p>
            <Section title="Key points" items={data.key_points} />
            <Section title="Open questions" items={data.open_questions} />
            <Section title="Next steps" items={data.next_steps} />
            <div className="actions">
              <button type="button" onClick={handleCopy}><Copy size={18} /> Copy</button>
              <button type="button" onClick={() => saveMarkdown(data)}><Download size={18} /> Markdown</button>
              <button type="button" onClick={handlePdf}><Download size={18} /> PDF</button>
              <button type="button" className="quiet" onClick={() => explainBoard(editor)}><RefreshCw size={18} /> Refresh</button>
              {note && <span role="status">{note}</span>}
            </div>
          </>
        )}
      </div>
    </dialog>
  )
}
