// The conversation view: a list beside one open thread, drawn by qwerty-conversations' real views (see conversations.mjs).
// It checks the look of a thread (own messages right in the accent color, others left in gray, runs, tails, day headings),
// the poll, edit, and reply flows through htmx, the keyboard, the phone layout, and that nothing a message or a name
// contains runs as markup.
import { test, expect } from "@playwright/test"
import { rgba } from "./helpers.mjs"

test.beforeEach(async ({ page }, testInfo) => {
	await page.context().addCookies([{ name: "conv", value: testInfo.testId, url: "http://127.0.0.1:8777" }])
})

const open = (page, thread) => page.goto(thread ? `/@me/conversations?thread=${thread}` : "/@me/conversations")
const bubble = (page, token) => page.locator(`#msg-${token}`)
const log = async (page) => (await page.request.get("/conversations/log")).json()

// contrast is the WCAG contrast ratio of two [r, g, b] colors
function contrast(a, b) {
	const channel = (value) => {
		const unit = value / 255
		return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4
	}
	const lightness = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
	const [high, low] = [lightness(a), lightness(b)].sort((x, y) => y - x)
	return (high + 0.05) / (low + 0.05)
}

async function radius(locator, corner) {
	return locator.evaluate((element, corner) => getComputedStyle(element).getPropertyValue(corner), corner)
}

test.describe("Conversation thread", () => {

	test("draws your messages on the right and everyone else's on the left", async ({ page }) => {
		await open(page, "c_bob")
		const mine = await bubble(page, "m_b3").locator(".msg-bubble").boundingBox()
		const theirs = await bubble(page, "r_b1").locator(".msg-bubble").boundingBox()
		const list = await page.locator("#messages").boundingBox()

		// Yours ends at the right edge of the thread, theirs starts at the left, and neither crosses the middle by more than the bubble's width cap
		expect(mine.x + mine.width).toBeGreaterThan(list.x + list.width - 40)
		expect(theirs.x).toBeLessThan(list.x + 80)
		expect(mine.x).toBeGreaterThan(theirs.x)
	})

	test("paints your bubbles in the accent and theirs in gray, with text that reads on both", async ({ page }) => {
		await open(page, "c_bob")
		const own = bubble(page, "m_b3").locator(".msg-bubble")
		const other = bubble(page, "r_b1").locator(".msg-bubble")

		const ownBackground = await rgba(own)
		const ownColor = await rgba(own, "color")
		const otherBackground = await rgba(other)
		const otherColor = await rgba(other, "color")
		expect(ownBackground).not.toEqual(otherBackground)

		// WCAG AA for body text, in whichever scheme this project runs
		expect(contrast(ownColor, ownBackground)).toBeGreaterThanOrEqual(4.5)
		expect(contrast(otherColor, otherBackground)).toBeGreaterThanOrEqual(4.5)
	})

	// Every project in playwright.config.mjs runs this file, so these hold in light and dark, in both engines
	test("keeps muted text, the spoiler label, the unread dot and the focus ring readable on the page background", async ({ page }) => {
		// The dot first: opening Bob's thread reads it
		await open(page)
		const pane = await rgba(page.locator(".conversations"))
		expect(pane[3]).toBe(1)
		const dot = await rgba(page.locator(".conv-unread").first())
		expect(contrast(dot, pane)).toBeGreaterThanOrEqual(3)

		await open(page, "c_bob")

		// Text: AA
		const meta = await rgba(page.locator(".msg-meta").first(), "color")
		expect(contrast(meta, pane)).toBeGreaterThanOrEqual(4.5)
		const snippet = await rgba(page.locator(".conv-item-snippet").first(), "color")
		expect(contrast(snippet, pane)).toBeGreaterThanOrEqual(4.5)
		const spoiler = bubble(page, "r_b5").locator(".msg-spoiler summary")
		const spoilerBubble = await rgba(bubble(page, "r_b5").locator(".msg-bubble"))
		expect(contrast(await rgba(spoiler, "color"), spoilerBubble)).toBeGreaterThanOrEqual(4.5)

		// The focus ring is 3:1 against the page
		await page.locator(".conv-item").first().focus()
		await page.keyboard.press("Shift+Tab")
		await page.keyboard.press("Tab")
		const ring = await page.locator(".conv-item").first().evaluate((element) => {
			const style = getComputedStyle(element)
			return { color: style.outlineColor, width: style.outlineWidth, style: style.outlineStyle }
		})
		expect(ring.style).toBe("solid")
		expect(parseFloat(ring.width)).toBeGreaterThanOrEqual(2)
		const ringColor = await page.locator(".conv-item").first().evaluate((element) => {
			const canvas = document.createElement("canvas")
			canvas.width = canvas.height = 1
			const context = canvas.getContext("2d")
			context.fillStyle = getComputedStyle(element).outlineColor
			context.fillRect(0, 0, 1, 1)
			return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3))
		})
		expect(contrast(ringColor, pane)).toBeGreaterThanOrEqual(3)
	})

	test("groups a run by sender, with a tail and a picture only on its last bubble", async ({ page }) => {
		await open(page, "c_bob")

		// Bob's first two messages are one run: the first has no tail or picture, the second has both
		const first = bubble(page, "r_b1")
		const second = bubble(page, "r_b2")
		await expect(first).toHaveClass(/msg-first/)
		await expect(first).not.toHaveClass(/msg-last/)
		await expect(second).toHaveClass(/msg-last/)
		await expect(second).not.toHaveClass(/msg-first/)
		await expect(first.locator(".conv-avatar")).toHaveCount(0)
		await expect(second.locator(".conv-avatar")).toHaveCount(1)

		expect(await radius(first.locator(".msg-bubble"), "border-bottom-left-radius")).toBe("18px")
		expect(await radius(second.locator(".msg-bubble"), "border-bottom-left-radius")).toBe("4px")

		// The same for your own run, with the tail on the right
		expect(await radius(bubble(page, "m_b3").locator(".msg-bubble"), "border-bottom-right-radius")).toBe("18px")
		expect(await radius(bubble(page, "m_b4").locator(".msg-bubble"), "border-bottom-right-radius")).toBe("4px")

		// A bubble that is not last sits closer to the next than the last one does to what follows it
		const one = await first.boundingBox()
		const two = await second.boundingBox()
		expect(two.y - (one.y + one.height)).toBeLessThan(6)
	})

	test("starts a new run when the day changes", async ({ page }) => {
		await open(page, "c_bob")
		await expect(page.locator(".msg-day")).toHaveText([/Wednesday, July 1, 2026/, /Thursday, July 2, 2026/])

		// Bob's message on the 2nd is his own run, not a continuation of the one before the heading
		await expect(bubble(page, "r_b5")).toHaveClass(/msg-first/)
	})

	test("names the sender above a run in a group, and not in a conversation with one person", async ({ page }) => {
		await open(page, "g_trip")
		await expect(page.locator(".msg-sender")).toHaveText(["Bob Archer", "Cara Lin"])
		await expect(bubble(page, "r_g1").locator(".msg-sender")).toHaveCount(1)
		await expect(bubble(page, "r_g2").locator(".msg-sender")).toHaveCount(0)
		await expect(bubble(page, "m_g4").locator(".msg-sender")).toHaveCount(0)

		await open(page, "c_bob")
		await expect(page.locator(".msg-sender")).toHaveCount(0)
	})

	test("says Edited, with when, on an edited message only", async ({ page }) => {
		await open(page, "c_bob")
		await expect(page.locator(".msg-edited")).toHaveCount(1)
		const label = bubble(page, "m_b4").locator(".msg-edited time")
		await expect(label).toContainText("Edited")
		await expect(label).toHaveAttribute("title", "Edited July 1, 2026 6:10 PM")
	})

	test("hides spoiler text behind a disclosure that opens with the keyboard", async ({ page }) => {
		await open(page, "c_bob")
		const spoiler = bubble(page, "r_b5").locator(".msg-spoiler")
		await expect(spoiler.locator("summary")).toHaveText("Dinner spoiler")
		await expect(spoiler.locator(".msg-text")).toBeHidden()

		await spoiler.locator("summary").focus()
		await page.keyboard.press("Enter")
		await expect(spoiler.locator(".msg-text")).toBeVisible()
		await expect(spoiler.locator(".msg-text strong")).toHaveText("pasta")
	})

	test("scrolls a long thread to its newest message", async ({ page }) => {
		await page.setViewportSize({ width: 900, height: 320 })
		await open(page, "c_bob")

		const messages = page.locator("#messages")
		await expect(messages).toHaveAttribute("role", "log")
		await expect.poll(() => messages.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2)
		expect(await messages.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
	})

	test("tells a screen reader who wrote each message", async ({ page }) => {
		await open(page, "g_trip")
		await expect(bubble(page, "r_g3").locator(".hide-visual").first()).toHaveText("Cara Lin:")
		await expect(bubble(page, "m_g4").locator(".hide-visual").first()).toHaveText("You:")
	})
})

