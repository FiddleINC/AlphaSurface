// ── StatusPill ────────────────────────────────────────────────────────────────
// Status bar in the top right corner: what the AI is doing, plus voice. With
// voice off the mic button starts it; while it runs, mic and sound can be muted.
// Styles are in theme.css.

import { Mic, MicOff, PenLine, Volume2, VolumeX, WifiOff } from "lucide-react"

const STATUS = {
  idle:         { label: "Active" },
  listening:    { label: "Listening", busy: true },
  thinking:     { label: "Thinking…", busy: true },
  speaking:     { label: "Speaking",  busy: true },
  disconnected: { label: "Offline",   offline: true },
}

export function StatusPill({ aiStatus, voiceState, muted, speakerMuted, onStartVoice, onToggleMute, onToggleSpeaker }) {
  const voiceOn = voiceState !== "off" && voiceState !== "connecting"
  const status = aiStatus === "idle" && voiceState === "listening" && !muted
    ? STATUS.listening
    : STATUS[aiStatus] ?? STATUS.disconnected
  // Also the buttons' names, because phones show only the icons.
  const mic = muted ? "Mic off" : "Mic on"
  const sound = speakerMuted ? "Sound off" : "Sound on"
  const StatusIcon = status.offline ? WifiOff : PenLine

  return (
    <div className="status-bar" role="group" aria-label="AI status and voice">
      <span className={`state${status.busy ? " busy" : ""}${status.offline ? " offline" : ""}`}>
        <StatusIcon size={20} />
        {status.label}
      </span>
      {voiceOn ? (
        <>
          <button type="button" aria-label={mic} onClick={onToggleMute}>
            {muted ? <MicOff size={20} /> : <Mic size={20} />}
            <span className="word">{mic}</span>
          </button>
          <button type="button" aria-label={sound} onClick={onToggleSpeaker}>
            {speakerMuted ? <VolumeX size={20} /> : <Volume2 size={20} />}
            <span className="word">{sound}</span>
          </button>
        </>
      ) : (
        <button type="button" disabled={voiceState === "connecting"} onClick={onStartVoice}>
          <MicOff size={20} />
          {voiceState === "connecting" ? "Starting…" : "Start voice"}
        </button>
      )}
    </div>
  )
}
