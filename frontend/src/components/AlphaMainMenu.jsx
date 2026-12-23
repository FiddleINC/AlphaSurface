// ── AlphaMainMenu ─────────────────────────────────────────────────────────────
// Custom tldraw main menu with Save / Load / Export PDF

import { useEditor, getSnapshot, loadSnapshot, DefaultMainMenu, DefaultMainMenuContent, TldrawUiMenuGroup, TldrawUiMenuItem } from "tldraw"
import { jsPDF } from "jspdf"
import { explainBoard } from "../board/explainBoard"
import { setInkState } from "../ink/inkStore"

export function AlphaMainMenu() {
  const editor = useEditor()

  const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })

  const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = src
  })

  const isAssetReachable = async (url) => {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), 1500)
    try {
      const res = await fetch(url, { method: "GET", signal: controller.signal, cache: "no-store" })
      return res.ok
    } catch { return false }
    finally { clearTimeout(timeoutId) }
  }

  const getUnreachableImageAssets = async (pagesWithShapes) => {
    const pagesByUrl = new Map()
    for (const { page, shapeIds } of pagesWithShapes) {
      for (const shapeId of shapeIds) {
        const shape = editor.getShape(shapeId)
        if (!shape || shape.type !== "image") continue
        const asset = shape.props?.assetId ? editor.getAsset(shape.props.assetId) : null
        const src = asset?.props?.src
        if (!src || !/^https?:\/\//.test(src)) continue
        if (!pagesByUrl.has(src)) pagesByUrl.set(src, new Set())
        pagesByUrl.get(src).add(page.name || "Untitled page")
      }
    }
    const failures = []
    const checks = await Promise.all([...pagesByUrl.keys()].map(async (src) => ({ src, ok: await isAssetReachable(src) })))
    for (const check of checks) {
      if (check.ok) continue
      for (const pageName of pagesByUrl.get(check.src)) failures.push({ pageName, src: check.src })
    }
    return failures
  }

  const handleSave = () => {
    const blob = new Blob([JSON.stringify(getSnapshot(editor.store))], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    Object.assign(document.createElement("a"), { href: url, download: "alpona.tldr" }).click()
    URL.revokeObjectURL(url)
  }

  const handleLoad = () => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: ".tldr" })
    input.onchange = async () => {
      try {
        const snapshot = JSON.parse(await input.files[0].text())
        // loadSnapshot ignores JSON it doesn't know, and loads a canvas without pages as a blank board.
        const doc = snapshot.document ?? snapshot
        const records = Object.values(doc.store ?? {})
        if (!records.some(r => r?.typeName === "page")) throw new Error("No canvas pages in the file")
        // loadSnapshot clears the board first and leaves that step in undo history when a record is bad, so check them all before it.
        const { schema } = editor.store
        const migrated = schema.migrateStoreSnapshot(doc)
        if (migrated.type === "error") throw new Error(migrated.reason)
        for (const record of Object.values(migrated.value)) {
          schema.validateRecord(editor.store, record, "initialize", null)
          // Stroke points are encoded text that validation doesn't decode, so outline each stroke to prove it can be drawn.
          // Only strokes: tldraw outlines arrows and text from the live board, where the file's shapes are not yet.
          if (record.props?.segments) editor.getShapeUtil(record).getGeometry(record)
        }
        // A shape inside itself is refused by the load, but still reaches the browser's saved copy, which then hangs on open.
        for (const record of Object.values(migrated.value)) {
          const seen = new Set()
          for (let r = record; r?.typeName === "shape"; r = migrated.value[r.parentId]) {
            if (seen.has(r.id)) throw new Error("A shape is inside itself")
            seen.add(r.id)
          }
        }
        // Some bad content (such as damaged text) only fails once it is on the board, so be ready to put the old board back.
        const mark = editor.markHistoryStoppingPoint("load")
        try {
          loadSnapshot(editor.store, snapshot)
        } catch (err) {
          editor.bailToMark(mark)
          throw err
        }
      } catch (err) {
        console.error("[AlphaSurface] Load failed", err)
        window.alert("Could not load this file. It is damaged or not a saved canvas. Your board has not changed.")
      }
    }
    input.click()
  }

  const handleExportPdf = async () => {
    const pages = editor.getPages()
    const pagesWithShapes = pages.map((page) => ({ page, shapeIds: [...editor.getPageShapeIds(page.id)] }))
    if (pagesWithShapes.every(({ shapeIds }) => shapeIds.length === 0)) return
    const originalPageId = editor.getCurrentPageId()
    try {
      const unreachableAssets = await getUnreachableImageAssets(pagesWithShapes)
      if (unreachableAssets.length > 0) {
        throw new Error(`Export blocked: image on page "${unreachableAssets[0].pageName}" is unreachable.`)
      }
      const pdf = new jsPDF({ unit: "pt", format: "a4" })
      let wrotePage = false
      for (const { page, shapeIds } of pagesWithShapes) {
        if (shapeIds.length === 0) continue
        editor.setCurrentPage(page.id)
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        const liveShapeIds = [...editor.getCurrentPageShapeIds()]
        if (liveShapeIds.length === 0) continue
        const { blob } = await Promise.race([
          editor.toImage(liveShapeIds, { format: "png", background: true, padding: 32 }),
          new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out`)), 12000)),
        ])
        const dataUrl = await blobToDataUrl(blob)
        const img = await loadImage(dataUrl)
        if (wrotePage) pdf.addPage("a4", "portrait")
        const pageW = pdf.internal.pageSize.getWidth()
        const pageH = pdf.internal.pageSize.getHeight()
        const headerY = 28, headerGap = 18
        const usableW = pageW - 48, usableH = pageH - 64 - headerGap
        const scale = Math.min(usableW / img.width, usableH / img.height)
        const drawW = img.width * scale, drawH = img.height * scale
        const x = (pageW - drawW) / 2, y = headerY + headerGap
        pdf.setFontSize(11); pdf.setTextColor(90, 90, 90)
        pdf.text(page.name || "Untitled page", 24, headerY)
        pdf.addImage(dataUrl, "PNG", x, y, drawW, drawH, undefined, "FAST")
        wrotePage = true
      }
      if (wrotePage) pdf.save("alpona-export.pdf")
    } catch (err) {
      console.error("[AlphaSurface] PDF export failed", err)
      window.alert(err instanceof Error ? err.message : "PDF export failed.")
    } finally {
      editor.setCurrentPage(originalPageId)
    }
  }

  return (
    <DefaultMainMenu>
      <TldrawUiMenuGroup id="alphasurface-ai-actions">
        <TldrawUiMenuItem id="alphasurface-explain" label="Explain my board" readonlyOk onSelect={() => explainBoard(editor)} />
        <TldrawUiMenuItem id="alphasurface-examples" label="Show examples" readonlyOk onSelect={() => setInkState({ welcomeOpen: true })} />
      </TldrawUiMenuGroup>
      <TldrawUiMenuGroup id="alphasurface-file-actions">
        <TldrawUiMenuItem id="alphasurface-save" label="Save canvas" readonlyOk onSelect={handleSave} />
        <TldrawUiMenuItem id="alphasurface-load" label="Load canvas" readonlyOk onSelect={handleLoad} />
        <TldrawUiMenuItem id="alphasurface-export-pdf" label="Export PDF" readonlyOk onSelect={handleExportPdf} />
      </TldrawUiMenuGroup>
      <DefaultMainMenuContent />
    </DefaultMainMenu>
  )
}