test.describe("Conversation list", () => {

	test("lists conversations newest first with a snippet, and marks unread ones", async ({ page }) => {
		await open(page)
		const rows = page.locator(".conv-item")
		await expect(rows).toHaveCount(4)
		await expect(rows.first().locator(".conv-item-title")).toHaveText("<img src=x onerror=\"window.__xss=1\">")
		await expect(rows.nth(1).locator(".conv-item-snippet")).toHaveText("Toppings?")
		await expect(rows.nth(2).locator(".conv-item-title")).toHaveText("Bob Archer, Cara Lin")
		await expect(rows.nth(2).locator(".conv-item-snippet")).toHaveText("You: Save me a seat")
		await expect(rows.nth(3).locator(".conv-item-snippet")).toHaveText("Dinner plans")

		// Only Bob's one conversation with something unread has the dot, and it is named for a screen reader
		await expect(page.getByRole("img", { name: "Unread messages" })).toHaveCount(1)
		await expect(page.locator(".conv-item", { hasText: "Dinner" }).getByRole("img", { name: "Unread messages" })).toHaveCount(1)
	})

	test("reads a thread when it opens, once, and drops its dot", async ({ page }) => {
		await open(page, "c_bob")
		await expect.poll(async () => (await log(page)).reads).toEqual(["c_bob"])
		await expect(page.locator(".conv-item[aria-current='page']")).toHaveCount(1)
		await expect(page.getByRole("img", { name: "Unread messages" })).toHaveCount(0)

		// A thread with nothing unread posts nothing
		await open(page, "g_trip")
		await page.waitForTimeout(300)
		expect((await log(page)).reads).toEqual(["c_bob"])
	})

	test("answers a thread that is not there the way it answers one that is not yours", async ({ page }) => {
		await open(page, "c_nobody")
		await expect(page.getByText("That conversation is not available.")).toBeVisible()
		await expect(page.locator(".msg")).toHaveCount(0)
		await expect(page.locator(".conv-reply")).toHaveCount(0)
	})

	test("shows two panes on a wide screen and one at a time on a phone", async ({ page }) => {
		await page.setViewportSize({ width: 1000, height: 700 })
		await open(page, "c_bob")
		const list = await page.locator(".conv-list-pane").boundingBox()
		const thread = await page.locator(".conv-thread-pane").boundingBox()
		expect(list.width).toBeGreaterThan(200)
		expect(thread.x).toBeGreaterThanOrEqual(list.x + list.width - 1)
		await expect(page.locator(".conv-back")).toBeHidden()

		// On a phone the list is the page until a thread opens, and the thread has a way back
		await page.setViewportSize({ width: 390, height: 700 })
		await expect(page.locator(".conv-list-pane")).toBeHidden()
		await expect(page.locator(".conv-thread-pane")).toBeVisible()
		await expect(page.locator(".conv-back")).toBeVisible()

		// The theme draws its phone layout below 640px, so the view switches at the same width
		await page.setViewportSize({ width: 640, height: 700 })
		await expect(page.locator(".conv-list-pane")).toBeVisible()
		await expect(page.locator(".conv-thread-pane")).toBeVisible()
		await page.setViewportSize({ width: 639, height: 700 })
		await expect(page.locator(".conv-list-pane")).toBeHidden()

		await page.setViewportSize({ width: 390, height: 700 })
		await open(page)
		await expect(page.locator(".conv-list-pane")).toBeVisible()
		await expect(page.locator(".conv-thread-pane")).toBeHidden()
		const phone = await page.locator(".conv-list-pane").boundingBox()
		expect(phone.width).toBeLessThanOrEqual(390)
	})

	test("gives every control a 44px touch target", async ({ page }) => {
		await open(page, "c_bob")
		for (const control of [page.locator(".conv-item").first(), page.locator(".msg-edit-toggle").first(), page.locator(".conv-send"), page.locator(".conv-back")]) {
			if (await control.isVisible()) {
				const box = await control.boundingBox()
				expect(box.height).toBeGreaterThanOrEqual(44)
			}
		}
		await page.setViewportSize({ width: 390, height: 700 })
		const back = await page.locator(".conv-back").boundingBox()
		expect(back.width).toBeGreaterThanOrEqual(44)
		expect(back.height).toBeGreaterThanOrEqual(44)
	})

	test("fades a new message in only when motion is welcome", async ({ page }) => {
		await open(page, "c_bob")
		const duration = () => page.locator(".msg").first().evaluate((element) => getComputedStyle(element).transitionDuration)

		await page.emulateMedia({ reducedMotion: "no-preference" })
		expect(await duration()).not.toBe("0s")
		await page.emulateMedia({ reducedMotion: "reduce" })
		expect(await duration()).toBe("0s")
	})
})

