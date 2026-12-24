import { h } from "preact"
import { useEffect, useMemo, useRef, useState } from "preact/hooks"
import {
  DEFAULT_ATTACHMENT_LIMITS,
  validateAttachments,
  newUuid,
  validateMediaSelection,
  type Attachment,
} from "@reprojs/sdk-utils"
import { parseRelatedIssueNumber } from "@reprojs/shared"
import type { GalleryItem, GalleryStore } from "./gallery/store"
import { GallerySheet } from "./wizard/gallery-sheet"
import { StepDetails } from "./wizard/step-details"
import { StepReview, type SummaryLine } from "./wizard/step-review"
import { SubmitToast } from "./wizard/submit-toast"
import { PrimaryButton, SecondaryButton, WizardHeader } from "./wizard/controls"

export interface ReporterSubmitResult {
  ok: boolean
  message?: string
}

interface ReporterProps {
  onClose: () => void
  onSubmit: (payload: {
    title: string
    description: string
    media: GalleryItem[]
    attachments: Attachment[]
    dwellMs: number
    honeypot: string
    relatedIssue?: string
    // One key per wizard submission, reused when the user resends after a
    // failure, so the server can drop the duplicate if the first try landed.
    idempotencyKey: string
  }) => Promise<ReporterSubmitResult>
  openedAt: number
  // Browsed on demand only ("Choose from gallery…"), never listed up front.
  gallery: GalleryStore | null
  // Media captured during this widget session. These are real GalleryItem
  // shapes but they are NOT in the store unless the user explicitly saved
  // them — the report attaches the blob it holds either way.
  sessionMedia: GalleryItem[]
  preselectedId?: string
  // Optional extra form fields. Undefined = all off.
  fields?: { relatedIssue: boolean } | undefined
  onCaptureNow: () => void
  onRecordNow: () => void
}

export const RELATED_ISSUE_HINT = "Enter an issue number like #123 or paste the issue link"

const STEPS = ["Details", "Review"] as const
type StepName = "details" | "review"
const STEP_INDEX: Record<StepName, number> = { details: 0, review: 1 }

