// The streams bundle (qwerty-theme/streams) follows the durable notification stream for the Notifications badge
// in navigation-desktop.html: live entries refresh the badge, a page that missed entries catches up once from its
// saved offset, an offset that retention dropped starts over, the server's periodic reconnect never replays, and
// an Emissary without the stream falls back to its SSE route, a page can ask for one event on connecting
// (catchup), close its stream (disconnect), and a redirected read (an expired session) stops it. server.mjs
// serves the stream as Emissary does.
import { test, expect } from "@playwright/test"

// newStream names a stream that only this test uses
function newStream(testInfo) {
	return `s${testInfo.workerIndex}x${testInfo.repeatEachIndex}x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

// stats reads what the server saw for the stream
async function stats(request, id) {
	return (await request.get(`/streams/stats?id=${id}`)).json()
}

// badge is the refresh count the badge shows; each refresh replaces it with the server's count
function badge(page) {
	return page.locator("#nav-notifications-badge")
}

// events counts the event the page fires, from before any script runs
test.beforeEach(async ({ context }) => {
	await context.addInitScript(() => {
		window.__events = 0
		window.addEventListener("qwerty:notifications", () => { window.__events++ })
	})
})

const events = (page) => page.evaluate(() => window.__events)

// connected waits until the page follows the stream live
async function connected(request, id, count = 1) {
	await expect.poll(async () => (await stats(request, id)).live, { timeout: 10000 }).toBe(count)
}

test("a new entry refreshes the badge", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await page.goto(`/streams?id=${id}`)
	await connected(request, id)

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(badge(page)).toHaveAttribute("data-count", "1")

	await request.get(`/streams/append?id=${id}&count=2`)
	await expect(badge(page)).toHaveAttribute("data-count", "2")
})

test("a page opened after missing entries catches up once, from its saved offset", async ({ context, request }, testInfo) => {
	const id = newStream(testInfo)

	const first = await context.newPage()
	await first.goto(`/streams?id=${id}`)
	await connected(request, id)
	await first.close()
	await connected(request, id, 0)

	// Three entries arrive while no page is open
	await request.get(`/streams/append?id=${id}&count=3`)

	const second = await context.newPage()
	await second.goto(`/streams?id=${id}`)

	// One refresh for all three, then live from the newest offset
	await expect(badge(second)).toHaveAttribute("data-count", "1")
	await connected(request, id)

	const { reads } = await stats(request, id)
	expect(reads).toContain("offset=00000000000000000000")
	expect(reads).toContain("offset=00000000000000000003&live=sse")

	// Live entries still arrive afterwards
	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(badge(second)).toHaveAttribute("data-count", "2")
})

test("an offset that retention dropped starts over from the tail", async ({ context, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&retain=2`)

	const first = await context.newPage()
	await first.goto(`/streams?id=${id}`)
	await connected(request, id)
	await first.close()
	await connected(request, id, 0)

	// Five entries, of which the server keeps the last two: the saved offset is now gone
	await request.get(`/streams/append?id=${id}&count=5`)

	const second = await context.newPage()
	await second.goto(`/streams?id=${id}`)

	await expect(badge(second)).toHaveAttribute("data-count", "1")
	await connected(request, id)
	expect((await stats(request, id)).reads).toContain("offset=now")

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(badge(second)).toHaveAttribute("data-count", "2")
})

test("the server's periodic reconnect resumes at the newest offset and replays nothing", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&lifetime=400`)

	await page.goto(`/streams?id=${id}`)
	await connected(request, id)

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(badge(page)).toHaveAttribute("data-count", "1")

	// Wait for the server to end that connection and the page to reopen it from offset 1
	await expect.poll(async () => (await stats(request, id)).reads, { timeout: 10000 }).toContain("offset=00000000000000000001&live=sse")
	await connected(request, id)

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(badge(page)).toHaveAttribute("data-count", "2")

	// Several more reconnects later, nothing has been delivered twice
	await page.waitForTimeout(1500)
	await expect(badge(page)).toHaveAttribute("data-count", "2")
})

test("an Emissary without the stream falls back to its SSE route", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&legacy=1`)

	await page.goto(`/streams?id=${id}`)
	await expect.poll(async () => (await stats(request, id)).legacyLive, { timeout: 10000 }).toBe(1)

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(badge(page)).toHaveAttribute("data-count", "1")
})

