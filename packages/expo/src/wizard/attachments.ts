import {
  validateAttachments,
  type Attachment,
  type AttachmentLimits,
  type ValidationFailure,
} from "@reprojs/sdk-utils"

export interface PickedValidation {
  accepted: Attachment[]
  rejected: ValidationFailure[]
}

/**
 * Run the shared attachment rules over what the picker returned, keeping
 * each accepted entry tied to the file it came from.
 *
 * `validateAttachments` returns only the accepted files, with no pointer back
 * to its input, so its output cannot be matched to the picker's by position
 * (one rejection shifts everything after it) or by filename (camera-roll
 * names repeat). Each file is therefore validated on its own, against the
 * files already attached plus the ones accepted before it in this pick, which
 * gives the same count / total-size decisions as a single call.
 *
 * The candidate is a duck-typed `{ name, size, type }`: React Native's Blob
 * polyfill rejects ArrayBuffer parts, so a real `File` cannot be built here.
 */
export function validatePicked(
  picked: readonly Attachment[],
  existing: readonly Attachment[],
  limits: AttachmentLimits,
): PickedValidation {
  const accepted: Attachment[] = []
  const rejected: ValidationFailure[] = []
  for (const source of picked) {
    const result = validateAttachments(
      [{ name: source.filename, size: source.size, type: source.mime }],
      [...existing, ...accepted],
      limits,
    )
    for (const a of result.accepted) {
      // The validated metadata and fresh id, with the picker's real blob and
      // the file:// uri (previewUrl) the upload reads from.
      accepted.push({ ...a, blob: source.blob, previewUrl: source.previewUrl })
    }
    rejected.push(...result.rejected)
  }
  return { accepted, rejected }
}
