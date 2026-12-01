"use client"

import { ShieldCheck, X } from "lucide-react"
import { useRouter } from "next/navigation"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import QRCode from "react-qr-code"
import { SiteImage } from "@/components/SiteImage"
import { useAuth } from "@/lib/auth"
import { Breadcrumbs } from "@/components/Breadcrumbs"
import { ReferralQrCode } from "@/components/ReferralQrCode"
import {
  apiJson,
  type CreatePaymentResponse,
  type OrderFulfillmentView,
  type PaymentOptions,
  type PaymentStatusResponse,
  type OrderResponse,
  type ReferralSummary,
} from "@/lib/api"
import { API_BASE, getToken } from "@/lib/api"
import { formatPrice } from "@/lib/catalog-format"
import { paymentStatusView } from "@/lib/payment-status"
import {
  checkoutModeFor,
  isPaymentMethodId,
  PAYMENT_METHODS,
  type PaymentMethodId,
} from "@/lib/payment-methods"
import { MEDICAL_URL, HOME_URL, SITE_SCOPE } from "@/lib/site-scope"
import { useLocale } from "@/i18n/LanguageProvider"
import { intlLocale, type Locale } from "@/i18n/config"

/**
 * medical/home only list their own sales channel; the portal (life-sg.com)
 * aggregates every order for the unified account centre.
 */
const ORDERS_PATH = SITE_SCOPE === "portal" ? "/orders" : `/orders?channel=${SITE_SCOPE}`

function statusClassName(status: number): string {
  if (status === 1) return "bg-amber-100 text-amber-700"
  if (status === 2 || status === 3) return "bg-blue-100 text-blue-700"
  if (status === 4) return "bg-green-100 text-green-700"
  if (status === 6) return "bg-orange-100 text-orange-700"
  if (status === 7) return "bg-red-100 text-red-700"
  return "bg-ikea-gray-100 text-ikea-muted"
}

const ORDER_STATUS_LABEL_KEYS: Record<number, string> = {
  1: "orders.filterPendingPayment",
  2: "orders.filterToShip",
  3: "orders.filterToReceive",
  4: "orders.filterCompleted",
  5: "orders.statusCancelled",
  6: "orders.filterRefunding",
  7: "orders.filterRefundRejected",
}

function formatDate(value: string, locale: Locale): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString(intlLocale(locale), { hour12: false })
}