test("a second account on the same browser does not resume from the first account's offset", async ({ context, request }, testInfo) => {
	const first = newStream(testInfo)
	const second = newStream(testInfo)

	// The first account reads three entries, so the browser saves its offset
	await request.get(`/streams/append?id=${first}&count=3`)
	const one = await context.newPage()
	await one.goto(`/streams?id=${first}&owner=account-a`)
	await connected(request, first)
	await one.close()
	await connected(request, first, 0)

	// The second account's stream is at the same URL, and empty
	const two = await context.newPage()
	await two.goto(`/streams?id=${second}&owner=account-b`)
	await connected(request, second)

	// It starts at its own tail: no offset borrowed from the first account, and no refresh
	const { reads } = await stats(request, second)
	expect(reads[0]).toContain("offset=now")
	expect(reads.join(" ")).not.toContain("offset=00000000000000000003")
	await expect(badge(two)).toHaveAttribute("data-count", "0")
})

test("without catchup, a connection with nothing missed fires nothing", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await page.goto(`/streams?id=${id}`)
	await connected(request, id)
	await page.waitForTimeout(300)
	expect(await events(page)).toBe(0)
})

test("catchup fires the event once when the stream first connects, and not again on reconnects", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	// The server ends each live connection after 300ms, so the page reconnects several times
	await request.get(`/streams/config?id=${id}&lifetime=300`)

	await page.goto(`/streams?id=${id}&catchup=1`)
	await connected(request, id)
	await expect.poll(() => events(page)).toBe(1)

	await expect.poll(async () => (await stats(request, id)).reads.filter((read) => read.endsWith("&live=sse")).length, { timeout: 10000 }).toBeGreaterThanOrEqual(4)
	expect(await events(page)).toBe(1)

	// Entries still arrive as events
	await request.get(`/streams/append?id=${id}&count=1`)
	await expect.poll(() => events(page)).toBe(2)
})

test("catchup does not fire twice when missed entries already fired the event", async ({ context, request }, testInfo) => {
	const id = newStream(testInfo)

	const first = await context.newPage()
	await first.goto(`/streams?id=${id}&catchup=1`)
	await connected(request, id)
	// Its own catch-up refreshed the badge once (the server counts every refresh)
	await expect(badge(first)).toHaveAttribute("data-count", "1")
	await first.close()
	await connected(request, id, 0)
	await request.get(`/streams/append?id=${id}&count=2`)

	const second = await context.newPage()
	await second.goto(`/streams?id=${id}&catchup=1`)
	// One refresh for the two missed entries, and no second one from the catch-up
	await expect(badge(second)).toHaveAttribute("data-count", "2")
	await connected(request, id)
	await second.waitForTimeout(300)
	await expect(badge(second)).toHaveAttribute("data-count", "2")
	expect(await second.evaluate(() => window.__events)).toBe(1)
})

test("disconnect closes the stream, and connecting again opens a new one that catches up", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await page.goto(`/streams?id=${id}&catchup=1`)
	await connected(request, id)
	await expect.poll(() => events(page)).toBe(1)

	await page.evaluate(() => window.qwertyStreams.disconnect("/@me/streams/notifications"))
	await connected(request, id, 0)
	expect(await page.evaluate(() => Object.keys(window.qwertyStreams.connections))).toEqual([])

	// Nothing listens now
	await request.get(`/streams/append?id=${id}&count=1`)
	await page.waitForTimeout(300)
	expect(await events(page)).toBe(1)

	await page.evaluate(() => window.qwertyStreams.connect(document))
	await connected(request, id)
	await expect.poll(() => events(page)).toBe(2)
})

test("disconnect while the first read is still on its way leaves nothing open", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	let release
	const gate = new Promise((resolve) => { release = resolve })
	await page.route("**/@me/streams/notifications*", async (route) => {
		await gate
		await route.continue().catch(() => {})
	})

	await page.goto(`/streams?id=${id}&catchup=1`)
	await page.evaluate(() => window.qwertyStreams.disconnect("/@me/streams/notifications"))
	release()

	await page.waitForTimeout(500)
	expect((await stats(request, id)).live).toBe(0)
	expect(await events(page)).toBe(0)
})