test.describe("Polls in a thread", () => {

	test("draws a ballot where the viewer can vote, and results where they cannot", async ({ page }) => {
		await open(page, "c_poll")

		// A single-choice ballot with radios, and a multiple-choice one with checkboxes
		const ballot = bubble(page, "r_p1")
		await expect(ballot.getByRole("radio")).toHaveCount(3)
		await expect(ballot.locator(".poll-legend")).toHaveText("Choose one")
		await expect(bubble(page, "r_p4").getByRole("checkbox")).toHaveCount(3)
		await expect(bubble(page, "r_p4").locator(".poll-legend")).toHaveText("Choose one or more")

		// A closed poll the viewer voted in: results, their choice marked, and a Closed label
		const closed = bubble(page, "r_p2")
		await expect(closed.getByRole("radio")).toHaveCount(0)
		await expect(closed.locator("progress")).toHaveCount(2)
		await expect(closed.locator(".poll-chosen .hide-visual")).toHaveText("(your vote)")
		await expect(closed.locator(".poll-meta")).toContainText("Closed")
		await expect(closed.locator(".poll-meta")).toContainText("4 people")
		await expect(closed.locator(".poll-voted")).toHaveText("You voted")

		// Your own poll: results with the totals, and no "You voted"
		const own = bubble(page, "m_p3")
		await expect(own.getByRole("radio")).toHaveCount(0)
		await expect(own.locator(".poll-percent").first()).toHaveText("100%")
		await expect(own.locator(".poll-voted")).toHaveCount(0)
		await expect(own.locator(".poll-meta")).toContainText("1 person")
		await expect(own.locator(".poll-meta")).toContainText("Ends")
	})

	test("votes in place, swapping that bubble and nothing else", async ({ page }) => {
		await open(page, "c_poll")
		const others = await page.locator(".msg").evaluateAll((items) => items.map((item) => item.id))
		const ballot = bubble(page, "r_p1")
		const before = await ballot.boundingBox()

		await ballot.locator(".poll-option", { hasText: "Coffee" }).click()
		await ballot.getByRole("button", { name: "Vote" }).click()
		await expect(ballot.locator(".poll-results")).toBeVisible()

		expect((await log(page)).votes).toEqual([{ message: "r_p1", choices: [1] }])
		await expect(ballot.locator(".poll-chosen .poll-result-title")).toContainText("Coffee")
		await expect(ballot.locator(".poll-meta")).toContainText("4 people")
		await expect(ballot.locator(".poll-voted")).toHaveText("You voted")

		// The list holds the same bubbles in the same order, and the voted one is not drawn twice
		expect(await page.locator(".msg").evaluateAll((items) => items.map((item) => item.id))).toEqual(others)
		expect((await ballot.boundingBox()).x).toBe(before.x)
	})

	test("takes several choices on a multiple-choice poll", async ({ page }) => {
		await open(page, "c_poll")
		const ballot = bubble(page, "r_p4")
		await ballot.locator(".poll-option", { hasText: "Cheese" }).click()
		await ballot.locator(".poll-option", { hasText: "Basil" }).click()
		await ballot.getByRole("button", { name: "Vote" }).click()
		await expect(ballot.locator(".poll-results")).toBeVisible()
		expect((await log(page)).votes).toEqual([{ message: "r_p4", choices: [0, 2] }])
	})

	test("shows a refused vote in the page's alert and keeps the ballot", async ({ page }) => {
		await open(page, "c_poll")
		const ballot = bubble(page, "r_p4")
		await ballot.getByRole("button", { name: "Vote" }).click()
		await expect(page.getByRole("alert")).toHaveText("Choose an option to vote")
		await expect(ballot.locator(".poll-ballot")).toBeVisible()
		expect((await log(page)).votes).toEqual([])
	})

	test("has no editor on a poll message, and no way to change its choices", async ({ page }) => {
		await open(page, "c_poll")
		await expect(bubble(page, "m_p3").locator(".msg-edit")).toHaveCount(0)
		await expect(bubble(page, "m_p3").getByRole("textbox")).toHaveCount(0)
	})

	test("uses the poll's own bars and ballot colors on a card inside the bubble", async ({ page }) => {
		await open(page, "c_poll")
		const card = await rgba(bubble(page, "r_p2").locator(".msg-poll"))
		const text = await rgba(bubble(page, "r_p2").locator(".poll-result-title").first(), "color")
		expect(contrast(text, card)).toBeGreaterThanOrEqual(4.5)
		const track = await rgba(bubble(page, "r_p2").locator("progress").first())
		expect(track).not.toEqual(card)
	})
})

test.describe("Editing a message", () => {

	test("offers Edit on your own text messages in a conversation and in a group, and on no one else's", async ({ page }) => {
		await open(page, "c_bob")
		await expect(page.locator(".msg-edit")).toHaveCount(2)
		await expect(bubble(page, "m_b3").locator(".msg-edit")).toHaveCount(1)
		await expect(bubble(page, "r_b1").locator(".msg-edit")).toHaveCount(0)

		await open(page, "g_trip")
		await expect(page.locator(".msg-edit")).toHaveCount(1)
		await expect(bubble(page, "m_g4").locator(".msg-edit")).toHaveCount(1)
	})

	test("opens an editor with the message in it and swaps the bubble when saved", async ({ page }) => {
		await open(page, "c_bob")
		const message = bubble(page, "m_b4")
		await message.locator(".msg-edit-toggle").click()

		const field = message.getByRole("textbox", { name: "Edit message" })
		await expect(field).toBeVisible()
		await expect(field).toBeFocused()
		await expect(field).toHaveValue("Let me know what time")

		await field.fill("Let me know when you are free")
		await message.getByLabel("Content warning (optional)").fill("Plans")
		await message.getByRole("button", { name: "Save" }).click()

		// The same bubble, with the new text behind its warning, still Edited, editor closed
		await expect(message.locator(".msg-spoiler summary")).toHaveText("Plans")
		await expect(message.locator(".msg-edited")).toHaveCount(1)
		await expect(message.locator(".msg-edit")).not.toHaveJSProperty("open", true)
		await message.locator(".msg-spoiler summary").click()
		await expect(message.locator(".msg-text")).toHaveText("Let me know when you are free")
		expect((await log(page)).edits).toEqual([{ message: "m_b4", text: "Let me know when you are free", spoiler: "Plans" }])
		await expect(page.locator(".msg")).toHaveCount(5)

		// It keeps its place in the run: still the last, still with its tail
		await expect(message).toHaveClass(/msg-last/)
	})

	test("marks a message Edited after its first edit", async ({ page }) => {
		await open(page, "c_bob")
		const message = bubble(page, "m_b3")
		await expect(message.locator(".msg-edited")).toHaveCount(0)
		await message.locator(".msg-edit-toggle").click()
		await message.getByRole("textbox", { name: "Edit message" }).fill("Yes, I will be there")
		await message.getByRole("button", { name: "Save" }).click()
		await expect(message.locator(".msg-edited")).toHaveCount(1)
		await expect(message.locator(".msg-text")).toHaveText("Yes, I will be there")
	})

	test("shows a refusal in an alert and leaves the message alone", async ({ page }) => {
		await open(page, "c_bob")
		const message = bubble(page, "m_b3")
		await message.locator(".msg-edit-toggle").click()
		await message.getByRole("textbox", { name: "Edit message" }).fill("   ")
		await message.getByRole("button", { name: "Save" }).click()

		await expect(page.getByRole("alert")).toHaveText("Write something to send")
		await expect(message.locator(".msg-text")).toHaveText("Yes, see you there")
		await expect(message.locator(".msg-edited")).toHaveCount(0)
	})

	test("works from the keyboard, and Cancel closes it without sending", async ({ page }) => {
		await open(page, "c_bob")
		const message = bubble(page, "m_b4")
		await message.locator(".msg-edit-toggle").focus()
		await page.keyboard.press("Enter")
		await expect(message.getByRole("textbox", { name: "Edit message" })).toBeFocused()

		await page.keyboard.press("Tab")
		await expect(message.getByLabel("Content warning (optional)")).toBeFocused()
		await page.keyboard.press("Tab")
		await expect(message.getByRole("button", { name: "Save" })).toBeFocused()
		await page.keyboard.press("Tab")
		await expect(message.getByRole("button", { name: "Cancel" })).toBeFocused()
		await page.keyboard.press("Enter")

		await expect(message.locator(".msg-edit")).not.toHaveJSProperty("open", true)
		expect((await log(page)).edits).toEqual([])
	})
})

