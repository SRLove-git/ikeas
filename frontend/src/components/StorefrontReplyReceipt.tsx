import { useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"

export type ReceiptStage = "invited" | "delivered" | "resolving" | "resolved" | "expired"
export interface ReplyReceipt {
  conversationId: string
  token: string
  stage: ReceiptStage
}

export function readReplyReceipt(value: unknown): ReplyReceipt | undefined {
  if (!value || typeof value !== "object") return
  const receipt = value as Partial<ReplyReceipt>
  if (
    typeof receipt.conversationId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      receipt.conversationId,
    ) &&
    typeof receipt.token === "string" &&
    receipt.token.length > 0 &&
    receipt.token.length <= 512 &&
    receipt.stage &&
    ["invited", "delivered", "resolving", "resolved", "expired"].includes(receipt.stage)
  )
    return { conversationId: receipt.conversationId, token: receipt.token, stage: receipt.stage }
}

export function StorefrontReplyReceipt({
  children,
  receipt,
  onChange,
}: {
  children: ReactNode
  receipt: ReplyReceipt
  onChange: (token: string, stage: ReceiptStage) => void
}) {
  const { t } = useTranslation()
  const text = useRef<HTMLDivElement>(null)
  const [displayed, setDisplayed] = useState(false)
  const { token, conversationId, stage } = receipt

  useEffect(() => {
    if (stage !== "invited" || !text.current || !window.IntersectionObserver) return
    let intersects = false
    const check = () => {
      if (intersects && document.visibilityState === "visible") setDisplayed(true)
    }
    const observer = new IntersectionObserver(([entry]) => {
      intersects = entry.isIntersecting && entry.intersectionRatio > 0
      check()
    })
    observer.observe(text.current)
    document.addEventListener("visibilitychange", check)
    return () => {
      observer.disconnect()
      document.removeEventListener("visibilitychange", check)
    }
  }, [stage])

  useEffect(() => {
    const kind =
      stage === "resolving" ? "resolved" : stage === "invited" && displayed ? "delivered" : null
    if (!kind) return
    let active = true
    let delay = 1000
    let timer: number | undefined
    let inFlight: AbortController | undefined
    async function send() {
      const controller = new AbortController()
      inFlight = controller
      const timeout = window.setTimeout(() => controller.abort(), 12000)
      try {
        const response = await fetch("/api/v1/chat/receipts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId, receiptToken: token, kind }),
          signal: controller.signal,
        })
        if (!active) return
        if (response.status === 204) {
          onChange(token, kind === "resolved" ? "resolved" : "delivered")
          return
        }
        if ([400, 403, 404, 410, 422].includes(response.status)) {
          onChange(token, "expired")
          return
        }
      } catch {
        // A lost response may already have been recorded. The server accepts repeats.
      } finally {
        window.clearTimeout(timeout)
      }
      if (active) {
        timer = window.setTimeout(send, delay)
        delay = Math.min(delay * 2, 60000)
      }
    }
    void send()
    return () => {
      active = false
      inFlight?.abort()
      window.clearTimeout(timer)
    }
  }, [conversationId, displayed, onChange, stage, token])

  return (
    <>
      <div ref={text}>{children}</div>
      {stage === "delivered" ? (
        <button
          type="button"
          className="mt-2 block rounded text-xs font-medium underline"
          onClick={() => onChange(token, "resolving")}
        >
          {t("floating.confirmReplyResolved")}
        </button>
      ) : stage === "resolved" || stage === "resolving" || stage === "expired" ? (
        <p role="status" className="mt-2 text-xs text-ikea-gray-600">
          {t(
            stage === "resolved"
              ? "floating.replyResolved"
              : stage === "resolving"
                ? "floating.replyConfirming"
                : "floating.replyReceiptExpired",
          )}
        </p>
      ) : null}
    </>
  )
}