test("a redirected first read stops the stream for good, with no retries", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&redirect=1`)
	await page.clock.install()

	const asked = []
	page.on("request", (message) => { if (new URL(message.url()).pathname == "/@me/streams/notifications") asked.push(message.url()) })
	await page.goto(`/streams?id=${id}&catchup=1`)
	await expect.poll(() => asked.length).toBe(1)

	// A page that failed to read the sign-in page as JSON would retry after 0.5 to 1 second, and again, backing off
	await page.clock.runFor(120000)
	await page.waitForTimeout(300)
	expect(asked).toHaveLength(1)
	expect((await stats(request, id)).live).toBe(0)
	expect(await events(page)).toBe(0)
})

test("a first read that fails is retried with the same catch-up and saved offset", async ({ context, request }, testInfo) => {
	const id = newStream(testInfo)

	// A first visit saves an offset, then goes away while three entries arrive
	const first = await context.newPage()
	await first.goto(`/streams?id=${id}`)
	await connected(request, id)
	await first.close()
	await connected(request, id, 0)
	await request.get(`/streams/append?id=${id}&count=3`)

	// The next page's first read fails once. Its retry (0.5 to 1 second later) must still read from the saved offset
	await request.get(`/streams/config?id=${id}&failreads=1`)
	const second = await context.newPage()
	await second.goto(`/streams?id=${id}&catchup=1`)
	await connected(request, id)
	await expect(badge(second)).toHaveAttribute("data-count", "1")
	const reads = (await stats(request, id)).reads.filter((read) => !read.endsWith("&live=sse"))
	expect(reads.slice(-2)).toEqual(["offset=00000000000000000000", "offset=00000000000000000000"])
	expect(await events(second)).toBe(1)
})

test("a first read that fails still gets its catch-up when the retry works", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&failreads=1`)

	await page.goto(`/streams?id=${id}&catchup=1`)
	await connected(request, id)
	await expect.poll(() => events(page)).toBe(1)
})

test("a fallback connection that reopens fires the catch-up again", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&legacy=1`)

	await page.goto(`/streams?id=${id}&catchup=1`)
	await expect.poll(async () => (await stats(request, id)).legacyLive, { timeout: 10000 }).toBe(1)
	await expect.poll(() => events(page)).toBe(1)

	// The server drops the connection and the browser reconnects it on its own
	await request.get(`/streams/config?id=${id}&dropLegacy=1`)
	await expect.poll(() => events(page), { timeout: 15000 }).toBe(2)
})

// The browser closes a plain EventSource for good when the server refuses it (Emissary answers 429 with
// Retry-After: 15, which EventSource cannot read). The fallback reopens it after a backoff of at least 15 seconds.
// These tests use a fake page clock so that the wait does not have to be sat through.

// refusedFallback opens the page on an Emissary without the stream whose fallback refuses its first `count` opens
async function refusedFallback(page, request, id, count = 1) {
	await request.get(`/streams/config?id=${id}&legacy=1&refuselegacy=${count}`)
	await page.clock.install()
	await page.goto(`/streams?id=${id}`)
	await expect.poll(async () => (await stats(request, id)).legacyOpens, { timeout: 10000 }).toBe(1)
}

const legacyOpens = async (request, id) => (await stats(request, id)).legacyOpens

test("a refused fallback connection is reopened after a backoff of at least 15 seconds", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await refusedFallback(page, request, id)

	await page.clock.fastForward(14000)
	await page.waitForTimeout(300)
	expect(await legacyOpens(request, id)).toBe(1)

	await page.clock.fastForward(6000)
	await expect.poll(async () => (await stats(request, id)).legacyLive, { timeout: 10000 }).toBe(1)
	expect(await legacyOpens(request, id)).toBe(2)

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect.poll(() => events(page)).toBe(1)
})

test("the fallback backs off further while it keeps being refused", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await refusedFallback(page, request, id, 2)

	await page.clock.fastForward(20000)
	await expect.poll(() => legacyOpens(request, id), { timeout: 10000 }).toBe(2)

	// The second wait is 30 seconds or more
	await page.clock.fastForward(25000)
	await page.waitForTimeout(300)
	expect(await legacyOpens(request, id)).toBe(2)

	await page.clock.fastForward(15000)
	await expect.poll(async () => (await stats(request, id)).legacyLive, { timeout: 10000 }).toBe(1)
})

test("a page shown again while the fallback waits does not stack a second connection", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await refusedFallback(page, request, id)

	for (let index = 0; index < 3; index++) {
		await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
	}
	await page.waitForTimeout(300)
	expect(await legacyOpens(request, id)).toBe(1)

	await page.clock.fastForward(20000)
	await expect.poll(async () => (await stats(request, id)).legacyLive, { timeout: 10000 }).toBe(1)
	await page.clock.fastForward(60000)
	await page.waitForTimeout(500)
	const seen = await stats(request, id)
	expect(seen.legacyOpens).toBe(2)
	expect(seen.legacyLive).toBe(1)
})

test("a fallback connection that opens again starts its backoff over", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await refusedFallback(page, request, id)
	await page.clock.fastForward(20000)
	await expect.poll(async () => (await stats(request, id)).legacyLive, { timeout: 10000 }).toBe(1)

	// Refused again after a success: the wait is the first one (under 19 seconds), not the second (30 or more)
	await request.get(`/streams/config?id=${id}&refuselegacy=1&dropLegacy=1`)
	await expect.poll(() => legacyOpens(request, id), { timeout: 15000 }).toBe(3)
	await expect.poll(async () => (await stats(request, id)).legacyLive).toBe(0)
	await page.clock.fastForward(20000)
	await expect.poll(async () => (await stats(request, id)).legacyLive, { timeout: 10000 }).toBe(1)
})

test("a disconnect stops the fallback's retry", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await refusedFallback(page, request, id)
	await page.evaluate(() => window.qwertyStreams.disconnect("/@me/streams/notifications"))

	await page.clock.fastForward(120000)
	await page.waitForTimeout(500)
	const seen = await stats(request, id)
	expect(seen.legacyOpens).toBe(1)
	expect(seen.legacyLive).toBe(0)
})

test("a fallback retry that finds the session expired stops for good", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await refusedFallback(page, request, id)
	await request.get(`/streams/config?id=${id}&redirect=1`)

	await page.clock.fastForward(20000)
	await page.waitForTimeout(500)
	await page.clock.fastForward(120000)
	await page.waitForTimeout(500)
	expect(await legacyOpens(request, id)).toBe(1)
})

test("a disconnect during a read that finds no stream opens no fallback", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&legacy=1`)
	let release
	const gate = new Promise((resolve) => { release = resolve })
	await page.route("**/@me/streams/notifications*", async (route) => {
		await gate
		await route.continue().catch(() => {})
	})

	await page.goto(`/streams?id=${id}&catchup=1`)
	await page.evaluate(() => window.qwertyStreams.disconnect("/@me/streams/notifications"))
	release()

	await page.waitForTimeout(500)
	expect((await stats(request, id)).legacyLive).toBe(0)
	expect(await events(page)).toBe(0)
})

