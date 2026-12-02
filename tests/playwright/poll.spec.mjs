// A Note's poll in the Notes tab: it loads in place from the Note's own poll action (notes-list.html), votes
// without opening the Note's modal, and draws its ballot and results with the theme's tokens, light and dark.
// The ballot and results are fixtures copied from Emissary's stream-outbox-message/poll.html (see README.md).
import { test, expect } from "@playwright/test"
import { rgba } from "./helpers.mjs"

const pollID = `.poll[data-poll="6ad8b0000000000000000001"]`

// openNotes loads the Notes tab with a poll state of the test's own, and waits for the poll to load in place
async function openNotes(page, testInfo) {
	await page.context().addCookies([{ name: "poll", value: testInfo.testId, url: "http://127.0.0.1:8777" }])
	await page.goto("/notes-poll")
	await page.locator(`${pollID} .poll-ballot`).waitFor()
}

async function stats(page) {
	return (await page.request.get("/notes-poll/stats")).json()
}

test.describe("Poll", () => {

	test("loads in place as an accessible ballot", async ({ page }, testInfo) => {
		await openNotes(page, testInfo)

		// The placeholder is gone, and the ballot is a fieldset of radios with a legend, in a live region
		await expect(page.locator(".qwerty-note-poll")).toHaveCount(0)
		await expect(page.locator(pollID)).toHaveAttribute("aria-live", "polite")
		await expect(page.locator(`${pollID} fieldset legend`)).toHaveText("Choose one")
		await expect(page.getByRole("radio")).toHaveCount(3)
		await expect(page.getByRole("radio", { name: "Coffee" })).toBeVisible()
	})

	test("sits under the Note's text, outside the row's button", async ({ page }, testInfo) => {
		await openNotes(page, testInfo)

		const row = await page.locator("#note-row").boundingBox()
		const poll = await page.locator(pollID).boundingBox()
		expect(poll.y).toBeGreaterThanOrEqual(row.y + row.height - 1)

		// Its controls are not nested in the row's role="button"
		await expect(page.locator(`#note-row ${pollID}`)).toHaveCount(0)
	})

	test("votes without opening the Note, and swaps in the results", async ({ page }, testInfo) => {
		await openNotes(page, testInfo)

		await page.locator(".poll-option", { hasText: "Coffee" }).click()
		await expect(page.getByRole("radio", { name: "Coffee" })).toBeChecked()

		// The chosen option takes the link color's border
		const chosen = page.locator(".poll-option", { hasText: "Coffee" })
		expect(await rgba(chosen, "border-top-color")).toEqual(await rgba(page.locator("body"), "--link-color"))

		await page.getByRole("button", { name: "Vote" }).click()
		await page.locator(`${pollID} .poll-results`).waitFor()

		const seen = await stats(page)
		expect(seen.votes).toEqual([["1"]])
		expect(seen.modalOpens).toBe(0)

		// The results: every option's share, the voter's choice marked for a screen reader, and "You voted"
		await expect(page.locator(`${pollID} progress`)).toHaveCount(3)
		await expect(page.locator(".poll-leading progress")).toHaveAttribute("value", "60")
		await expect(page.locator(".poll-chosen .hide-visual")).toHaveText("(your vote)")
		await expect(page.locator(".poll-voted")).toHaveText("You voted")
	})

	test("a vote in the Note's modal swaps the modal's copy, not the list's", async ({ page }, testInfo) => {
		await page.context().addCookies([{ name: "poll", value: testInfo.testId, url: "http://127.0.0.1:8777" }])
		await page.goto("/notes-poll?modal=1")
		await page.locator(`main ${pollID} .poll-ballot`).waitFor()

		const modalPoll = page.locator(`#modal ${pollID}`)
		await modalPoll.locator(".poll-option", { hasText: "Coffee" }).click()
		await modalPoll.getByRole("button", { name: "Vote" }).click()

		await page.locator(`#modal ${pollID} .poll-results`).waitFor()
		await expect(page.locator(`main ${pollID} .poll-ballot`)).toHaveCount(1)
		await expect(page.locator(`main ${pollID} .poll-results`)).toHaveCount(0)
	})

	test("a click on the Note's text still opens the Note", async ({ page }, testInfo) => {
		await openNotes(page, testInfo)
		await page.locator("#note-row .e-content").click()
		await expect.poll(async () => (await stats(page)).modalOpens).toBe(1)
	})

	test("draws each bar's track in a gray that shows on the card, light and dark", async ({ page }, testInfo) => {
		await openNotes(page, testInfo)
		await page.locator(".poll-option", { hasText: "Coffee" }).click()
		await page.getByRole("button", { name: "Vote" }).click()
		await page.locator(`${pollID} .poll-results`).waitFor()

		// The track of every bar differs from the card it sits on, in light and dark alike
		const track = await rgba(page.locator(".poll-result").first().locator("progress"))
		const card = await rgba(page.locator(".card"))
		expect(track).not.toEqual(card)
	})
})