export function Reporter({
  onClose,
  onSubmit,
  openedAt,
  gallery,
  sessionMedia,
  preselectedId,
  fields,
  onCaptureNow,
  onRecordNow,
}: ReporterProps) {
  const [step, setStep] = useState<StepName>("details")
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  // Raw text of the optional "Related GitHub issue" field. Sent verbatim
  // (trimmed) — the server extracts the number — but a value that cannot be
  // read as an issue reference at all is a typo, so it blocks the form
  // until fixed or cleared. Nothing here checks whether the issue exists:
  // the widget is anonymous and must not learn anything about the repo.
  const [relatedIssueText, setRelatedIssueText] = useState("")
  const showRelatedIssue = fields?.relatedIssue === true
  const relatedIssue = showRelatedIssue ? relatedIssueText.trim() : ""
  const relatedIssueNumber = relatedIssue ? parseRelatedIssueNumber(relatedIssue) : null
  const relatedIssueInvalid = relatedIssue !== "" && relatedIssueNumber === null
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const hpRef = useRef<HTMLInputElement>(null)
  const idempotencyKey = useRef<string | null>(null)
  // The post-success auto-close timer. Cleared on unmount so a widget torn
  // down (init() re-mount, close()) during the 1.5 s doesn't call a stale
  // onClose into a tree that no longer exists.
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    return () => {
      if (closeTimer.current) clearTimeout(closeTimer.current)
    }
  }, [])
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [attachmentErrors, setAttachmentErrors] = useState<string[]>([])
  // Saved items the user pulled in through the browse sheet. Kept separate
  // from sessionMedia so re-opening the sheet can hide what's already on offer.
  const [pickedFromGallery, setPickedFromGallery] = useState<GalleryItem[]>([])
  const [browsing, setBrowsing] = useState(false)
  const [selectedMediaIds, setSelectedMediaIds] = useState<string[]>(() =>
    preselectedId ? [preselectedId] : [],
  )
  const [mediaErrors, setMediaErrors] = useState<string[]>([])

  // What the picker offers: this flow's captures first, then anything pulled
  // in from the archive. Deduped because "Report with this" from the gallery
  // seeds sessionMedia with an item the sheet could also list.
  const mediaItems = useMemo<GalleryItem[]>(() => {
    const byId = new Map<string, GalleryItem>()
    for (const item of [...sessionMedia, ...pickedFromGallery]) byId.set(item.id, item)
    return [...byId.values()]
  }, [sessionMedia, pickedFromGallery])

  // preselectedId is seeded from props before mediaItems settles; if it names
  // nothing on offer, drop it so the Review summary can't claim more is
  // attached than handleSend actually submits.
  useEffect(() => {
    setSelectedMediaIds((prev) => prev.filter((id) => mediaItems.some((i) => i.id === id)))
  }, [mediaItems])

  useEffect(() => {
    // Restore whatever the host had set (e.g. its own modal's "hidden"), not
    // "" — clearing it unconditionally re-enabled scrolling behind host UI.
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  function handleBack() {
    if (step === "review") setStep("details")
  }
  function handleContinueFromDetails() {
    setStep("review")
  }

  // Runs validateMediaSelection on the would-be selection (not the current
  // one) so an over-limit toggle is rejected outright — the selection never
  // transiently exceeds the limit. Deselecting always shrinks the set, so it
  // can never be blocked; that's how a later valid toggle clears mediaErrors.
  function handleMediaToggle(id: string) {
    const isSelected = selectedMediaIds.includes(id)
    const nextIds = isSelected
      ? selectedMediaIds.filter((selectedId) => selectedId !== id)
      : [...selectedMediaIds, id]
    const chosen = mediaItems.filter((item) => nextIds.includes(item.id))
    const result = validateMediaSelection(
      chosen.map((item) => ({ kind: item.kind, sizeBytes: item.sizeBytes })),
    )
    if (!result.ok) {
      setMediaErrors(result.errors)
      return
    }
    setMediaErrors([])
    setSelectedMediaIds(nextIds)
  }

  // Items arrive from the sheet already intended for this report, so they are
  // selected on the way in — but only as far as the per-report limit allows.
  // Validating the whole prospective selection (not each item in turn) keeps
  // the same all-or-nothing rule handleMediaToggle uses.
  function handleGalleryAdd(items: GalleryItem[]) {
    setBrowsing(false)
    if (items.length === 0) return
    const nextIds = [...selectedMediaIds, ...items.map((item) => item.id)]
    const chosen = [...mediaItems, ...items].filter((item) => nextIds.includes(item.id))
    const result = validateMediaSelection(
      chosen.map((item) => ({ kind: item.kind, sizeBytes: item.sizeBytes })),
    )
    // Still add them to the picker on failure — the user asked for them, and
    // leaving them visible-but-unselected lets them swap one out by hand
    // rather than re-opening the sheet.
    setPickedFromGallery((prev) => [...prev, ...items])
    if (!result.ok) {
      setMediaErrors(result.errors)
      return
    }
    setMediaErrors([])
    setSelectedMediaIds(nextIds)
  }

  function handleAttachmentsAdd(files: File[]) {
    const result = validateAttachments(files, attachments, DEFAULT_ATTACHMENT_LIMITS)
    if (result.accepted.length > 0) {
      // No previewUrl on web: thumbnails render straight from the blob via
      // BlobImage, since a blob: URL in <img src> is refused by host CSPs
      // that omit `blob:` from img-src. (The Expo SDK still populates
      // previewUrl with a file:// uri — see @reprojs/expo provider.)
      setAttachments((prev) => [...prev, ...result.accepted])
    }
    if (result.rejected.length > 0) {
      setAttachmentErrors(
        result.rejected.map(
          (r) =>
            `${r.filename}: ${
              r.reason === "too-large"
                ? "too large"
                : r.reason === "denied-mime"
                  ? "file type not allowed"
                  : r.reason === "count-exceeded"
                    ? "too many files (max 5)"
                    : r.reason === "total-exceeded"
                      ? "total budget exceeded"
                      : "couldn't read file"
            }`,
        ),
      )
    } else {
      setAttachmentErrors([])
    }
  }

  function handleAttachmentRemove(id: string) {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }

  // Paste-to-attach: while the user is on the Details step, intercept paste
  // events that carry image data (e.g. a screenshot copied to clipboard) and
  // route them into the attachment list. Plain-text pastes (into the title /
  // description fields) carry no image items, so they pass through unchanged.
  useEffect(() => {
    if (step !== "details") return undefined
    function onPaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items
      if (!items) return
      const images: File[] = []
      for (const item of items) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile()
          if (!f) continue
          // Clipboard images often arrive as `image.png` with no useful name.
          // Stamp a unique name so multiple pastes don't appear identical and
          // so the server's storage key is distinguishable.
          const ext = (item.type.split("/")[1] ?? "png").toLowerCase()
          const renamed = new File([f], `pasted-${Date.now()}.${ext}`, { type: item.type })
          images.push(renamed)
        }
      }
      if (images.length === 0) return
      e.preventDefault()
      handleAttachmentsAdd(images)
    }
    document.addEventListener("paste", onPaste)
    return () => document.removeEventListener("paste", onPaste)
  }, [step, attachments])

  async function handleSend() {
    if (!title.trim() || relatedIssueInvalid || submitting || success) return
    setSubmitting(true)
    setSubmitError(null)
    const media = mediaItems.filter((item) => selectedMediaIds.includes(item.id))
    // onSubmit wraps snapshotting, gzip and the network round-trip. Any of
    // those can throw (missing browser API, serialization error) — if that
    // escaped, `submitting` would never reset and the spinner would hang
    // with Back disabled. Fail into the error card instead.
    let res: ReporterSubmitResult
    try {
      res = await onSubmit({
        title: title.trim(),
        description: description.trim(),
        media,
        attachments,
        dwellMs: Math.max(0, Math.round(performance.now() - openedAt)),
        honeypot: hpRef.current?.value ?? "",
        idempotencyKey: (idempotencyKey.current ??= newUuid()),
        ...(relatedIssue ? { relatedIssue } : {}),
      })
    } catch (err) {
      res = {
        ok: false,
        message: err instanceof Error && err.message ? err.message : "Something went wrong.",
      }
    } finally {
      setSubmitting(false)
    }
    if (res.ok) {
      setSuccess(true)
      closeTimer.current = setTimeout(onClose, 1500)
    } else {
      setSubmitError(res.message ?? "Something went wrong.")
    }
  }

  const summary = useMemo<SummaryLine[]>(() => {
    const lines: SummaryLine[] = [{ label: "Title & description" }]
    // Derive the count from mediaItems ∩ selectedMediaIds — the same
    // resolved set handleSend submits — rather than selectedMediaIds.length
    // directly, so a stale/pruned-but-not-yet-reconciled id can never make
    // the summary claim more is attached than actually uploads.
    const resolvedMediaCount = mediaItems.filter((item) =>
      selectedMediaIds.includes(item.id),
    ).length
    if (resolvedMediaCount > 0) {
      lines.push({ label: "Media", hint: `${resolvedMediaCount} selected` })
    }
    lines.push({ label: "Console, network & breadcrumbs" })
    lines.push({ label: "Environment info" })
    if (attachments.length > 0) {
      lines.push({ label: "Additional attachments", hint: String(attachments.length) })
    }
    if (relatedIssueNumber !== null) {
      lines.push({ label: "Related issue", hint: `#${relatedIssueNumber}` })
    }
    return lines
  }, [mediaItems, selectedMediaIds, attachments.length, relatedIssueNumber])

  const headerProps = {
    eyebrow: "Repro",
    title: "Report a bug",
    steps: STEPS,
    current: STEP_INDEX[step],
    onClose,
  }

  const body =
    step === "details"
      ? h(StepDetails, {
          title,
          description,
          attachments,
          attachmentErrors,
          mediaItems,
          selectedMediaIds,
          mediaErrors,
          onTitleChange: setTitle,
          onDescriptionChange: setDescription,
          relatedIssue: showRelatedIssue
            ? {
                value: relatedIssueText,
                error: relatedIssueInvalid ? RELATED_ISSUE_HINT : null,
                onChange: setRelatedIssueText,
              }
            : undefined,
          onAttachmentsAdd: handleAttachmentsAdd,
          onAttachmentRemove: handleAttachmentRemove,
          onMediaToggle: handleMediaToggle,
          onBrowseGallery: gallery ? () => setBrowsing(true) : undefined,
          onCaptureNow,
          onRecordNow,
        })
      : h(StepReview, { summary, error: success ? null : submitError })

  const primary =
    step === "details"
      ? h(PrimaryButton, {
          label: "Continue",
          onClick: handleContinueFromDetails,
          disabled: !title.trim() || relatedIssueInvalid,
        })
      : h(PrimaryButton, {
          label: success ? "Sent" : "Send report",
          onClick: handleSend,
          disabled: !title.trim() || relatedIssueInvalid || success,
          loading: submitting,
        })

  return h(
    "div",
    { class: "ft-wizard" },
    h(WizardHeader, headerProps),
    body,
    browsing && gallery
      ? h(GallerySheet, {
          store: gallery,
          excludeIds: mediaItems.map((item) => item.id),
          onAdd: handleGalleryAdd,
          onCancel: () => setBrowsing(false),
        })
      : null,
    h(SubmitToast, { visible: submitting, attachmentCount: attachments.length }),
    h(
      "footer",
      { class: "ft-wizard-footer" },
      h(SecondaryButton, {
        label: "Back",
        onClick: handleBack,
        disabled: submitting || step === "details",
      }),
      h("input", {
        ref: hpRef,
        name: "website",
        type: "text",
        tabIndex: -1,
        autoComplete: "off",
        "aria-hidden": "true",
        style: {
          position: "absolute",
          left: "-9999px",
          top: "-9999px",
          width: 1,
          height: 1,
          opacity: 0,
          pointerEvents: "none",
        },
      }),
      primary,
    ),
  )
}