test.describe("Replying", () => {

	test("sends from the reply box, appends the message, and clears the box", async ({ page }) => {
		await open(page, "g_trip")
		const before = await page.locator(".msg").count()
		await expect(bubble(page, "m_g4")).toHaveClass(/msg-last/)

		await page.getByRole("textbox", { name: "Message" }).fill("See you on the platform")
		await page.getByRole("button", { name: "Send" }).click()

		await expect(page.locator(".msg")).toHaveCount(before + 1)
		const sent = page.locator(".msg").last()
		await expect(sent.locator(".msg-text")).toHaveText("See you on the platform")
		await expect(sent).toHaveClass(/msg-mine/)
		await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("")
		expect((await log(page)).sends).toEqual([{ thread: "g_trip", text: "See you on the platform", spoiler: "" }])

		// The run grew: the message before it gives up its tail, and the new one has it
		await expect(bubble(page, "m_g4")).not.toHaveClass(/msg-last/)
		await expect(sent).toHaveClass(/msg-last/)
		expect(await radius(bubble(page, "m_g4").locator(".msg-bubble"), "border-bottom-right-radius")).toBe("18px")
		expect(await radius(sent.locator(".msg-bubble"), "border-bottom-right-radius")).toBe("4px")

		// It is scrolled into view, and its own Edit is there
		await expect(sent).toBeInViewport()
		await expect(sent.locator(".msg-edit")).toHaveCount(1)
	})

	test("sends with Ctrl+Enter, and not with Enter alone", async ({ page }) => {
		await open(page, "c_bob")
		const box = page.getByRole("textbox", { name: "Message" })
		await box.fill("First line")
		await box.press("Enter")
		await expect(box).toHaveValue("First line\n")
		expect((await log(page)).sends).toEqual([])

		await box.press("Control+Enter")
		await expect(page.locator(".msg").last().locator(".msg-text")).toHaveText("First line")
		expect((await log(page)).sends).toHaveLength(1)
	})

	test("starts a new day heading when the reply is on a new day", async ({ page }) => {
		await page.request.post("/conversations/clock", { form: { now: "2026-07-06T12:00:00Z" } })
		await open(page, "c_bob")
		await page.getByRole("textbox", { name: "Message" }).fill("Tomorrow then")
		await page.getByRole("button", { name: "Send" }).click()
		await expect(page.locator(".msg-day")).toHaveText([/July 1, 2026/, /July 2, 2026/, /July 6, 2026/])
	})

	test("shows a refusal in an alert and keeps what was typed", async ({ page }) => {
		await open(page, "c_bob")
		const box = page.getByRole("textbox", { name: "Message" })
		await box.fill("   ")
		await page.getByRole("button", { name: "Send" }).click()
		await expect(page.getByRole("alert")).toHaveText("Write something to send")
		await expect(box).toHaveValue("   ")
		await expect(page.locator(".msg")).toHaveCount(5)
	})

	test("has a labelled box that stops at 500 characters", async ({ page }) => {
		await open(page, "c_bob")
		const box = page.getByRole("textbox", { name: "Message" })
		await expect(box).toHaveAttribute("maxlength", "500")
		await expect(box).toHaveAttribute("required", "")
		await expect(page.getByRole("button", { name: "Send" })).toBeEnabled()
	})
})

