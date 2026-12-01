"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { SiteImage } from "@/components/SiteImage"
import { useAuth } from "@/lib/auth"
import { Breadcrumbs } from "@/components/Breadcrumbs"
import { apiJson, type Cart, type OrderResponse, type PaymentOptions } from "@/lib/api"
import { formatPrice } from "@/lib/catalog-format"
import {
  isSingaporePostalCode,
  readShippingAddresses,
  type ShippingAddress,
} from "@/lib/address-book"
import { useShippingQuote } from "@/hooks/useShippingQuote"
import { PAYMENT_METHODS, type PaymentMethodId } from "@/lib/payment-methods"
import { SITE_SCOPE } from "@/lib/site-scope"
import { getReferralCode } from "@/lib/referral"

interface CouponView {
  id: number
  code: string
  name: string
  type: number
  value: number
  minAmount: number
  status: number
  discountAmount: number
}

interface MarketingAccount {
  points: number
  balance: number
  coupons: CouponView[]
}

export function CheckoutPanel() {
  const { t } = useTranslation()
  const router = useRouter()
  const { user, ready } = useAuth()
  const [cart, setCart] = useState<Cart | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [marketing, setMarketing] = useState<MarketingAccount | null>(null)
  const [usePoints, setUsePoints] = useState(0)
  const [useBalance, setUseBalance] = useState(0)
  const [referralCode, setReferralCode] = useState<string | null>(null)
  const [form, setForm] = useState({
    customer: "",
    phone: "",
    postalCode: "",
    detail: "",
  })
  const [savedAddresses, setSavedAddresses] = useState<ShippingAddress[]>([])
  const [selectedAddressId, setSelectedAddressId] = useState("")
  const [paymentOptions, setPaymentOptions] = useState<PaymentOptions | null>(null)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethodId | null>(null)
  const [paymentLoading, setPaymentLoading] = useState(true)
  const shipping = useShippingQuote()

  useEffect(() => {
    const addresses = readShippingAddresses()
    setSavedAddresses(addresses)
    const preferred = addresses.find((address) => address.isDefault) ?? addresses[0]
    if (preferred) {
      setSelectedAddressId(preferred.id)
      setForm({
        customer: preferred.name,
        phone: preferred.phone,
        postalCode: preferred.postalCode,
        detail: preferred.detail,
      })
    }
  }, [])

  const applySavedAddress = (addressId: string) => {
    setSelectedAddressId(addressId)
    if (!addressId) {
      setForm({ customer: "", phone: "", postalCode: "", detail: "" })
      return
    }
    const address = savedAddresses.find((item) => item.id === addressId)
    if (!address) return
    setForm({
      customer: address.name,
      phone: address.phone,
      postalCode: address.postalCode,
      detail: address.detail,
    })
  }

  useEffect(() => {
    if (!ready) return
    if (!user) {
      setLoading(false)
      return
    }

    let cancelled = false
    const loadCart = async () => {
      setLoading(true)
      setError(null)
      try {
        const data = await apiJson<Cart>("/cart")
        if (!cancelled) setCart(data)
      } catch (ex) {
        if (!cancelled) {
          setError(ex instanceof Error ? ex.message : t("checkout.loadFailed"))
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void loadCart()
    return () => {
      cancelled = true
    }
  }, [ready, user, t])

  useEffect(() => {
    if (!ready || user || typeof window === "undefined") return
    window.sessionStorage.setItem("buzud_auth_return_to", window.location.pathname)
  }, [ready, user])

  useEffect(() => {
    if (!ready || !user) return
    let cancelled = false
    const loadMarketing = async () => {
      try {
        const data = await apiJson<MarketingAccount>("/marketing/account")
        if (!cancelled) setMarketing(data)
      } catch {
        if (!cancelled) setMarketing({ points: 0, balance: 0, coupons: [] })
      }
    }
    void loadMarketing()
    return () => {
      cancelled = true
    }
  }, [ready, user])

  useEffect(() => {
    if (!ready || !user) return
    const code = getReferralCode()
    if (!code) return
    let cancelled = false
    apiJson<{ eligible: boolean }>(`/referrals/offer?code=${encodeURIComponent(code)}`)
      .then((offer) => {
        if (!cancelled) setReferralCode(offer.eligible ? code : null)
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
    setPaymentLoading(true)
    apiJson<PaymentOptions>("/payment/options")
      .then((options) => {
        if (cancelled) return
        setPaymentOptions(options)
        const firstEnabled = PAYMENT_METHODS.find((method) =>
          options.enabledMethods.includes(method.id),
        )
        setPaymentMethod(firstEnabled?.id ?? null)
      })
      .catch(() => {
        if (cancelled) return
        setPaymentOptions(null)
        setPaymentMethod(null)
      })
      .finally(() => {
        if (!cancelled) setPaymentLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [ready, user])

  const items = cart?.items ?? []
  const subtotal = items.reduce((sum, item) => sum + (item.product.price ?? 0) * item.quantity, 0)
  const totalQuantity = items.reduce((sum, item) => sum + item.quantity, 0)
  const hasUnavailable = items.some((item) => item.sellable === false)
  const referralDiscount = referralCode ? Math.floor(Math.round(subtotal * 100) * 0.05) / 100 : 0
  const pointDiscount = Math.min(usePoints, marketing?.points ?? 0) * 0.01
  const balanceUsed = Math.max(0, Math.min(useBalance, marketing?.balance ?? 0))
  const discount =
    referralDiscount +
    Math.max(0, Math.min(subtotal - referralDiscount, pointDiscount + balanceUsed))
  const deliveryFee = shipping.quote?.deliveryFee ?? 0
  const total = subtotal + deliveryFee - discount

  const update = (key: keyof typeof form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }))
  }

  const submit = async () => {
    if (!cart || cart.items.length === 0) {
      setError(t("checkout.emptyCart"))
      return
    }
    if (hasUnavailable) {
      setError(t("cart.unavailableItems"))
      return
    }
    if (
      !form.customer.trim() ||
      !form.phone.trim() ||
      !form.postalCode.trim() ||
      !form.detail.trim()
    ) {
      setError(t("checkout.incomplete"))
      return
    }
    if (!isSingaporePostalCode(form.postalCode)) {
      setError(t("checkout.invalidPostalCode"))
      return
    }
    if (!shipping.quote) {
      setError(t("checkout.shippingUnavailable"))
      return
    }
    if (!paymentOptions || paymentOptions.mockOnly || !paymentMethod) {
      setError(t("checkout.paymentUnavailable"))
      return
    }

    setSubmitting(true)
    setError(null)
    try {
      if (!user) {
        router.push("/zh/profile/login/")
        return
      }
      const order = await apiJson<OrderResponse>("/orders", {
        method: "POST",
        body: JSON.stringify({
          fromCart: true,
          siteScope: SITE_SCOPE,
          usePoints,
          useBalance,
          referralCode,
          customer: form.customer.trim(),
          phone: form.phone.trim(),
          address: `${form.postalCode.trim()} ${form.detail.trim()}`,
          remark: "",
        }),
      })
      router.replace(
        `/zh/profile/my-orders/?created=${encodeURIComponent(order.orderNo)}&pay=${encodeURIComponent(
          paymentMethod,
        )}`,
      )
    } catch (ex) {
      setError(ex instanceof Error ? ex.message : t("checkout.submitFailed"))
    } finally {
      setSubmitting(false)
    }
  }

  if (!ready) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-sm text-ikea-muted">
        {t("checkout.entering")}
      </div>
    )
  }

  if (!user) {
    return (
      <div className="font-ikea min-h-screen bg-ikea-gray-100 text-ikea-black">
        <div className="max-w-page mx-auto px-5 py-10 lg:px-10">
          <Breadcrumbs currentLabel={t("checkout.breadcrumb")} />
          <div className="mx-auto mt-10 max-w-xl rounded bg-white p-8 text-center">
            <h1 className="text-xl font-bold leading-8">{t("checkout.loginRequiredTitle")}</h1>
            <p className="mt-4 text-sm leading-relaxed text-ikea-muted">
              {t("checkout.loginRequiredBody")}
            </p>
            <Link
              href="/zh/profile/login/"
              className="i-btn i-btn--primary mt-8 inline-flex h-11 items-center justify-center px-8 text-sm font-bold text-white"
            >
              {t("checkout.loginRequiredAction")}
            </Link>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="font-ikea min-h-screen bg-ikea-gray-100 text-ikea-black">
      <div className="max-w-page mx-auto px-5 py-10 lg:px-10">
        <Breadcrumbs currentLabel={t("checkout.breadcrumb")} />

        <h1 className="text-2xl font-bold leading-9">{t("checkout.title")}</h1>

        <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_380px]">
          <div className="space-y-6">
            <div className="flex items-center gap-2 text-xs font-bold">
              <span className="text-ikea-blue">1 {t("checkout.stepShipping")}</span>
              <span className="text-ikea-gray-300">›</span>
              <span className="text-ikea-muted">2 {t("checkout.stepDelivery")}</span>
              <span className="text-ikea-gray-300">›</span>
              <span className="text-ikea-muted">3 {t("checkout.stepPayment")}</span>
            </div>

            <section className="bg-white p-6">
              <h2 className="text-base font-bold">{t("checkout.stepShipping")}</h2>
              {savedAddresses.length > 0 ? (
                <select
                  value={selectedAddressId}
                  onChange={(event) => applySavedAddress(event.target.value)}
                  className="mt-4 h-11 w-full border border-ikea-gray-200 bg-white px-4 text-sm outline-none focus:border-ikea-blue"
                >
                  <option value="">{t("checkout.manualAddress")}</option>
                  {savedAddresses.map((address) => (
                    <option key={address.id} value={address.id}>
                      {address.name} · {address.phone} · {address.postalCode} {address.detail}
                      {address.isDefault ? ` (${t("address.default")})` : ""}
                    </option>
                  ))}
                </select>
              ) : null}
              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <input
                  value={form.customer}
                  onChange={(event) => update("customer", event.target.value)}
                  placeholder={t("checkout.customerPlaceholder")}
                  className="h-11 border border-ikea-gray-200 px-4 text-sm outline-none focus:border-ikea-blue"
                />
                <input
                  value={form.phone}
                  onChange={(event) => update("phone", event.target.value)}
                  placeholder={t("checkout.phonePlaceholder")}
                  className="h-11 border border-ikea-gray-200 px-4 text-sm outline-none focus:border-ikea-blue"
                />
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="postal-code"
                  maxLength={6}
                  value={form.postalCode}
                  onChange={(event) =>
                    update("postalCode", event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  placeholder={t("checkout.postalCodePlaceholder")}
                  className="h-11 border border-ikea-gray-200 px-4 text-sm outline-none focus:border-ikea-blue sm:col-span-2"
                />
                <input
                  value={form.detail}
                  onChange={(event) => update("detail", event.target.value)}
                  placeholder={t("checkout.detailPlaceholder")}
                  className="h-11 border border-ikea-gray-200 px-4 text-sm outline-none focus:border-ikea-blue sm:col-span-2"
                />
              </div>
            </section>

            <section className="bg-white p-6">
              <h2 className="text-base font-bold">{t("checkout.stepDelivery")}</h2>
              <label className="mt-4 flex cursor-pointer items-center justify-between rounded-lg border border-ikea-gray-200 p-4">
                <span className="flex items-center gap-3">
                  <input type="radio" name="delivery" defaultChecked className="accent-ikea-blue" />
                  <span>
                    <span className="block text-sm font-bold">
                      {shipping.quote?.carrier ?? "J&T Express Singapore"} ·{" "}
                      {t("checkout.standardDelivery")}
                    </span>
                    <span className="mt-0.5 block text-xs text-ikea-muted">
                      {t("checkout.standardDeliveryHint")}
                    </span>
                    <span className="mt-1 block text-xs text-ikea-muted">
                      {t("checkout.etaHint")}{" "}
                      <Link
                        href="/zh/customer-service/services/aftersales/"
                        className="font-bold text-ikea-blue hover:underline"
                      >
                        {t("checkout.returnsHint")}
                      </Link>
                    </span>
                  </span>
                </span>
                <span className="text-sm font-bold">
                  {shipping.loading
                    ? t("checkout.shippingLoading")
                    : shipping.quote
                      ? formatPrice(deliveryFee)
                      : "—"}
                </span>
              </label>
            </section>

            <section className="bg-white p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-base font-bold">{t("checkout.stepPayment")}</h2>
                  <p className="mt-1 text-xs leading-5 text-ikea-muted">
                    {t("orders.paymentSubtitle")}
                  </p>
                </div>
                {paymentOptions?.provider === "yeahpay" ? (
                  <span className="rounded-full bg-green-50 px-3 py-1 text-[11px] font-bold text-green-700">
                    {t("checkout.securePayment")}
                  </span>
                ) : null}
              </div>

              {paymentLoading ? (
                <p className="mt-4 text-sm text-ikea-muted">{t("checkout.paymentLoading")}</p>
              ) : paymentOptions &&
                !paymentOptions.mockOnly &&
                paymentOptions.provider !== "unavailable" &&
                paymentOptions.enabledMethods.length > 0 ? (
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {PAYMENT_METHODS.filter((method) =>
                    paymentOptions.enabledMethods.includes(method.id),
                  ).map((method) => {
                    const selected = paymentMethod === method.id
                    return (
                      <button
                        key={method.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setPaymentMethod(method.id)}
                        className={`min-h-20 rounded-xl border-2 p-3 text-left transition-colors ${
                          selected
                            ? "border-ikea-blue bg-blue-50"
                            : "border-ikea-gray-200 hover:border-ikea-blue/50"
                        }`}
                      >
                        <span className={`block text-sm font-black ${method.badgeClassName}`}>
                          {method.label}
                        </span>
                        <span className="mt-2 block text-xs text-ikea-muted">
                          {method.type === "card"
                            ? t("orders.paymentMethodCard")
                            : t("orders.paymentMethodWallet")}
                        </span>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <p className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-600">
                  {t("checkout.paymentUnavailable")}
                </p>
              )}
            </section>
          </div>

          <aside className="h-fit bg-white p-6">
            <h2 className="text-base font-bold">{t("checkout.orderSummary")}</h2>

            {loading ? (
              <p className="py-10 text-center text-sm text-ikea-muted">{t("checkout.loading")}</p>
            ) : items.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-sm text-ikea-muted">{t("checkout.empty")}</p>
                <Link
                  href="/zh/all-products/"
                  className="mt-3 inline-block text-sm font-bold text-ikea-blue hover:underline"
                >
                  {t("checkout.browseProducts")}
                </Link>
              </div>
            ) : (
              <>
                <div className="mt-4 space-y-4">
                  {items.map(({ product, quantity, sellable }) => (
                    <div key={product.id} className="flex gap-3">
                      <SiteImage
                        src={product.image}
                        alt={product.name}
                        className="h-16 w-16 shrink-0 bg-white"
                        imgClassName="h-full w-full object-contain object-[50%_20%]"
                      />
                      <div className="flex flex-1 flex-col">
                        <span className="line-clamp-1 text-sm font-bold">{product.name}</span>
                        <span className="mt-0.5 text-xs text-ikea-muted">
                          {t("checkout.quantity", { count: quantity })}
                        </span>
                        <span className="mt-auto text-sm font-bold">
                          {formatPrice((product.price ?? 0) * quantity)}
                        </span>
                        {sellable === false ? (
                          <span className="mt-1 text-xs font-bold text-amber-700">
                            {t("product.notReadyForSale")}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>

                {user ? (
                  <div className="mt-6 space-y-3 border-t border-ikea-gray-200 pt-4">
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-xs font-bold text-ikea-muted">
                          {t("checkout.points", { count: marketing?.points ?? 0 })}
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={marketing?.points ?? 0}
                          value={usePoints}
                          onChange={(event) => setUsePoints(Number(event.target.value))}
                          className="mt-1 h-10 w-full border border-ikea-gray-200 px-3 text-sm outline-none focus:border-ikea-blue"
                        />
                      </label>
                      <label className="block">
                        <span className="text-xs font-bold text-ikea-muted">
                          {t("checkout.balance", {
                            value: formatPrice(marketing?.balance ?? 0),
                          })}
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={marketing?.balance ?? 0}
                          step="0.01"
                          value={useBalance}
                          onChange={(event) => setUseBalance(Number(event.target.value))}
                          className="mt-1 h-10 w-full border border-ikea-gray-200 px-3 text-sm outline-none focus:border-ikea-blue"
                        />
                      </label>
                    </div>
                  </div>
                ) : null}

                <div className="mt-6 space-y-2 border-t border-ikea-gray-200 pt-4 text-sm">
                  {referralCode ? (
                    <div className="flex justify-between text-ikea-blue">
                      <span>{t("checkout.referralDiscount")}</span>
                      <span>-{formatPrice(referralDiscount)}</span>
                    </div>
                  ) : null}
                  <div className="flex justify-between">
                    <span className="text-ikea-muted">{t("checkout.subtotal")}</span>
                    <span>{formatPrice(subtotal)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-ikea-muted">{t("checkout.deliveryFee")}</span>
                    <span>
                      {shipping.loading
                        ? t("checkout.shippingLoading")
                        : shipping.quote
                          ? formatPrice(deliveryFee)
                          : "—"}
                    </span>
                  </div>
                  {discount > 0 ? (
                    <div className="flex justify-between text-green-700">
                      <span>{t("checkout.discount")}</span>
                      <span>-{formatPrice(discount)}</span>
                    </div>
                  ) : null}
                  <div className="flex justify-between border-t border-ikea-gray-200 pt-3 text-base font-bold">
                    <span>{t("checkout.total")}</span>
                    <span>{formatPrice(total)}</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void submit()}
                  disabled={
                    submitting ||
                    loading ||
                    shipping.loading ||
                    !shipping.quote ||
                    paymentLoading ||
                    !paymentOptions ||
                    paymentOptions.mockOnly ||
                    !paymentMethod ||
                    hasUnavailable ||
                    totalQuantity === 0
                  }
                  className="i-btn i-btn--primary mt-6 h-11 w-full text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {submitting ? t("checkout.submitting") : t("checkout.submitAndPay")}
                </button>
                <p className="mt-3 text-center text-xs text-ikea-muted">
                  {t("checkout.submitAndPayHint")}
                </p>
                {shipping.error ? (
                  <p className="mt-3 text-center text-xs text-red-600">
                    {t("checkout.shippingUnavailable")}
                  </p>
                ) : null}
                {hasUnavailable ? (
                  <p className="mt-3 text-center text-xs text-amber-700">
                    {t("cart.unavailableItems")}
                  </p>
                ) : null}
              </>
            )}

            {error ? (
              <p className="mt-4 rounded bg-red-50 px-4 py-3 text-center text-xs text-red-600">
                {error}
              </p>
            ) : null}
          </aside>
        </div>
      </div>
    </div>
  )
}
