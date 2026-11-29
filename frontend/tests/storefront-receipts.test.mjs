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
const closeChat = 'div.fixed:has(form input[maxlength="2000"]) > div:first-child button[aria-label]'
const human = '[data-support-message="human"]'
const bot = '[data-support-message="bot"]'
const confirmButton = bot + " button"
const firstReply = "First widget receipt response."
const oldReply = "Legacy response without a receipt."

function mockChat(page, initialReply = firstReply) {
  const canonicalId = randomUUID()
  const firstToken = "test-ticket-" + randomUUID()
  const releaseFirst = Promise.withResolvers()
  const messages = []
  const receipts = []
  const handoff = { replies: [], requests: [], wait: null }
  const identity = { wait: null }
  const errors = []

  async function handleRequest(request) {
    const url = new URL(request.url())
    const json = (body) =>
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(body) })
    if (url.protocol === "data:" || url.protocol === "blob:") return request.continue()
    if (url.origin !== new URL(origin).origin) return request.abort()
    if (url.pathname === "/api/v1/chat/messages") {
      const payload = JSON.parse(request.postData())
      messages.push({ ...payload, humanReceipts: request.headers()["x-storefront-human-receipts"] })
      if (messages.length === 1) {
        await releaseFirst.promise
        return json({
          reply: initialReply,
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
      if (ack.receiptToken === "expired-human-ticket") return request.respond({ status: 410 })
      // The server saw the POST but the browser lost the first response of each kind.
      if (
        receipts.filter((r) => r.kind === ack.kind && r.receiptToken === ack.receiptToken)
          .length === 1
      )
        return request.abort("failed")
      return request.respond({ status: 204 })
    }
    if (url.pathname.startsWith("/api/v1/chat/handoff/")) {
      handoff.requests.push({
        conversation: url.pathname.split("/").at(-1),
        query: Object.fromEntries(url.searchParams),
      })
      if (handoff.wait) await handoff.wait
      const replies = url.pathname.endsWith(canonicalId) ? handoff.replies : []
      return json({ status: replies.length ? "claimed" : "none", assigned_to: null, replies })
    }
    if (url.pathname === "/api/v1/auth/me" && identity.wait) {
      await identity.wait
      return json({ id: "new-member", name: "New member", phone: null, email: null })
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
  return { canonicalId, firstToken, releaseFirst, messages, receipts, errors, handoff, identity }
}

async function ask(page, message) {
  await page.type(input, message)
  await page.focus(input)
  await page.keyboard.press("Enter")
}

async function openWidget(page, width) {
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
}

async function checkWidth(browser, width) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  const pageErrors = []
  page.on("pageerror", (error) => pageErrors.push(error.message))
  const mock = mockChat(page)
  const { receipts, messages } = mock
  try {
    await openWidget(page, width)
    const firstRequest = page.waitForRequest(
      (r) => new URL(r.url()).pathname === "/api/v1/chat/messages",
    )
    await ask(page, "Widget test one")
    await firstRequest
    assert.equal(messages[0].receiptVersion, 1)
    assert.equal(messages[0].humanReceipts, "1")
    assert.equal(messages[0].startNewConversation, true)
    assert.notEqual(messages[0].conversationId, mock.canonicalId)
    await page.click(closeChat)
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
    await context.close()
  }
}

async function checkOrderAndHandoff(browser, width) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  const mock = mockChat(page, "Order QA: packed.")
  mock.releaseFirst.resolve()
  const { handoff, receipts } = mock
  const pausePoll = Promise.withResolvers()
  const pauseIdentity = Promise.withResolvers()
  const orderField = 'input[aria-label][maxlength="80"]'
  try {
    await openWidget(page, width)
    await page.type(orderField, "TEST-ORDER-214")
    await ask(page, "Order status?")
    await page.waitForSelector(confirmButton, { visible: true })
    assert.equal(mock.messages[0].orderNo, "TEST-ORDER-214")
    assert.equal(mock.messages[0].humanReceipts, "1")
    assert.ok(handoff.requests.every((r) => r.query.receiptVersion === "1"))
    await page.click(closeChat)

    const reply = (sequence, agent, text, ticket) => ({
      sequence,
      text,
      agent_name: agent,
      time: "2026-11-30T01:00:00Z",
      receipt_token: ticket,
    })
    const firstHuman = reply(1, "Mei", "Human one /zh/p/example", "human-one-ticket")
    handoff.replies = [
      firstHuman,
      firstHuman, // repeated row in one result
      reply(2, "Jun", "Reply with an expired ticket", "expired-human-ticket"),
      reply(3, "Mei", "Legacy human reply"),
      reply(4, "Wei", "Independent follow-up", "human-four-ticket"),
    ]
    handoff.wait = pausePoll.promise
    const pollRequest = page.waitForRequest((r) =>
      new URL(r.url()).pathname.endsWith("/handoff/" + mock.canonicalId),
    )
    await page.click(launcher)
    await pollRequest
    await page.click(closeChat)
    await page.waitForSelector(input, { hidden: true })
    const closedPoll = page.waitForResponse((r) =>
      new URL(r.url()).pathname.endsWith("/handoff/" + mock.canonicalId),
    )
    pausePoll.resolve()
    await closedPoll
    assert.ok(
      receipts.every((r) => r.receiptToken === mock.firstToken),
      "a hidden poll result never acknowledges a human reply",
    )

    await page.click(launcher)
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 4, {}, human)
    assert.deepEqual(
      await page.$$eval(human + " strong", (nodes) => nodes.map((n) => n.textContent)),
      ["Mei", "Jun", "Mei", "Wei"],
    )
    assert.equal(await page.$(human + " a"), null, "human reply paths remain plain text")
    async function reveal(sequence) {
      const el = (await page.$$(human))[sequence - 1]
      await el.evaluate((node) => node.scrollIntoView({ block: "center" }))
      return el
    }
    const one = await reveal(1)
    const button = await one.waitForSelector("button", { visible: true })
    assert.equal(
      receipts.some((r) => r.kind === "resolved"),
      false,
    )
    const resolving = page.waitForRequest((r) => {
      if (!new URL(r.url()).pathname.endsWith("/chat/receipts")) return false
      const body = JSON.parse(r.postData())
      return body.receiptToken === "human-one-ticket" && body.kind === "resolved"
    })
    await button.click()
    await resolving
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForFunction(
      (sel) =>
        /已确认解决|Marked as resolved/.test(
          document.querySelector(sel + ' [role="status"]')?.textContent || "",
        ),
      {},
      human,
    )
    const expired = await reveal(2)
    await expired.waitForSelector('[role="status"]')
    assert.match(await expired.evaluate((node) => node.textContent), /已失效|no longer available/)
    assert.equal(await expired.$("button"), null)
    const old = await reveal(3)
    assert.equal(await old.$("button"), null)
    const independent = await reveal(4)
    await independent.waitForSelector("button", { visible: true })
    assert.equal(
      await page.$$eval(human, (nodes) => nodes.length),
      4,
      "old sequences from another poll are not duplicated",
    )
    assert.ok(
      handoff.requests.some((r) => r.query.afterSequence === "4" && r.query.receiptVersion === "1"),
    )
    assert.ok(receipts.every((r) => r.conversationId === mock.canonicalId))
    assert.deepEqual(
      receipts.filter((r) => r.kind === "resolved").map((r) => r.receiptToken),
      ["human-one-ticket", "human-one-ticket"],
    )
    assert.equal(receipts.filter((r) => r.receiptToken === "expired-human-ticket").length, 1)
    assert.ok(
      await page.$(confirmButton),
      "resolving one human reply must leave the order reply untouched",
    )

    // Hold the profile lookup after an identity switch. An old pending click must not be sent as the new member.
    await page.evaluate(() => {
      const key = "buzud-support-chat-v1"
      const history = JSON.parse(sessionStorage.getItem(key))
      history.find((entry) => entry.receipt?.token === "human-four-ticket").receipt.stage =
        "resolving"
      sessionStorage.setItem(key, JSON.stringify(history))
      sessionStorage.setItem("buzud-support-identity-v1", "user:old-member")
      localStorage.setItem("ikea_token", "test-member-token")
    })
    mock.identity.wait = pauseIdentity.promise
    const authenticating = page.waitForRequest(
      (r) => new URL(r.url()).pathname === "/api/v1/auth/me",
    )
    const countBeforeSwitch = receipts.length
    await page.reload({ waitUntil: "domcontentloaded" })
    await authenticating
    await page.waitForSelector(launcher)
    assert.equal(await page.$(human), null)
    pauseIdentity.resolve()
    await page.waitForFunction(
      () => sessionStorage.getItem("buzud-support-identity-v1") === "user:new-member",
    )
    await page.click(launcher)
    await page.waitForSelector(input, { visible: true })
    assert.equal(await page.$(human), null)
    assert.equal(await page.$(confirmButton), null)
    assert.equal(receipts.length, countBeforeSwitch)
    assert.deepEqual(mock.errors, [])
  } finally {
    pausePoll.resolve()
    pauseIdentity.resolve()
    await context.close()
  }
}