test.describe("Sending and refreshing leave the page's own nodes alone", () => {

	// Watches the log the way a screen reader does: an added element is something to read, a removed one is not
	const watch = (page) => page.evaluate(() => {
		const log = document.getElementById("messages")
		window.__seen = { added: [], removed: [] }
		const note = (list, node) => node.nodeType === 1 && list.push(node.id || node.className)
		new MutationObserver((records) => {
			for (const record of records) {
				record.addedNodes.forEach((node) => note(window.__seen.added, node))
				record.removedNodes.forEach((node) => note(window.__seen.removed, node))
			}
		}).observe(log, { childList: true })
	})
	const seen = (page) => page.evaluate(() => window.__seen)
	const send = async (page, text) => {
		await page.getByRole("textbox", { name: "Message", exact: true }).fill(text)
		await page.getByRole("button", { name: "Send" }).click()
	}

	test("a send adds only the new message, and the one before it is the same node", async ({ page }) => {
		await open(page, "g_trip")
		await page.locator("#msg-m_g4").evaluate((element) => { element.dataset.same = "yes" })
		await watch(page)

		await send(page, "On the platform")
		await expect(page.locator(".msg-text").last()).toHaveText("On the platform")

		const after = await seen(page)
		expect(after.added).toHaveLength(1)
		expect(after.added[0]).toMatch(/^msg-m_new/)
		expect(after.removed).toEqual([])
		await expect(bubble(page, "m_g4")).toHaveAttribute("data-same", "yes")
		await expect(bubble(page, "m_g4")).not.toHaveClass(/htmx-added/)

		// It still gave up its tail, its time and picture (it is yours, so no picture) like the one that came before it
		await expect(bubble(page, "m_g4")).not.toHaveClass(/msg-last/)
		await expect(bubble(page, "m_g4").locator(".msg-meta")).toHaveCount(0)
		expect(await radius(bubble(page, "m_g4").locator(".msg-bubble"), "border-bottom-right-radius")).toBe("18px")
	})

	test("a send keeps the editor open on the message before it, with what was typed", async ({ page }) => {
		await open(page, "g_trip")
		const message = bubble(page, "m_g4")
		await message.locator(".msg-edit-toggle").click()
		const editor = message.getByRole("textbox", { name: "Edit message" })
		await editor.fill("Save me a seat by the window")

		await send(page, "Running late")
		await expect(page.locator(".msg-text").last()).toHaveText("Running late")

		await expect(message.locator(".msg-edit")).toHaveJSProperty("open", true)
		await expect(editor).toHaveValue("Save me a seat by the window")
		expect((await log(page)).edits).toEqual([])

		// And it can still be saved
		await message.getByRole("button", { name: "Save" }).click()
		await expect(message.locator(".msg-text")).toHaveText("Save me a seat by the window")
	})

	test("a refresh adds only what is new, takes the tail and the picture off the message before it, and keeps its open editor", async ({ page }) => {
		await page.clock.install()
		await open(page, "c_bob")
		await expect(bubble(page, "r_b5").locator(".conv-avatar")).toHaveCount(1)
		await expect(bubble(page, "r_b5").locator(".msg-meta")).toHaveCount(1)
		await bubble(page, "r_b5").evaluate((element) => { element.dataset.same = "yes" })
		await watch(page)

		await page.request.post("/conversations/inbound", { form: { thread: "c_bob", text: "Hello?" } })
		await page.clock.runFor(5000)
		await expect(page.locator(".msg-text").last()).toHaveText("Hello?")

		const after = await seen(page)
		expect(after.added).toHaveLength(1)
		expect(after.removed).toEqual([])
		await expect(bubble(page, "r_b5")).toHaveAttribute("data-same", "yes")
		await expect(bubble(page, "r_b5")).not.toHaveClass(/msg-last/)
		await expect(bubble(page, "r_b5").locator(".conv-avatar")).toHaveCount(0)
		await expect(bubble(page, "r_b5").locator(".msg-meta")).toHaveCount(0)
		await expect(page.locator(".msg").last().locator(".conv-avatar")).toHaveCount(1)
	})

	test("an edited message keeps its Edited line when it stops being last", async ({ page }) => {
		await open(page, "g_trip")
		const message = bubble(page, "m_g4")
		await message.locator(".msg-edit-toggle").click()
		await message.getByRole("textbox", { name: "Edit message" }).fill("Save me a window seat")
		await message.getByRole("button", { name: "Save" }).click()
		await expect(message.locator(".msg-edited")).toHaveCount(1)

		await send(page, "One more thing")
		await expect(page.locator(".msg-text").last()).toHaveText("One more thing")
		await expect(message).not.toHaveClass(/msg-last/)
		await expect(message.locator(".msg-edited")).toHaveCount(1)
	})

	test("a send that crosses a refresh across midnight leaves one heading, in the right place", async ({ page }) => {
		await page.clock.install()
		await page.request.post("/conversations/clock", { form: { now: "2026-07-06T12:00:00Z" } })
		await open(page, "c_bob")
		await page.request.post("/conversations/inbound", { form: { thread: "c_bob", text: "Crossed wires" } })

		// The refresh asks from before the send, as one already on its way when Send was pressed would
		await page.evaluate(() => { window.__stale = document.getElementById("conv-poll").outerHTML })
		await send(page, "Mine too")
		await expect(page.locator(".msg-text").last()).toHaveText("Mine too")
		await page.evaluate(() => { document.getElementById("conv-poll").outerHTML = window.__stale })
		await page.clock.runFor(6100)
		await expect.poll(async () => (await log(page)).refreshes.length).toBe(1)

		await expect(page.locator("#messages > .msg")).toHaveCount(7)
		await expect(page.locator(".msg-day")).toHaveText([/July 1, 2026/, /July 2, 2026/, /July 6, 2026/])
		const order = await page.locator("#messages > li").evaluateAll((items) => items.map((item) => item.className.includes("msg-day") ? "day" : item.id).slice(-4))
		expect(order).toEqual([expect.stringMatching(/^msg-r_b5$/), expect.stringMatching(/^msg-r_in/), "day", expect.stringMatching(/^msg-m_new/)])
	})

	test("focus returns to the Edit button after a save", async ({ page }) => {
		await open(page, "c_bob")
		const message = bubble(page, "m_b4")
		await message.locator(".msg-edit-toggle").click()
		await message.getByRole("textbox", { name: "Edit message" }).fill("Later then")
		await message.getByRole("button", { name: "Save" }).click()
		await expect(message.locator(".msg-text")).toHaveText("Later then")
		await expect(message.locator(".msg-edit-toggle")).toBeFocused()
	})

	test("focus stays in the editor when a save is refused", async ({ page }) => {
		await open(page, "c_bob")
		const message = bubble(page, "m_b4")
		await message.locator(".msg-edit-toggle").click()
		const editor = message.getByRole("textbox", { name: "Edit message" })
		await editor.fill("   ")
		await message.getByRole("button", { name: "Save" }).click()
		await expect(page.getByRole("alert")).toHaveText("Write something to send")
		await expect(message.locator(".msg-edit")).toHaveJSProperty("open", true)
		await expect(message.locator(".msg-edit-toggle")).not.toBeFocused()
	})
})

test.describe("A reply while a send is on its way", () => {

	test("cannot be typed over, so nothing typed during a send is lost, and the box is free again after", async ({ page }) => {
		await open(page, "c_bob")
		const box = page.getByRole("textbox", { name: "Message" })
		let release
		const held = new Promise((resolve) => { release = resolve })
		await page.route("**/@me/conversations/send*", async (route) => {
			await held
			await route.continue()
		})

		await box.fill("First")
		await page.getByRole("button", { name: "Send" }).click()
		await expect(box).toHaveAttribute("readonly", "")
		await box.press("X")
		await expect(box).toHaveValue("First")

		release()
		await expect(page.locator(".msg-text").last()).toHaveText("First")
		await expect(box).toHaveValue("")
		await expect(box).not.toHaveAttribute("readonly", "")
		await box.fill("Second")
		await expect(box).toHaveValue("Second")
	})

	test("is editable again, with its text, when the send is refused", async ({ page }) => {
		await open(page, "c_bob")
		const box = page.getByRole("textbox", { name: "Message" })
		await box.fill("   ")
		await page.getByRole("button", { name: "Send" }).click()
		await expect(page.getByRole("alert")).toHaveText("Write something to send")
		await expect(box).not.toHaveAttribute("readonly", "")
		await expect(box).toHaveValue("   ")
	})
})

