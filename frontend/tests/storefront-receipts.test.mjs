import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import puppeteer from "puppeteer-core"

// Run against a locally built storefront, for example:
// STOREFRONT_TEST_ORIGIN=http://127.0.0.1:3000 node --test tests/storefront-receipts.test.mjs
const origin = process.env.STOREFRONT_TEST_ORIGIN
const launcher = "[data-support-launcher]"
const input = 'form input[maxlength="2000"]'
const bot = '[data-support-message="bot"]'
const confirmButton = bot + " button"
const firstReply = "First widget receipt response."
const oldReply = "Legacy response without a receipt."

function mockChat(page) {
  const canonicalId = randomUUID()
  const firstToken = "test-ticket-" + randomUUID()
  const releaseFirst = Promise.withResolvers()
  const messages = []
  const receipts = []
  const errors = []

  async function handleRequest(request) {
    const url = new URL(request.url())
    const json = (body) =>
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
    if (url.protocol === "data:" || url.protocol === "blob:") return request.continue()
    if (url.origin !== new URL(origin).origin) return request.abort()
    if (url.pathname === "/api/v1/chat/messages") {
      const payload = JSON.parse(request.postData())
      messages.push(payload)
      if (messages.length === 1) {
        await releaseFirst.promise
        return json({
          reply: firstReply,
          receiptToken: firstToken,
          conversationId: canonicalId,
          requiresHuman: false,
          citations: [],
          products: [],
        })
      }
      return json({
        reply: oldReply,
        conversationId: canonicalId,
        requiresHuman: false,
        citations: [],
        products: [],
      })
    }
    if (url.pathname === "/api/v1/chat/receipts") {
      const ack = JSON.parse(request.postData())
      receipts.push(ack)
      // The server saw the POST but the browser lost the first response of each kind.
      if (receipts.filter((r) => r.kind === ack.kind).length === 1) return request.abort("failed")
      return request.respond({ status: 204 })
    }
    if (url.pathname.startsWith("/api/v1/chat/handoff/")) {
      return json({ status: "none", assigned_to: null, replies: [] })
    }
    if (url.pathname.startsWith("/api/")) return json([])
    if (url.pathname === "/_next/image") return request.abort()
    return request.continue()
  }
  page.on("request", (request) => {
    void handleRequest(request).catch((e) => {
      errors.push(e.message)
    })
  })
  return { canonicalId, firstToken, releaseFirst, messages, receipts, errors }
}

async function ask(page, message) {
  await page.type(input, message)
  await page.focus(input)
  await page.keyboard.press("Enter")
}

