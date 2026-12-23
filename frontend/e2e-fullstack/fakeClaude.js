// ── Stand-in for the Claude API ───────────────────────────────────────────────
// Answers the two requests the full-stack tests cause: reading handwriting, and
// an "Ask AI" turn that writes on the board. Anything it doesn't expect gets a
// 400, which fails the test. Run: node fakeClaude.js <port>

import { createServer } from 'node:http'

const READING = {
  elements: [{ kind: 'text', text: 'hello world', box: [0, 0, 1000, 1000] }],
  transcript: 'hello world', summary: 'A greeting', intent: 'note', asks_ai: false,
}

function answer({ messages, output_config: output, tools = [] }) {
  const { content } = messages.at(-1)
  if (content.some(b => b.type === 'tool_result' && !b.is_error)) return [{ type: 'text', text: "It's 96." }]

  // Every other request shows Claude a PNG of the board.
  const image = content.find(b => b.type === 'image')?.source.data ?? ''
  if (Buffer.from(image, 'base64').subarray(1, 4).toString() !== 'PNG') return null
  if (output?.format) return [{ type: 'text', text: JSON.stringify(READING) }]

  const { text } = content.find(b => b.type === 'text')
  const board = JSON.parse(text.match(/^Board: (.*)$/m)?.[1] ?? '{}')
  const problem = board.shapes?.find(s => s.text === '12 × 8 =')
  if (!problem || !tools.some(t => t.name === 'ink_write')) return null
  return [{ type: 'tool_use', id: 'toolu_1', name: 'ink_write', input: { text: '96', near: problem.id } }]
}

createServer(async (req, res) => {
  if (req.method === 'GET') return res.end('ok') // Playwright waits for this
  let body = ''
  for await (const chunk of req) body += chunk
  const content = req.url.startsWith('/v1/messages') ? answer(JSON.parse(body)) : null
  res.writeHead(content ? 200 : 400, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(content
    ? {
        id: 'msg_1', type: 'message', role: 'assistant', model: 'stand-in', content,
        stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }
    : { type: 'error', error: { type: 'invalid_request_error', message: 'unexpected request' } }))
}).listen(Number(process.argv[2]), '127.0.0.1')
