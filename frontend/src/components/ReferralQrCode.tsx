"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import QRCode from "react-qr-code"

interface ReferralQrCodeProps {
  url: string
}

/** A downloadable QR image containing the exact storefront referral URL. */
export function ReferralQrCode({ url }: ReferralQrCodeProps) {
  const { t } = useTranslation()
  const svgContainer = useRef<HTMLDivElement>(null)
  const [absoluteUrl, setAbsoluteUrl] = useState("")
  const [notice, setNotice] = useState("")

  useEffect(() => {
    setAbsoluteUrl(url ? new URL(url, window.location.origin).toString() : "")
  }, [url])

  const createPng = async (): Promise<Blob> => {
    const svg = svgContainer.current?.querySelector("svg")
    if (!svg) throw new Error("QR code is unavailable")

    const serialized = new XMLSerializer().serializeToString(svg)
    const source = serialized.includes("xmlns=")
      ? serialized
      : serialized.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')
    const sourceUrl = URL.createObjectURL(new Blob([source], { type: "image/svg+xml" }))
    const image = new Image()
    try {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve()
        image.onerror = () => reject(new Error("QR image could not be rendered"))
        image.src = sourceUrl
      })
      const canvas = document.createElement("canvas")
      canvas.width = 512
      canvas.height = 512
      const context = canvas.getContext("2d")
      if (!context) throw new Error("Canvas is unavailable")
      context.fillStyle = "#ffffff"
      context.fillRect(0, 0, 512, 512)
      context.imageSmoothingEnabled = false
      context.drawImage(image, 40, 40, 432, 432)
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("QR image could not be saved"))),
          "image/png",
        )
      })
    } finally {
      URL.revokeObjectURL(sourceUrl)
    }
  }

  const download = (blob: Blob) => {
    const downloadUrl = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = downloadUrl
    link.download = "chung-yip-referral-qr.png"
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000)
  }

  const saveQr = async () => {
    try {
      download(await createPng())
      setNotice(t("referral.qrSaved"))
    } catch {
      setNotice(t("referral.qrFailed"))
    }
  }

  const shareQr = async () => {
    try {
      const blob = await createPng()
      const file = new File([blob], "chung-yip-referral-qr.png", { type: "image/png" })
      let canShareImage = false
      try {
        canShareImage =
          typeof navigator.share === "function" && Boolean(navigator.canShare?.({ files: [file] }))
      } catch {
        // Some browsers expose canShare but reject file capability checks.
      }
      if (canShareImage) {
        try {
          await navigator.share({
            files: [file],
            title: t("referral.shareTitle"),
            text: t("referral.purchaseShareText"),
            url: absoluteUrl,
          })
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return
          download(blob)
          setNotice(t("referral.qrSaved"))
        }
      } else {
        download(blob)
        setNotice(t("referral.qrSaved"))
      }
    } catch {
      setNotice(t("referral.qrFailed"))
    }
  }

  if (!absoluteUrl) return null

  return (
    <div className="rounded-lg border border-ikea-gray-200 bg-ikea-gray-50 p-5">
      <h3 className="text-sm font-bold">{t("referral.qrTitle")}</h3>
      <p className="mt-1 text-xs leading-5 text-ikea-muted">{t("referral.qrHint")}</p>
      <div
        ref={svgContainer}
        role="img"
        aria-label={t("referral.qrAlt")}
        className="mt-4 inline-flex rounded-lg bg-white p-4"
      >
        <QRCode value={absoluteUrl} size={180} bgColor="#ffffff" fgColor="#111111" />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void shareQr()}
          className="i-btn i-btn--primary h-10 px-4 text-xs font-bold text-white"
        >
          {t("referral.qrShare")}
        </button>
        <button
          type="button"
          onClick={() => void saveQr()}
          className="i-btn i-btn--secondary h-10 px-4 text-xs font-bold"
        >
          {t("referral.qrDownload")}
        </button>
      </div>
      {notice ? (
        <p role="status" className="mt-3 text-xs text-ikea-muted">
          {notice}
        </p>
      ) : null}
    </div>
  )
}