async function checkWidth(browser, width) {
  const page = await browser.newPage()
  const pageErrors = []
  page.on("pageerror", (error) => pageErrors.push(error.message))
  const mock = mockChat(page)
  const { receipts, messages } = mock
  try {
    await page.setViewport({ width, height: width === 390 ? 844 : 900, hasTouch: width === 390 })
    await page.setRequestInterception(true)
    await page.goto(new URL("/zh/profile/support-tickets/", origin).href, {
      waitUntil: "domcontentloaded",
    })
    await page.waitForSelector(launcher)
    // Dismiss the site's cookie banner before interacting with the floating form.
    const accept = await page.$(".cloud button.i-btn--primary")
    if (accept) await accept.click()
    await page.click(launcher)
    await page.waitForSelector(input, { visible: true })
    const firstRequest = page.waitForRequest(
      (r) => new URL(r.url()).pathname === "/api/v1/chat/messages",
    )
    await ask(page, "Widget test one")
    await firstRequest
    assert.equal(messages[0].receiptVersion, 1)
    assert.equal(messages[0].startNewConversation, true)
    assert.notEqual(messages[0].conversationId, mock.canonicalId)
    await page.click(
      'div.fixed:has(form input[maxlength="2000"]) > div:first-child button[aria-label]',
    )
    await page.waitForSelector(input, { hidden: true })
    mock.releaseFirst.resolve()
    // Wait until the CLOSED widget actually processes and saves the returned answer.
    await page.waitForFunction(
      (reply) => {
        const stored = JSON.parse(sessionStorage.getItem("buzud-support-chat-v1") || "[]")
        return stored.some((entry) => entry.text === reply)
      },
      {},
      firstReply,
    )
    await delay(150)
    assert.deepEqual(
      receipts,
      [],
      "receiving an answer behind a closed panel must not acknowledge it",
    )

    await page.click(launcher)
    await page.waitForSelector(confirmButton, { visible: true, timeout: 12000 })
    const delivered = {
      conversationId: mock.canonicalId,
      receiptToken: mock.firstToken,
      kind: "delivered",
    }
    assert.deepEqual(
      receipts,
      [delivered, delivered],
      "retry the same delivery only after showing the reply",
    )
    const buttonInViewport = await page.$eval(confirmButton, (button) => {
      const rect = button.getBoundingClientRect()
      return rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight
    })
    assert.ok(buttonInViewport, "the customer must be able to reach the confirmation control")
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForSelector(confirmButton, { visible: true })
    assert.deepEqual(
      receipts,
      [delivered, delivered],
      "reload must retain an acknowledged delivery",
    )

    // Only the customer click starts resolution. Reload after losing that acknowledgement.
    const lostResolution = page.waitForRequest(
      (r) =>
        new URL(r.url()).pathname === "/api/v1/chat/receipts" &&
        JSON.parse(r.postData()).kind === "resolved",
    )
    await page.click(confirmButton)
    await lostResolution
    await page.waitForFunction(() => {
      const stored = JSON.parse(sessionStorage.getItem("buzud-support-chat-v1") || "[]")
      return stored.some((entry) => entry.receipt?.stage === "resolving")
    })
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForFunction(
      (selector) =>
        Array.from(document.querySelectorAll(selector)).some((el) =>
          /已确认解决|Marked as resolved/i.test(el.textContent),
        ),
      {},
      bot + ' [role="status"]',
    )
    const resolved = { ...delivered, kind: "resolved" }
    assert.deepEqual(receipts, [delivered, delivered, resolved, resolved])

    await ask(page, "Widget test two")
    await page.waitForFunction(
      (selector, reply) =>
        Array.from(document.querySelectorAll(selector)).some((el) =>
          el.textContent.includes(reply),
        ),
      {},
      bot,
      oldReply,
    )
    assert.equal(messages.length, 2)
    assert.equal(messages[1].startNewConversation, false)
    assert.equal(messages[1].receiptVersion, 1)
    assert.equal(messages[1].conversationId, mock.canonicalId)
    assert.equal(await page.$(confirmButton), null, "legacy responses have no resolution control")
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForFunction(
      (selector, reply) =>
        Array.from(document.querySelectorAll(selector)).some((el) =>
          el.textContent.includes(reply),
        ),
      {},
      bot,
      oldReply,
    )
    assert.equal(await page.$(confirmButton), null)
    assert.deepEqual(receipts, [delivered, delivered, resolved, resolved])
    assert.deepEqual(mock.errors, [])
    assert.deepEqual(pageErrors, [])
  } finally {
    mock.releaseFirst.resolve()
    await page.close()
  }
}

test(
  "storefront reply receipts",
  { skip: !origin && "set STOREFRONT_TEST_ORIGIN to a local Next server" },
  async (t) => {
    const url = new URL(origin)
    assert.ok(
      ["http:", "https:"].includes(url.protocol) &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname),
      "use a loopback storefront to avoid contacting a live shop",
    )
    const browser = await puppeteer.launch(
      process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" },
    )
    t.after(() => browser.close())
    for (const width of [1440, 390])
      await t.test(width + "px receipt lifecycle", () => checkWidth(browser, width))
  },
)
