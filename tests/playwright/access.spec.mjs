// The access stream (Emissary's /@guest/streams/access) redraws a locked article when its reader's access changes.
// The subscribe box in qwerty-article/view-subscribe.html opens it with the streams bundle, resume "false", and turns
// each change into view.html's refreshPage. server.mjs serves the stream as Emissary does, and /access is the box
// beside a stand-in for view.html's refreshPage listener, which counts each redraw.
import { test, expect } from "@playwright/test"

function newStream(testInfo) {
	return `a${testInfo.workerIndex}x${testInfo.repeatEachIndex}x${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

async function stats(request, id) {
	return (await request.get(`/streams/stats?id=${id}`)).json()
}

async function connected(request, id, count = 1) {
	await expect.poll(async () => (await stats(request, id)).live, { timeout: 10000 }).toBe(count)
}

function article(page) {
	return page.locator("#article")
}

test("a purchase redraws the locked article, once per change", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await page.goto(`/access?id=${id}`)
	await connected(request, id)
	await expect(article(page)).toHaveAttribute("data-count", "0")

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(article(page)).toHaveAttribute("data-count", "1")

	// The next change comes once the redraw has settled, as a second purchase would: htmx wires the redrawn
	// element's refreshPage trigger as the swap settles
	await expect(page.locator("#article.htmx-settling")).toHaveCount(0)
	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(article(page)).toHaveAttribute("data-count", "2")
})

test("a page reacts only to changes after it was drawn, and saves no offset", async ({ context, request }, testInfo) => {
	const id = newStream(testInfo)

	const first = await context.newPage()
	await first.goto(`/access?id=${id}`)
	await connected(request, id)
	await first.close()
	await connected(request, id, 0)

	// A purchase lands while no page is open; a page drawn afterwards already shows it, so it must not redraw
	await request.get(`/streams/append?id=${id}&count=1`)

	const second = await context.newPage()
	await second.goto(`/access?id=${id}`)
	await connected(request, id)
	await second.waitForTimeout(500)
	await expect(article(second)).toHaveAttribute("data-count", "0")

	// Every page started from "now", and nothing was saved for the access stream
	const { reads } = await stats(request, id)
	expect(reads.filter((read) => !read.includes("live=")).every((read) => read == "offset=now")).toBe(true)
	const saved = await second.evaluate(() => Object.keys(localStorage).filter((key) => key.includes("/@guest/streams/access")))
	expect(saved).toEqual([])
})

test("a reconnect carries on from where the page was, never from now", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)

	// The server closes each live connection quickly, as Emissary does every minute
	await request.get(`/streams/config?id=${id}&lifetime=300`)
	await page.goto(`/access?id=${id}`)
	await connected(request, id)

	await request.get(`/streams/append?id=${id}&count=1`)
	await expect(article(page)).toHaveAttribute("data-count", "1")

	// After the next reconnect, the page asks for what follows entry 1, so a change between connections is kept
	await expect.poll(async () => (await stats(request, id)).reads, { timeout: 10000 }).toContain("offset=00000000000000000001&live=sse")
})

test("a visitor the stream refuses is never retried", async ({ page, request }, testInfo) => {
	const id = newStream(testInfo)
	await request.get(`/streams/config?id=${id}&deny=1`)

	await page.goto(`/access?id=${id}`)
	await expect.poll(async () => (await stats(request, id)).reads.length).toBe(1)

	// Long enough for the client's first backoff (1 to 2 seconds) to have retried
	await page.waitForTimeout(3000)
	expect((await stats(request, id)).reads).toEqual(["offset=now"])
	expect((await stats(request, id)).live).toBe(0)
})
