import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"

const base = process.env.BASE_URL || "http://127.0.0.1:8080"
const auth = "Basic " + Buffer.from("preview:" + process.env.PREVIEW_PASSWORD).toString("base64")
const id = "preview-" + randomUUID()
const controller = new AbortController()
const deadline = setTimeout(() => controller.abort(), 15000)
const call = (path, headers = {}) => fetch(base + path, { headers: { Authorization: auth, ...headers }, signal: controller.signal })
let reader
try {
  const path = "/@me/streams/notifications?offset=now&live=sse"
  const denied = await fetch(base + path, { signal: controller.signal })
  assert.equal(denied.status, 401)
  await denied.body.cancel()
  const res = await call(path, { Cookie: "stream=" + id })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /^text\/event-stream/)
  reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  async function until(pattern) {
    while (!pattern.test(buffer)) {
      const { value, done } = await reader.read()
      assert.equal(done, false, "stream closed before expected event")
      buffer += decoder.decode(value, { stream: true })
      assert.ok(buffer.length < 65536, "unexpected stream size")
    }
  }
  await until(/event: control\ndata: .*\n\n/)
  const appended = await call("/streams/append?id=" + id + "&count=1")
  assert.equal(appended.status, 204)
  await until(/event: data\ndata: .*\n\n/)
  console.log("SSE control and live data received without closing the stream")
} finally {
  controller.abort()
  await reader?.cancel().catch(() => {})
  clearTimeout(deadline)
}
