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

	test("scrolls a long thread to its newest message and announces additions", async ({ page }) => {
		await page.setViewportSize({ width: 900, height: 320 })
		await open(page, "c_bob")

		const messages = page.locator("#messages")
		await expect(messages).toHaveAttribute("role", "log")
		await expect(messages).toHaveAttribute("aria-relevant", "additions")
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
		await expect(page.locator(".conversations script")).toHaveCount(0)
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