test.describe("A signed-out session", () => {

	const expire = (page) => page.request.post("/conversations/expire", { form: { on: "true" } })

	test("does not draw the sign-in page into the log when a send is redirected there, and keeps what was typed", async ({ page }) => {
		await open(page, "c_bob")
		await expire(page)
		const count = await page.locator(".msg").count()
		await page.getByRole("textbox", { name: "Message" }).fill("Are you there")
		await page.getByRole("button", { name: "Send" }).click()

		await expect(page.getByRole("alert")).toContainText("signed out")
		await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("Are you there")
		await expect(page.locator(".msg")).toHaveCount(count)
		await expect(page.locator("#messages")).not.toContainText("Sign in")
	})

	test("stops polling and draws nothing into the log or the list when a refresh is redirected", async ({ page }) => {
		await page.clock.install()
		await open(page, "c_bob")
		const asked = []
		page.on("request", (request) => { if (request.url().includes("/@me/conversations/refresh")) { asked.push(request.url()) } })
		await expire(page)
		const count = await page.locator(".msg").count()
		const rows = await page.locator(".conv-item").count()

		await page.clock.runFor(5000)
		await expect.poll(() => asked.length).toBe(1)
		await expect(page.getByRole("alert")).toContainText("signed out")
		await page.clock.runFor(120000)
		await expect(page.locator(".msg")).toHaveCount(count)
		await expect(page.locator(".conv-item")).toHaveCount(rows)
		await expect(page.locator("h1", { hasText: "Sign in" })).toHaveCount(0)
		await expect(page.locator(".conversations")).not.toContainText("Your session ended")
		expect(asked).toHaveLength(1)
	})

	test("does not draw the sign-in page into the list pane", async ({ page }) => {
		await page.clock.install()
		await open(page)
		const asked = []
		page.on("request", (request) => { if (request.url().includes("/@me/conversations/list")) { asked.push(request.url()) } })
		await expire(page)
		const rows = await page.locator(".conv-item").count()
		await page.clock.runFor(30000)
		await expect.poll(() => asked.length).toBe(1)
		await expect(page.locator(".conv-item")).toHaveCount(rows)
		await expect(page.locator(".conv-list-pane")).not.toContainText("Your session ended")
		await page.clock.runFor(120000)
		expect(asked).toHaveLength(1)
	})
})

test.describe("Hostile content", () => {

	test("draws names, warnings, polls and message text as text, and runs nothing", async ({ page }) => {
		const dialogs = []
		page.on("dialog", (dialog) => { dialogs.push(dialog.message()); dialog.dismiss() })
		await open(page, "c_evil")
		await page.waitForTimeout(300)

		expect(await page.evaluate(() => window.__xss)).toBeUndefined()
		expect(dialogs).toEqual([])

		// No element came out of the payloads: the only images and scripts are none
		await expect(page.locator(".conversations img")).toHaveCount(0)
		await expect(page.locator(".conversations section script")).toHaveCount(0)
		await expect(page.locator(".conversations [onerror]")).toHaveCount(0)

		// Every one of them is on screen as the characters it holds
		const payload = `<img src=x onerror="window.__xss=1">`
		await expect(page.locator(".conv-title")).toHaveText(payload)
		await expect(page.locator(".conv-item-title").first()).toHaveText(payload)
		await expect(page.locator(".msg-spoiler summary")).toHaveText(payload)
		await expect(page.locator(".poll-option span")).toHaveText(payload)

		await page.locator(".msg-spoiler summary").click()
		await expect(page.locator(".msg-text").first()).toHaveText("<script>window.__xss=1</script>")
	})

	test("prefills the editor with a message that tries to close its own textarea", async ({ page }) => {
		await open(page, "c_evil")
		const message = bubble(page, "m_e2")
		await message.locator(".msg-edit-toggle").click()
		await expect(message.getByRole("textbox", { name: "Edit message" })).toHaveValue("</textarea><script>window.__xss=1</script>")
		await expect(message.locator("script")).toHaveCount(0)
		expect(await page.evaluate(() => window.__xss)).toBeUndefined()
	})

	test("keeps a message's trusted HTML as the markup the service sent", async ({ page }) => {
		await open(page, "c_bob")
		await bubble(page, "r_b5").locator("summary").click()
		await expect(bubble(page, "r_b5").locator(".msg-text strong")).toHaveText("pasta")
	})
})