export function MyOrdersPanel() {
  const { t } = useTranslation()
  const { locale } = useLocale()
  const loginHref =
    SITE_SCOPE === "portal" &&
    typeof window !== "undefined" &&
    window.location.pathname.startsWith("/en/")
      ? "/en/profile/login/"
      : "/zh/profile/login/"
  const router = useRouter()
  const { user, ready } = useAuth()
  const [orders, setOrders] = useState<OrderResponse[] | null>(null)
  const [referralCode, setReferralCode] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState<string | null>(null)
  const [paying, setPaying] = useState<string | null>(null)
  const [paymentOrderNo, setPaymentOrderNo] = useState<string | null>(null)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodId>("visa")
  const [qrPayment, setQrPayment] = useState<{
    orderNo: string
    channel: string
    code: string
  } | null>(null)
  const [paymentOptions, setPaymentOptions] = useState<PaymentOptions | null>(null)
  const [confirmingOrderNo, setConfirmingOrderNo] = useState<string | null>(null)
  const [refreshingOrderNo, setRefreshingOrderNo] = useState<string | null>(null)
  const paymentRefreshController = useRef<AbortController | null>(null)
  const [filterStatus, setFilterStatus] = useState(0)
  const [fulfillments, setFulfillments] = useState<Record<string, OrderFulfillmentView | null>>({})
  const [invoiceSubmitting, setInvoiceSubmitting] = useState<string | null>(null)
  const [afterSaleForm, setAfterSaleForm] = useState<string | null>(null)
  const [afterSaleType, setAfterSaleType] = useState(1)
  const [afterSaleReason, setAfterSaleReason] = useState("")
  const [afterSaleSubmitting, setAfterSaleSubmitting] = useState(false)
  const firstEnabledPaymentMethod = PAYMENT_METHODS.find((method) =>
    paymentOptions?.enabledMethods.includes(method.id),
  )

  const loadOrders = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await apiJson<OrderResponse[]>(ORDERS_PATH)
      setOrders(data)
      const next: Record<string, OrderFulfillmentView | null> = {}
      await Promise.all(
        data.map(async (order) => {
          try {
            next[order.orderNo] = await apiJson<OrderFulfillmentView>(
              `/orders/${order.orderNo}/fulfillment`,
            )
          } catch {
            next[order.orderNo] = null
          }
        }),
      )
      setFulfillments(next)
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("orders.loadFailed"))
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    if (typeof window === "undefined") return
    const params = new URLSearchParams(window.location.search)
    const created = params.get("created")
    const requestedPaymentMethod = params.get("pay")
    const payment = params.get("payment")
    if (created) {
      setNotice(t("orders.createdNotice", { no: created }))
      params.delete("created")
      if (isPaymentMethodId(requestedPaymentMethod)) {
        setPaymentMethod(requestedPaymentMethod)
        setPaymentOrderNo(created)
      }
      params.delete("pay")
    }
    const returnedFromPayment =
      payment !== null && ["success", "failed", "cancel"].includes(payment)
    if (returnedFromPayment) {
      const orderNo = params.get("orderNo")
      setNotice(t(orderNo ? "orders.paymentConfirming" : "orders.paymentStatusUnknown"))
      setConfirmingOrderNo(orderNo)
      params.delete("payment")
      params.delete("orderNo")
    }
    if (created || returnedFromPayment) {
      const next = `${window.location.pathname}${params.size > 0 ? `?${params.toString()}` : ""}`
      window.history.replaceState({}, "", next)
    }
  }, [t])

  useEffect(() => {
    if (!ready || !user) return
    let cancelled = false
    apiJson<ReferralSummary>("/referrals/summary")
      .then((data) => {
        if (!cancelled) setReferralCode(data.code)
      })
      .catch(() => {
        if (!cancelled) setReferralCode(null)
      })
    return () => {
      cancelled = true
    }
  }, [ready, user])

  useEffect(() => {
    if (!ready || !user) return
    let cancelled = false
    apiJson<PaymentOptions>("/payment/options")
      .then((options) => {
        if (cancelled) return
        setPaymentOptions(options)
        const firstEnabled = PAYMENT_METHODS.find((method) =>
          options.enabledMethods.includes(method.id),
        )
        if (firstEnabled) {
          setPaymentMethod((current) =>
            options.enabledMethods.includes(current) ? current : firstEnabled.id,
          )
        }
      })
      .catch(() => {
        if (!cancelled) setPaymentOptions(null)
      })
    return () => {
      cancelled = true
    }
  }, [ready, user])

  useEffect(() => {
    if (!ready || !user || !confirmingOrderNo) return
    let cancelled = false
    let attempts = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    let requestController: AbortController | null = null

    const finish = (message: string) => {
      if (timer) clearTimeout(timer)
      setConfirmingOrderNo(null)
      setNotice(message)
    }

    const poll = async () => {
      attempts += 1
      requestController = new AbortController()
      const requestTimeout = setTimeout(() => requestController?.abort(), 25000)
      try {
        const result = await apiJson<PaymentStatusResponse>(
          `/payment/orders/${encodeURIComponent(confirmingOrderNo)}/refresh`,
          { method: "POST", signal: requestController.signal },
        )
        if (cancelled) return
        const data = await apiJson<OrderResponse[]>(ORDERS_PATH, {
          signal: requestController.signal,
        })
        if (cancelled) return
        setOrders(data)
        const view = paymentStatusView(
          result,
          data.find((order) => order.orderNo === confirmingOrderNo)?.status,
        )
        const message = t("orders.paymentStatusNotice", {
          no: confirmingOrderNo,
          message: t(view.messageKey),
        })
        if (result.status === "paid") {
          setQrPayment((current) => (current?.orderNo === confirmingOrderNo ? null : current))
        }
        if (!view.keepPolling || attempts >= 4) {
          finish(message)
          return
        }
        setNotice(message)
      } catch {
        if (cancelled) return
        if (attempts >= 4) {
          finish(t("orders.paymentStatusUnavailable"))
          return
        }
        setNotice(t("orders.paymentStatusUnavailable"))
      } finally {
        clearTimeout(requestTimeout)
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 10000)
    }

    void poll()
    return () => {
      cancelled = true
      requestController?.abort()
      if (timer) clearTimeout(timer)
    }
  }, [ready, user, confirmingOrderNo, t])

  useEffect(() => {
    return () => {
      const controller = paymentRefreshController.current
      paymentRefreshController.current = null
      controller?.abort()
    }
  }, [user?.id])

  useEffect(() => {
    if (ready && !user) {
      router.replace(loginHref)
      return
    }
    if (ready && user) {
      void loadOrders()
    }
  }, [ready, user, router, loadOrders, t, loginHref])

  const cancelOrder = async (orderNo: string) => {
    setCancelling(orderNo)
    setError(null)
    try {
      await apiJson(`/orders/${orderNo}/cancel`, { method: "POST" })
      await loadOrders()
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("orders.cancelFailed"))
    } finally {
      setCancelling(null)
    }
  }

  const refreshPaymentStatus = async (orderNo: string) => {
    paymentRefreshController.current?.abort()
    const controller = new AbortController()
    paymentRefreshController.current = controller
    const requestTimeout = setTimeout(() => controller.abort(), 25000)
    setRefreshingOrderNo(orderNo)
    setError(null)
    try {
      const result = await apiJson<PaymentStatusResponse>(
        `/payment/orders/${encodeURIComponent(orderNo)}/refresh`,
        { method: "POST", signal: controller.signal },
      )
      const data = await apiJson<OrderResponse[]>(ORDERS_PATH, { signal: controller.signal })
      if (controller.signal.aborted) return
      setOrders(data)
      if (result.status === "paid") {
        setQrPayment((current) => (current?.orderNo === orderNo ? null : current))
      }
      setNotice(
        t("orders.paymentStatusNotice", {
          no: orderNo,
          message: t(
            paymentStatusView(result, data.find((order) => order.orderNo === orderNo)?.status)
              .messageKey,
          ),
        }),
      )
    } catch {
      if (paymentRefreshController.current === controller) {
        setNotice(t("orders.paymentStatusUnavailable"))
      }
    } finally {
      clearTimeout(requestTimeout)
      if (paymentRefreshController.current === controller) {
        paymentRefreshController.current = null
        setRefreshingOrderNo(null)
      }
    }
  }

  const payOrder = async (orderNo: string, method: PaymentMethodId | "card") => {
    setPaying(orderNo)
    setError(null)
    try {
      const payment = await apiJson<CreatePaymentResponse>(
        `/payment/orders/${orderNo}?channel=${encodeURIComponent(method)}&checkout=${checkoutModeFor(
          method,
        )}`,
        { method: "POST" },
      )
      if (payment.mockOnly) {
        setError(t("orders.paymentUnavailable"))
        return
      }
      if (payment.completed) {
        setPaymentOrderNo(null)
        setNotice(t("orders.paymentConfirmed"))
        await loadOrders()
        return
      }
      if (payment.payUrl) {
        window.location.href = payment.payUrl
        return
      }
      if (payment.qrCode) {
        setPaymentOrderNo(null)
        setQrPayment({ orderNo, channel: payment.channel, code: payment.qrCode })
        setConfirmingOrderNo(orderNo)
        setNotice(t("orders.qrWaiting"))
        return
      }
      throw new Error(t("orders.paymentCodeMissing"))
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("orders.payFailed"))
    } finally {
      setPaying(null)
    }
  }

  const requestInvoice = async (orderNo: string, kind: 1 | 2) => {
    const companyName = kind === 2 ? (window.prompt(t("orders.invoiceCompanyPrompt")) ?? "") : ""
    const taxNumber = kind === 2 ? (window.prompt(t("orders.invoiceTaxPrompt")) ?? "") : ""
    const email = window.prompt(t("orders.invoiceEmailPrompt")) ?? ""
    setInvoiceSubmitting(orderNo)
    setError(null)
    try {
      await apiJson("/invoices", {
        method: "POST",
        body: JSON.stringify({
          orderNo,
          kind,
          companyName,
          taxNumber,
          email,
        }),
      })
      await loadOrders()
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("orders.invoiceSubmitFailed"))
    } finally {
      setInvoiceSubmitting(null)
    }
  }

  const downloadInvoice = async (invoice: { fileUrl: string; orderNo: string; kind: number }) => {
    setError(null)
    try {
      const response = await fetch(`${API_BASE}${invoice.fileUrl}`, {
        headers: { Authorization: `Bearer ${getToken() ?? ""}` },
      })
      if (!response.ok) {
        throw new Error(t("orders.invoiceDownloadFailed", { status: response.status }))
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.href = url
      link.download = `BUZUD-${invoice.orderNo}${invoice.kind === 2 ? "-invoice" : "-receipt"}.txt`
      link.click()
      URL.revokeObjectURL(url)
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("orders.invoiceDownloadGenericFailed"))
    }
  }

  const submitAfterSale = async (orderNo: string) => {
    setAfterSaleSubmitting(true)
    setError(null)
    try {
      await apiJson("/after-sales", {
        method: "POST",
        body: JSON.stringify({
          orderNo,
          type: afterSaleType,
          reason: afterSaleReason,
        }),
      })
      setAfterSaleForm(null)
      setAfterSaleReason("")
      setAfterSaleType(1)
      await loadOrders()
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("orders.afterSaleSubmitFailed"))
    } finally {
      setAfterSaleSubmitting(false)
    }
  }

  const filteredOrders =
    orders?.filter((order) => filterStatus === 0 || order.status === filterStatus) ?? []

  const recentPaidOrder = orders?.find((order) => [2, 3, 4].includes(order.status))
  const referralOrigin =
    SITE_SCOPE === "portal"
      ? recentPaidOrder?.salesChannel === "home"
        ? HOME_URL
        : MEDICAL_URL
      : ""
  const purchaseShareUrl = referralCode
    ? `${referralOrigin}/zh/referral/?ref=${encodeURIComponent(referralCode)}`
    : ""

  const sharePurchase = async () => {
    if (!purchaseShareUrl) return
    const url = new URL(purchaseShareUrl, window.location.origin).toString()
    if (navigator.share) {
      try {
        await navigator.share({
          title: t("referral.shareTitle"),
          text: t("referral.purchaseShareText"),
          url,
        })
      } catch {
        // Share sheet dismissed.
      }
    } else {
      try {
        await navigator.clipboard.writeText(url)
      } catch {
        const input = document.createElement("textarea")
        input.value = url
        input.style.position = "fixed"
        input.style.opacity = "0"
        document.body.appendChild(input)
        input.select()
        document.execCommand("copy")
        input.remove()
      }
      setNotice(t("referral.copied"))
    }
  }

  if (!ready || !user) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-sm text-ikea-muted">
        {t("orders.loadingPage")}
      </div>
    )
  }

  return (
    <div className="font-ikea min-h-screen bg-ikea-gray-100 text-ikea-black">
      <div className="max-w-page mx-auto px-5 py-10 lg:px-10">
        <Breadcrumbs currentLabel={t("orders.title")} />

        <h1 className="text-2xl font-bold leading-9">{t("orders.title")}</h1>

        {notice ? (
          <div
            role="status"
            className="mt-6 rounded border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800"
          >
            {notice}
          </div>
        ) : null}
        {error ? (
          <div className="mt-6 rounded border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
            {error}
          </div>
        ) : null}

        {referralCode && recentPaidOrder ? (
          <section className="mt-6 rounded-lg border border-ikea-gray-200 bg-white p-6">
            <h2 className="text-lg font-bold">{t("referral.purchaseShareTitle")}</h2>
            <p className="mt-2 text-sm text-ikea-muted">{t("referral.purchaseRule")}</p>
            <button
              type="button"
              onClick={() => void sharePurchase()}
              className="i-btn i-btn--primary mt-4 h-11 px-6 text-sm font-bold text-white"
            >
              {t("referral.shareNow")}
            </button>
            <div className="mt-6 max-w-sm">
              <ReferralQrCode key={purchaseShareUrl} url={purchaseShareUrl} />
            </div>
          </section>
        ) : null}

        <div className="mt-6 flex border-b border-ikea-gray-200">
          {(
            [
              [0, t("orders.filterAll")],
              [1, t("orders.filterPendingPayment")],
              [2, t("orders.filterToShip")],
              [3, t("orders.filterToReceive")],
              [4, t("orders.filterCompleted")],
              [6, t("orders.filterRefunding")],
              [7, t("orders.filterRefundRejected")],
            ] as [number, string][]
          ).map(([code, label]) => (
            <button
              key={code}
              type="button"
              onClick={() => setFilterStatus(code)}
              className={`-mb-px border-b-2 px-5 py-3 text-center text-sm font-bold transition-colors ${
                filterStatus === code
                  ? "border-ikea-blue text-ikea-black"
                  : "border-transparent text-ikea-muted hover:text-ikea-black"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="mt-6">
          {loading ? (
            <div className="py-16 text-center text-sm text-ikea-muted">{t("orders.loading")}</div>
          ) : filteredOrders.length === 0 ? (
            <div className="empty-wrapper flex items-center justify-center bg-white py-20">
              <p className="text-sm text-ikea-muted">{t("orders.empty")}</p>
            </div>
          ) : (
            <div className="space-y-4">
              {filteredOrders.map((order) => (
                <section key={order.orderNo} className="bg-white">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ikea-gray-200 px-6 py-4">
                    <div className="text-sm">
                      <span className="font-bold">
                        {t("orders.orderNo", { no: order.orderNo })}
                      </span>
                      <span className="ml-3 text-ikea-muted">
                        {formatDate(order.createdAt, locale)}
                      </span>
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 text-xs font-bold ${statusClassName(order.status)}`}
                    >
                      {t(ORDER_STATUS_LABEL_KEYS[order.status] ?? "orders.statusUnknown")}
                    </span>
                  </div>

                  <div className="divide-y divide-ikea-gray-100">
                    {order.items.map((item) => (
                      <div key={item.productId} className="flex items-center gap-4 px-6 py-4">
                        <SiteImage
                          src={item.image}
                          alt={item.productName}
                          className="h-20 w-20 shrink-0 bg-white"
                          imgClassName="h-full w-full object-contain object-center"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-2 text-sm font-bold">{item.productName}</p>
                          <p className="mt-1 text-xs text-ikea-muted">
                            {formatPrice(item.unitPrice)} × {item.quantity}
                          </p>
                        </div>
                        <p className="text-sm font-bold">{formatPrice(item.subtotal)}</p>
                      </div>
                    ))}
                  </div>

                  {(() => {
                    const fulfillment = fulfillments[order.orderNo]
                    const logistics = fulfillment?.logistics
                    const invoice = fulfillment?.latestInvoice
                    const afterSale = fulfillment?.afterSale
                    return (
                      <div className="space-y-3 border-t border-ikea-gray-100 px-6 py-4">
                        {logistics ? (
                          <div className="rounded bg-ikea-gray-50 p-3 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold">
                                {t("orders.logistics")}
                                {logistics.carrier ?? "-"} {logistics.trackingNo ?? ""}
                              </span>
                              <span className="text-ikea-muted">{logistics.status ?? ""}</span>
                            </div>
                            {logistics.traces.length > 0 ? (
                              <ul className="mt-2 space-y-1 text-ikea-muted">
                                {logistics.traces.slice(-4).map((trace, index) => (
                                  <li key={`${trace}-${index}`}>{trace}</li>
                                ))}
                              </ul>
                            ) : null}
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-ikea-gray-200 pt-2">
                              <span className="text-ikea-muted">
                                {logistics.updatedAt
                                  ? t("orders.logisticsUpdated", {
                                      time: formatDate(logistics.updatedAt, locale),
                                    })
                                  : t("orders.logisticsAwaitingUpdate")}
                              </span>
                              {logistics.trackingNo &&
                              logistics.carrier?.toLowerCase().includes("j&t") ? (
                                <a
                                  href="https://www.jtexpress.sg/trackmyparcel"
                                  target="_blank"
                                  rel="noreferrer"
                                  className="font-bold text-ikea-blue hover:underline"
                                >
                                  {t("orders.trackParcel")}
                                </a>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        {afterSale ? (
                          <div className="rounded bg-amber-50 p-3 text-xs">
                            {t("orders.afterSale")}
                            {afterSale.omsReturnNo ?? `#${afterSale.id}`} ·{" "}
                            {t("orders.afterSaleStatus")} {afterSale.status}
                          </div>
                        ) : null}

                        {invoice ? (
                          <div className="text-xs">
                            {t("orders.invoiceRequested", {
                              kind: t(
                                invoice.kind === 2
                                  ? "orders.invoiceKindInvoice"
                                  : "orders.invoiceKindReceipt",
                              ),
                            })}
                            {invoice.fileUrl ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void downloadInvoice({
                                    fileUrl: invoice.fileUrl!,
                                    orderNo: invoice.orderNo,
                                    kind: invoice.kind,
                                  })
                                }
                                className="font-bold text-ikea-blue hover:underline"
                              >
                                {t("orders.download")}
                              </button>
                            ) : (
                              <span className="text-ikea-muted">{t("orders.processing")}</span>
                            )}
                          </div>
                        ) : null}
                      </div>
                    )
                  })()}

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ikea-gray-200 px-6 py-4">
                    <div className="text-sm text-ikea-muted">
                      {t("orders.itemsCount", {
                        count: order.items.reduce((sum, item) => sum + item.quantity, 0),
                      })}
                      <span className="ml-1 font-bold text-ikea-black">
                        {t(order.status === 1 ? "orders.amountDue" : "orders.paid", {
                          amount: formatPrice(order.totalAmount),
                        })}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {order.status === 1 ? (
                        <>
                          <button
                            type="button"
                            disabled={
                              paying === order.orderNo ||
                              cancelling === order.orderNo ||
                              refreshingOrderNo === order.orderNo ||
                              confirmingOrderNo === order.orderNo ||
                              (order.totalAmount !== 0 && !firstEnabledPaymentMethod)
                            }
                            onClick={() => {
                              if (order.totalAmount === 0) {
                                void payOrder(order.orderNo, "card")
                                return
                              }
                              if (!firstEnabledPaymentMethod) return
                              setPaymentMethod(firstEnabledPaymentMethod.id)
                              setPaymentOrderNo(order.orderNo)
                            }}
                            className="rounded bg-ikea-blue px-3 py-1 text-xs font-bold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {paying === order.orderNo ? t("orders.paying") : t("orders.payNow")}
                          </button>
                          <button
                            type="button"
                            disabled={
                              refreshingOrderNo !== null ||
                              confirmingOrderNo !== null ||
                              cancelling === order.orderNo ||
                              paying === order.orderNo
                            }
                            onClick={() => void refreshPaymentStatus(order.orderNo)}
                            className="text-xs font-bold text-ikea-blue hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {refreshingOrderNo === order.orderNo ||
                            confirmingOrderNo === order.orderNo
                              ? t("orders.refreshingPaymentStatus")
                              : t("orders.refreshPaymentStatus")}
                          </button>
                          <button
                            type="button"
                            disabled={
                              cancelling === order.orderNo ||
                              paying === order.orderNo ||
                              refreshingOrderNo === order.orderNo ||
                              confirmingOrderNo === order.orderNo
                            }
                            onClick={() => void cancelOrder(order.orderNo)}
                            className="text-xs font-bold text-ikea-blue hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {cancelling === order.orderNo
                              ? t("orders.cancelling")
                              : t("orders.cancelOrder")}
                          </button>
                        </>
                      ) : null}

                      {order.status === 2 || order.status === 3 || order.status === 4 ? (
                        <>
                          <button
                            type="button"
                            disabled={invoiceSubmitting === order.orderNo}
                            onClick={() => void requestInvoice(order.orderNo, 1)}
                            className="text-xs font-bold text-ikea-blue hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {t("orders.requestReceipt")}
                          </button>
                          <button
                            type="button"
                            disabled={invoiceSubmitting === order.orderNo}
                            onClick={() => void requestInvoice(order.orderNo, 2)}
                            className="text-xs font-bold text-ikea-blue hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {t("orders.requestInvoice")}
                          </button>
                          {fulfillments[order.orderNo]?.afterSale ? null : (
                            <button
                              type="button"
                              disabled={afterSaleSubmitting}
                              onClick={() => setAfterSaleForm(order.orderNo)}
                              className="text-xs font-bold text-red-600 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {t("orders.requestAfterSale")}
                            </button>
                          )}
                        </>
                      ) : null}
                    </div>
                  </div>

                  {afterSaleForm === order.orderNo ? (
                    <div className="border-t border-ikea-gray-200 bg-ikea-gray-50 px-6 py-4">
                      <label className="text-xs font-bold">{t("orders.afterSaleType")}</label>
                      <select
                        value={afterSaleType}
                        onChange={(event) => setAfterSaleType(Number(event.target.value))}
                        className="mt-2 h-10 w-full border border-ikea-gray-200 bg-white px-3 text-sm outline-none"
                      >
                        <option value={1}>{t("orders.afterSaleTypeRefundOnly")}</option>
                        <option value={2}>{t("orders.afterSaleTypeReturnRefund")}</option>
                        <option value={3}>{t("orders.afterSaleTypeExchange")}</option>
                        <option value={4}>{t("orders.afterSaleTypeRepair")}</option>
                      </select>
                      <textarea
                        value={afterSaleReason}
                        onChange={(event) => setAfterSaleReason(event.target.value)}
                        placeholder={t("orders.afterSaleReasonPlaceholder")}
                        className="mt-2 min-h-20 w-full border border-ikea-gray-200 bg-white px-3 py-2 text-sm outline-none"
                      />
                      <div className="mt-3 flex gap-2">
                        <button
                          type="button"
                          disabled={afterSaleSubmitting}
                          onClick={() => void submitAfterSale(order.orderNo)}
                          className="rounded bg-ikea-blue px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
                        >
                          {t("orders.submitApplication")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setAfterSaleForm(null)}
                          className="text-xs font-bold text-ikea-muted hover:underline"
                        >
                          {t("orders.cancelAction")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </section>
              ))}
            </div>
          )}
        </div>
      </div>

      {paymentOrderNo ? (
        <div
          className="fixed inset-0 z-[100] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && paying !== paymentOrderNo) {
              setPaymentOrderNo(null)
            }
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="payment-method-title"
            className="w-full max-w-xl rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
          >
            <div className="flex items-start justify-between border-b border-ikea-gray-200 px-5 py-4 sm:px-6">
              <div>
                <h2 id="payment-method-title" className="text-lg font-bold">
                  {t("orders.paymentTitle")}
                </h2>
                <p className="mt-1 text-sm text-ikea-muted">{t("orders.paymentSubtitle")}</p>
              </div>
              <button
                type="button"
                aria-label={t("orders.closePayment")}
                disabled={paying === paymentOrderNo}
                onClick={() => setPaymentOrderNo(null)}
                className="rounded-full p-2 text-ikea-muted transition-colors hover:bg-ikea-gray-100 hover:text-ikea-black disabled:opacity-40"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 px-5 py-5 sm:grid-cols-3 sm:px-6">
              {PAYMENT_METHODS.filter((method) =>
                paymentOptions?.enabledMethods.includes(method.id),
              ).map((method) => {
                const selected = paymentMethod === method.id
                return (
                  <button
                    key={method.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={paying === paymentOrderNo}
                    onClick={() => setPaymentMethod(method.id)}
                    className={`min-h-24 rounded-xl border-2 p-3 text-left transition-all disabled:opacity-50 ${
                      selected
                        ? "border-ikea-blue bg-blue-50 shadow-sm"
                        : "border-ikea-gray-200 bg-white hover:border-ikea-blue/50"
                    }`}
                  >
                    <span
                      className={`block text-sm font-black tracking-tight ${method.badgeClassName}`}
                    >
                      {method.label}
                    </span>
                    <span className="mt-3 block text-xs text-ikea-muted">
                      {method.type === "card"
                        ? t("orders.paymentMethodCard")
                        : t("orders.paymentMethodWallet")}
                    </span>
                  </button>
                )
              })}
            </div>
            {!firstEnabledPaymentMethod ? (
              <p className="px-5 pb-5 text-sm text-red-600 sm:px-6">
                {t("orders.paymentUnavailable")}
              </p>
            ) : null}

            <div className="border-t border-ikea-gray-200 px-5 py-4 sm:px-6">
              {error ? (
                <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600">
                  {error}
                </div>
              ) : null}
              <div className="mb-4 flex items-center gap-2 text-xs text-ikea-muted">
                <ShieldCheck size={16} className="text-green-600" aria-hidden="true" />
                <span>{t("orders.paymentSecurity")}</span>
              </div>
              <button
                type="button"
                disabled={
                  paying === paymentOrderNo ||
                  !(paymentOptions?.enabledMethods.includes(paymentMethod) ?? false)
                }
                onClick={() => void payOrder(paymentOrderNo, paymentMethod)}
                className="h-12 w-full rounded-full bg-ikea-blue px-6 text-sm font-bold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {paying === paymentOrderNo ? t("orders.paying") : t("orders.paymentContinue")}
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {qrPayment ? (
        <div className="fixed inset-0 z-[110] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-6">
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="wallet-qr-title"
            className="w-full max-w-md rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
          >
            <div className="flex items-start justify-between border-b border-ikea-gray-200 px-5 py-4 sm:px-6">
              <div>
                <h2 id="wallet-qr-title" className="text-lg font-bold">
                  {t("orders.qrTitle", {
                    method:
                      PAYMENT_METHODS.find((method) => method.id === qrPayment.channel)?.label ??
                      qrPayment.channel,
                  })}
                </h2>
                <p className="mt-1 text-sm text-ikea-muted">
                  {t("orders.qrOrder", { no: qrPayment.orderNo })}
                </p>
              </div>
              <button
                type="button"
                aria-label={t("orders.closePayment")}
                onClick={() => {
                  setQrPayment(null)
                  setConfirmingOrderNo(null)
                }}
                className="rounded-full p-2 text-ikea-muted transition-colors hover:bg-ikea-gray-100 hover:text-ikea-black"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="px-6 py-6 text-center">
              <div className="mx-auto w-fit rounded-2xl border border-ikea-gray-200 bg-white p-4 shadow-sm">
                <QRCode value={qrPayment.code} size={224} level="M" />
              </div>
              <p className="mt-5 text-sm font-bold">{t("orders.qrScanHint")}</p>
              <p className="mt-2 text-xs leading-5 text-ikea-muted">{t("orders.qrSafetyHint")}</p>
              <div className="mt-5 flex items-center justify-center gap-2 text-xs text-ikea-muted">
                <span className="h-2 w-2 animate-pulse rounded-full bg-amber-500" />
                {confirmingOrderNo === qrPayment.orderNo
                  ? t("orders.qrChecking")
                  : t("orders.paymentPending")}
              </div>
            </div>
            <div className="border-t border-ikea-gray-200 px-5 py-4 sm:px-6">
              <button
                type="button"
                disabled={refreshingOrderNo === qrPayment.orderNo}
                onClick={() => void refreshPaymentStatus(qrPayment.orderNo)}
                className="h-12 w-full rounded-full bg-ikea-blue px-6 text-sm font-bold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {refreshingOrderNo === qrPayment.orderNo
                  ? t("orders.refreshingPaymentStatus")
                  : t("orders.qrPaidCheck")}
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  )
}
