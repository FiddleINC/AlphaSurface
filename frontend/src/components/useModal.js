import { useCallback } from "react"
import { useEditor } from "tldraw"

/**
 * Ref for a <dialog> over the board. showModal() keeps focus inside and the
 * board out of reach; closing gives focus back to the button that opened it,
 * or to the board when that button is gone.
 */
export function useModal() {
  const editor = useEditor()
  return useCallback((dialog) => {
    if (!dialog) return
    // tldraw hears keys on its container; Escape here must not change the drawing tool.
    const keepKeys = (e) => e.stopPropagation()
    dialog.addEventListener("keydown", keepKeys)
    dialog.showModal()
    return () => {
      dialog.removeEventListener("keydown", keepKeys)
      editor.focus()
      dialog.close() // the browser returns focus to the opener
    }
  }, [editor])
}
