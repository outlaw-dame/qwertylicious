// The streams bundle (qwerty-theme/streams) follows the durable notification stream for the Notifications badge
// in navigation-desktop.html: live entries refresh the badge, a page that missed entries catches up once from its
// saved offset, an offset that retention dropped starts over, the server's periodic reconnect never replays, and
// an Emissary without the stream falls back to its SSE route. server.mjs serves the stream as Emissary does.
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