test("a read made on another page hides this page's badge", async ({ context, request }, testInfo) => {
	const id = newStream(testInfo)

	const first = await context.newPage()
	await first.goto(`/streams?id=${id}`)
	await connected(request, id)

	// Something else makes the badge draw once, so it starts out showing
	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(badge(first)).toHaveAttribute("data-count", "1")
	await expect(badge(first)).not.toHaveClass(/hide/)

	// A second page reads everything; the stream announces it and the first page redraws
	const second = await context.newPage()
	await second.goto(`/streams?id=${id}`)
	await connected(request, id, 2)
	await second.evaluate(() => fetch("/streams/read"))

	await expect(badge(first)).toHaveClass(/hide/)
	expect((await stats(request, id)).unread).toBe(0)
})

test("deleting an unread row announces it, and changes that clear nothing announce nothing", async ({ context, request }, testInfo) => {
	const id = newStream(testInfo)

	const first = await context.newPage()
	await first.goto(`/streams?id=${id}`)
	await connected(request, id)

	const second = await context.newPage()
	await second.goto(`/streams?id=${id}`)
	await connected(request, id, 2)

	// One of two unread rows is deleted: the stream announces it and both pages redraw their badge, still showing.
	// The server counts every refresh of the stream, and the two pages ask at once, so which of them is drawn with
	// 1 and which with 2 is not fixed. What is fixed is that each page asked exactly once.
	await second.evaluate(() => fetch("/streams/delete?unread=1"))
	await expect.poll(async () => (await stats(request, id)).badge).toBe(2)
	await expect(badge(first)).toHaveAttribute("data-count", /^[12]$/)
	await expect(badge(first)).not.toHaveClass(/hide/)
	expect((await stats(request, id)).seq).toBe(1)

	// Deleting a row that was already read changes no count, so nothing is announced
	await second.evaluate(() => fetch("/streams/delete?unread=0"))

	// Reading the last unread row announces once; reading again, or deleting an unread row that is not there, does not
	await second.evaluate(() => fetch("/streams/read"))
	await expect(badge(first)).toHaveClass(/hide/)
	await second.evaluate(() => fetch("/streams/read"))
	await second.evaluate(() => fetch("/streams/delete?unread=1"))
	expect((await stats(request, id)).seq).toBe(2)
})
