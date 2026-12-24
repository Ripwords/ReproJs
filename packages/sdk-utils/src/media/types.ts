export type MediaKind = "image" | "video"

export interface TrimRange {
  startMs: number
  endMs: number
}

export interface MediaLimits {
  maxCount: number
  imageMaxBytes: number
  videoMaxBytes: number
  /** Cap on the combined size of all selected items. Omit to skip the check. */
  totalMaxBytes?: number
}

export const MEDIA_LIMITS: Required<MediaLimits> = {
  maxCount: 3,
  imageMaxBytes: 10 * 1024 * 1024,
  videoMaxBytes: 100 * 1024 * 1024,
  // The intake API rejects any request over 150 MB (INTAKE_MAX_BYTES). 120 MB
  // of media leaves room for user attachments (25 MB), replay and logs.
  totalMaxBytes: 120 * 1024 * 1024,
}