test.describe("Live refresh", () => {

	// The page's timers run on a clock the test moves, so a wait of seconds takes no time
	test.beforeEach(async ({ page }) => {
		await page.clock.install()
	})

	const inbound = (page, thread, text) => page.request.post("/conversations/inbound", { form: { thread, text } })
	const outage = (page, down) => page.request.post("/conversations/outage", { form: { down: String(down) } })
	const refreshes = async (page) => (await log(page)).refreshes
	const tick = (page, ms) => page.clock.runFor(ms)

	// A visitor's tab is hidden or shown by the browser; the test says so the way the browser does
	const show = (page, hidden) => page.evaluate((hidden) => {
		Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden })
		document.dispatchEvent(new Event("visibilitychange"))
	}, hidden)

	test("adds a new message without reloading and keeps the run's tail on the last bubble", async ({ page }) => {
		await open(page, "c_bob")
		await page.evaluate(() => { window.__stays = true })
		await expect(bubble(page, "r_b5")).toHaveClass(/msg-last/)

		await inbound(page, "c_bob", "Are you there?")
		await tick(page, 5000)

		const arrived = page.locator(".msg").last()
		await expect(arrived.locator(".msg-text")).toHaveText("Are you there?")
		await expect(arrived).toHaveClass(/msg-last/)
		await expect(bubble(page, "r_b5")).not.toHaveClass(/msg-last/)
		expect(await page.evaluate(() => window.__stays)).toBe(true)

		// The message is read (the page's own read on opening is the first), and a later check finds nothing new instead of drawing it again
		await expect.poll(async () => (await log(page)).reads).toEqual(["c_bob", "c_bob"])
		const count = await page.locator(".msg").count()
		await tick(page, 6100)
		await expect.poll(async () => (await refreshes(page)).length).toBe(2)
		await expect(page.locator(".msg")).toHaveCount(count)
		expect((await refreshes(page))[1].cursor).not.toBe((await refreshes(page))[0].cursor)
	})

	test("draws several new messages in order", async ({ page }) => {
		await open(page, "g_trip")
		await inbound(page, "g_trip", "First")
		await inbound(page, "g_trip", "Second")
		await tick(page, 5000)
		await expect(page.locator(".msg-text").last()).toHaveText("Second")
		await expect(page.locator(".msg-text").nth(-2)).toHaveText("First")
		await expect(page.locator(".msg")).toHaveCount(6)
	})

	test("stops asking while the tab is hidden, and asks at once when it is shown", async ({ page }) => {
		await open(page, "c_bob")
		await show(page, true)
		await tick(page, 120000)
		expect(await refreshes(page)).toHaveLength(0)

		await inbound(page, "c_bob", "While you were away")
		await show(page, false)
		await expect(page.locator(".msg-text").last()).toHaveText("While you were away")
		expect(await refreshes(page)).toHaveLength(1)
	})

	test("backs off while the server fails, up to a cap, and goes back to the usual pace when it answers", async ({ page }) => {
		// Fix the jitter at its middle so each wait is exactly the doubling, and note every wait the page sets
		await page.addInitScript(() => {
			Math.random = () => 0.5
			window.__waits = []
			const set = window.setTimeout
			window.setTimeout = function (callback, wait, ...rest) {
				// The page works a wait out from a due time, so a few milliseconds of the page's own work come off it
				if (wait >= 1000) {
					window.__waits.push(Math.round(wait / 1000) * 1000)
				}
				return set.call(this, callback, wait, ...rest)
			}
		})
		await open(page, "c_bob")
		// The list keeps its own 30 second pace (the outage is the thread's only), so every other wait is the thread's
		const waits = async () => (await page.evaluate(() => window.__waits)).filter((wait) => wait != 30000)

		// Step the clock one wait at a time and let each answer land before the next, so every wait is the one the
		// page set after the failure before it: twice as long each time, then held at five minutes
		await outage(page, true)
		const expected = [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]
		for (const [count, wait] of expected.entries()) {
			await tick(page, wait)
			await expect.poll(async () => (await refreshes(page)).length).toBe(count + 1)
			await expect.poll(async () => (await waits()).length).toBe(count + 2)
		}
		expect(await waits()).toEqual([5000, ...expected.slice(1), 300000])
		expect(Math.max(...(await waits()))).toBe(300000)

		// Hiding and showing the tab does not cut a back-off short
		const failed = (await refreshes(page)).length
		await show(page, true)
		await show(page, false)
		await tick(page, 1000)
		expect(await refreshes(page)).toHaveLength(failed)

		// One answer and it is back to the usual wait
		await outage(page, false)
		await inbound(page, "c_bob", "Back again")
		await tick(page, 300000)
		await expect(page.locator(".msg-text").last()).toHaveText("Back again")
		await expect.poll(async () => (await waits()).at(-1)).toBe(5000)
		const before = (await refreshes(page)).length
		await tick(page, 5000)
		await expect.poll(async () => (await refreshes(page)).length).toBe(before + 1)
	})

	test("leaves a half-typed reply and the focus in it alone", async ({ page }) => {
		await open(page, "c_bob")
		const box = page.getByRole("textbox", { name: "Message" })
		await box.click()
		await box.pressSequentially("I was just about to say")

		await inbound(page, "c_bob", "Hello again")
		await tick(page, 5000)

		await expect(page.locator(".msg-text").last()).toHaveText("Hello again")
		await expect(box).toHaveValue("I was just about to say")
		await expect(box).toBeFocused()

		// And it still sends what was typed, to the same thread
		await page.getByRole("button", { name: "Send" }).click()
		await expect(page.locator(".msg-text").last()).toHaveText("I was just about to say")
		expect((await log(page)).sends).toEqual([{ thread: "c_bob", text: "I was just about to say", spoiler: "" }])

		// What was sent moved the cursor along, so the next check does not draw it a second time
		const count = await page.locator(".msg").count()
		await tick(page, 6100)
		await expect.poll(async () => (await refreshes(page)).length).toBe(2)
		await expect(page.locator(".msg")).toHaveCount(count)
	})

	test("draws a message once when a send and a refresh both bring it", async ({ page }) => {
		await open(page, "c_bob")
		await inbound(page, "c_bob", "Crossed wires")

		// The refresh asks from before the send, as one already on its way when Send was pressed would
		await page.evaluate(() => { window.__stale = document.getElementById("conv-poll").outerHTML })
		await page.getByRole("textbox", { name: "Message" }).fill("Mine too")
		await page.getByRole("button", { name: "Send" }).click()
		await expect(page.locator(".msg-text").last()).toHaveText("Mine too")
		await page.evaluate(() => { document.getElementById("conv-poll").outerHTML = window.__stale })

		await tick(page, 6100)
		await expect.poll(async () => (await refreshes(page)).length).toBe(1)
		await expect(page.locator(".msg")).toHaveCount(7)
		await expect(page.locator(".msg-text").nth(-2)).toHaveText("Crossed wires")
		await expect(page.locator(".msg-text").last()).toHaveText("Mine too")
		expect(await page.locator("#messages > .msg").evaluateAll((items) => new Set(items.map((item) => item.id)).size)).toBe(7)
	})

	test("keeps checking for new messages while a read is still on its way", async ({ page }) => {
		await open(page, "c_bob")
		await page.request.post("/conversations/slow-read", { form: { on: "true" } })

		// The first message is drawn and its read is sent, and the server sits on that read
		await inbound(page, "c_bob", "First")
		await tick(page, 5000)
		await expect(page.locator(".msg-text").last()).toHaveText("First")
		await expect.poll(async () => (await log(page)).reads.length).toBe(2)

		// The next check comes due while the read is open.  It must go out at once and not wait behind the read,
		// which takes three seconds to answer.
		await inbound(page, "c_bob", "Second")
		await tick(page, 6100)
		await expect(page.locator(".msg-text").last()).toHaveText("Second", { timeout: 1500 })
		expect(await refreshes(page)).toHaveLength(2)
	})

	test("waits for an open edit instead of drawing over it, then catches up", async ({ page }) => {
		await open(page, "c_bob")
		const message = bubble(page, "m_b4")
		await message.locator(".msg-edit-toggle").click()
		const editor = message.getByRole("textbox", { name: "Edit message" })
		await editor.fill("Let me know what time works")

		await inbound(page, "c_bob", "Seven?")
		await tick(page, 30000)
		expect(await refreshes(page)).toHaveLength(0)
		await expect(editor).toHaveValue("Let me know what time works")
		await expect(page.locator(".msg-text").last()).not.toHaveText("Seven?")

		await message.getByRole("button", { name: "Save" }).click()
		await expect(message.locator(".msg-text")).toHaveText("Let me know what time works")
		await tick(page, 6100)
		await expect(page.locator(".msg-text").last()).toHaveText("Seven?")
	})

	test("does not pull a reader who scrolled up back down, and follows one at the bottom", async ({ page }) => {
		await page.setViewportSize({ width: 900, height: 360 })
		await open(page, "c_bob")
		const messages = page.locator("#messages")
		const position = () => messages.evaluate((list) => ({ top: list.scrollTop, gap: list.scrollHeight - list.scrollTop - list.clientHeight }))
		expect((await position()).gap).toBeLessThan(2)

		await inbound(page, "c_bob", "One more")
		await tick(page, 5000)
		await expect(page.locator(".msg-text").last()).toHaveText("One more")
		await expect(page.locator(".msg").last()).toBeInViewport()

		await messages.evaluate((list) => { list.scrollTop = 0 })
		await inbound(page, "c_bob", "And another")
		await tick(page, 6100)
		await expect(page.locator(".msg-text").last()).toHaveText("And another")
		expect((await position()).top).toBeLessThan(5)
	})

	test("draws the whole log again when the page's last message is gone, and says nothing for a thread that is not theirs", async ({ page }) => {
		await open(page, "c_bob")
		const state = await page.locator("#conv-poll").evaluate((element) => ({ cursor: element.dataset.cursor }))

		const stale = await page.request.get(`/@me/conversations/refresh?thread=c_bob&cursor=${state.cursor}0&after=r_gone`)
		const body = await stale.text()
		expect(stale.headers()["cache-control"]).toBe("no-store")
		expect(body).toContain('id="messages"')
		expect(body).toContain('hx-swap-oob="true"')
		expect(body).toContain('id="msg-r_b1"')

		for (const thread of ["c_nope", "", "c_bob%00"]) {
			const other = await page.request.get(`/@me/conversations/refresh?thread=${thread}&cursor=1&after=r_b5`)
			expect(other.status()).toBe(200)
			expect((await other.text()).trim()).toBe("")
		}
		const current = await page.request.get(`/@me/conversations/refresh?thread=c_bob&cursor=${state.cursor}&after=r_b5`)
		expect((await current.text()).trim()).toBe("")

		// On the page, a log whose last message is gone is drawn again whole, once, with the newest at the bottom
		await page.locator("#conv-poll").evaluate((element) => { element.dataset.after = "r_gone" })
		await page.locator("#msg-r_b5").evaluate((element) => { element.id = "msg-r_gone" })
		await inbound(page, "c_bob", "Fresh start")
		await tick(page, 5000)
		await expect(page.locator(".msg-text").last()).toHaveText("Fresh start")
		await expect(page.locator("#messages")).toHaveCount(1)
		await expect(page.locator("#msg-r_gone")).toHaveCount(0)
		await expect(page.locator("#messages > .msg")).toHaveCount(6)
	})

	test("redraws the list so another conversation's new message shows up, unless a row has focus", async ({ page }) => {
		await open(page, "c_bob")
		await inbound(page, "g_trip", "Moved to platform five")
		await page.locator(".conv-item").first().focus()
		await tick(page, 31000)
		expect((await log(page)).lists).toBe(0)
		await expect(page.locator(".conv-item", { hasText: "Moved to platform five" })).toHaveCount(0)

		await page.locator("#messages").focus()
		await tick(page, 40000)
		await expect(page.locator(".conv-item", { hasText: "Moved to platform five" })).toHaveCount(1)
		await expect(page.locator(".conv-item[aria-current=page]")).toHaveCount(1)
	})
})