async function checkLegacyBrowser(browser) {
  const context = await browser.createBrowserContext()
  const page = await context.newPage()
  const mock = mockChat(page)
  mock.releaseFirst.resolve()
  await page.evaluateOnNewDocument(() => {
    delete window.IntersectionObserver
  })
  try {
    mock.handoff.replies = [
      { sequence: 1, agent_name: "Mei", text: "Plain reply", receipt_token: "unexpected-ticket" },
    ]
    await openWidget(page, 390)
    await ask(page, "Legacy client")
    await page.waitForSelector(human)
    assert.equal(mock.messages[0].humanReceipts, undefined)
    assert.equal(mock.messages[0].receiptVersion, undefined)
    assert.ok(mock.handoff.requests.length > 0)
    assert.ok(mock.handoff.requests.every((r) => !("receiptVersion" in r.query)))
    assert.equal(await page.$(human + " button"), null)
    assert.equal(await page.$(confirmButton), null)
    await page.evaluate(() => {
      const key = "buzud-support-chat-v1"
      const entries = JSON.parse(sessionStorage.getItem(key))
      const previous = entries.find((entry) => entry.role === "human")
      previous.receipt = {
        token: "stale-ticket",
        conversationId: sessionStorage.getItem("buzud-support-conversation-v1"),
        stage: "resolving",
      }
      sessionStorage.setItem(key, JSON.stringify(entries))
    })
    await page.reload({ waitUntil: "domcontentloaded" })
    await page.waitForSelector(human)
    assert.equal(await page.$(human + ' [role="status"]'), null)
    assert.deepEqual(mock.receipts, [])
  } finally {
    await context.close()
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
    for (const width of [1440, 390]) {
      await t.test(width + "px receipt lifecycle", () => checkWidth(browser, width))
      await t.test(width + "px manual and order receipts", () =>
        checkOrderAndHandoff(browser, width),
      )
    }
    await t.test("legacy client negotiates plain replies", () => checkLegacyBrowser(browser))
  },
)