test.describe("Phone layout against the theme's menu button", () => {

	// The real theme draws a button fixed over the top right corner below 640px and reserves no room for it.  Its
	// markup is the theme's own (qwerty-theme/navigation-desktop.html), so its size comes from the theme's stylesheet.
	const menu = `<div class="nav-menu" role="navigation" aria-label="Menu"><input type="checkbox" id="nav-menu-toggle" class="nav-menu-toggle hide-visual" autocomplete="off"><label for="nav-menu-toggle" class="nav-menu-button"><span class="icon nav-menu-open">+</span></label></div>`

	test("fills the screen and keeps its headers' text clear of the menu button", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 700 })
		for (const [thread, header] of [["c_bob", ".conv-header"], [null, ".conv-list-header"]]) {
			await open(page, thread)
			await page.evaluate((html) => document.body.insertAdjacentHTML("afterbegin", html), menu)
			const button = await page.locator(".nav-menu-button").boundingBox()
			expect(button.width).toBeGreaterThan(40)
			expect(button.x + button.width).toBeGreaterThan(380)

			// The view starts at the top and is the screen's height, with nothing taken off for a bar that is not there
			const view = await page.locator(".conversations").boundingBox()
			expect(view.y).toBe(0)
			expect(view.height).toBe(700)

			// The header is at least as tall as the button's reach, and the title stops before the button starts
			const bar = await page.locator(header).boundingBox()
			expect(bar.height).toBeGreaterThanOrEqual(button.y + button.height)
			const title = await page.locator(`${header} h1, ${header} h2`).boundingBox()
			expect(title.x + title.width).toBeLessThanOrEqual(button.x)
		}
	})

	test("keeps the title clear of the button when the theme's spacing unit changes", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 700 })
		for (const rhythm of ["10px", "16px", "24px"]) {
			await open(page, "c_bob")
			await page.evaluate((html) => document.body.insertAdjacentHTML("afterbegin", html), menu)
			await page.evaluate((rhythm) => document.documentElement.style.setProperty("--rhythm", rhythm), rhythm)
			const button = await page.locator(".nav-menu-button").boundingBox()
			const title = await page.locator(".conv-header h2").boundingBox()
			const bar = await page.locator(".conv-header").boundingBox()
			expect(title.x + title.width, `title against the button at ${rhythm}`).toBeLessThanOrEqual(button.x)
			expect(bar.height, `header against the button at ${rhythm}`).toBeGreaterThanOrEqual(button.y + button.height)
		}
	})

	test("is the window's height without dvh, and the visible height while the keyboard is up", async ({ page }) => {
		await page.setViewportSize({ width: 390, height: 700 })

		// A browser that does not know dvh drops that line and keeps the vh one before it
		await page.route("**/qwerty-conversations/stylesheet", async (route) => {
			const response = await route.fetch()
			await route.fulfill({ response, body: (await response.text()).replaceAll("dvh", "dvhx") })
		})
		await open(page, "c_bob")
		expect((await page.locator(".conversations").boundingBox()).height).toBe(700)
		await page.unroute("**/qwerty-conversations/stylesheet")

		// The keyboard leaves the window's height alone and shrinks only the visual viewport, as iOS Safari does
		await page.addInitScript(() => {
			const fake = Object.assign(new EventTarget(), { height: 700, offsetTop: 0, scale: 1 })
			Object.defineProperty(window, "visualViewport", { configurable: true, get: () => fake })
			window.__keyboard = (height, offsetTop = 0) => {
				Object.assign(fake, { height, offsetTop })
				fake.dispatchEvent(new Event("resize"))
			}
		})
		await open(page, "c_bob")
		const view = page.locator(".conversations")
		expect((await view.boundingBox()).height).toBe(700)

		await page.evaluate(() => window.__keyboard(400))
		await expect.poll(async () => (await view.boundingBox()).height).toBe(400)
		const reply = await page.locator(".conv-reply").boundingBox()
		expect(reply.y + reply.height).toBeLessThanOrEqual(400)
		expect((await page.getByRole("button", { name: "Send" }).boundingBox()).y).toBeLessThan(400)

		// When it goes away, or the page is pinch-zoomed, the view is the window again
		await page.evaluate(() => window.__keyboard(700))
		await expect.poll(async () => (await view.boundingBox()).height).toBe(700)
		await expect(view).not.toHaveAttribute("data-keyboard", /.*/)
	})
})
