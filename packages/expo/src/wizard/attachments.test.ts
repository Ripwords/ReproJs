import { test, expect } from "bun:test"
import type { Attachment, AttachmentLimits } from "@reprojs/sdk-utils"
import { validatePicked } from "./attachments"

const LIMITS: AttachmentLimits = { maxCount: 5, maxFileBytes: 1000, maxTotalBytes: 2500 }

function picked(filename: string, size: number, mime = "image/png"): Attachment {
  return {
    id: `picker-${filename}-${size}`,
    blob: new Blob([], { type: mime }),
    filename,
    mime,
    size,
    isImage: mime.startsWith("image/"),
    // What the upload actually reads on a phone.
    previewUrl: `file:///picked/${filename}-${size}`,
  }
}

const pairs = (list: Attachment[]) => list.map((a) => [a.filename, a.previewUrl])

// The accepted list used to be re-paired with the picker output by position.
// The validator only returns the accepted files, so after one rejection every
// later file was uploaded from its neighbour's uri under its own name.
test("a rejected file in the middle does not shift the uris of the files after it", () => {
  const result = validatePicked(
    [picked("a.png", 100), picked("huge.png", 5000), picked("c.png", 300)],
    [],
    LIMITS,
  )
  expect(pairs(result.accepted)).toEqual([
    ["a.png", "file:///picked/a.png-100"],
    ["c.png", "file:///picked/c.png-300"],
  ])
  expect(result.accepted.map((a) => a.size)).toEqual([100, 300])
  expect(result.rejected).toEqual([{ filename: "huge.png", reason: "too-large" }])
})

test("a rejected first file does not hand its uri to the second", () => {
  const result = validatePicked([picked("run.exe", 10), picked("ok.png", 20)], [], LIMITS)
  expect(pairs(result.accepted)).toEqual([["ok.png", "file:///picked/ok.png-20"]])
  expect(result.rejected).toEqual([{ filename: "run.exe", reason: "denied-mime" }])
})

// Camera-roll screenshots often share a filename, so a name is no identity.
test("files with the same name keep their own uri", () => {
  const result = validatePicked(
    [picked("IMG_0001.png", 100), picked("IMG_0001.png", 0), picked("IMG_0001.png", 300)],
    [],
    LIMITS,
  )
  expect(pairs(result.accepted)).toEqual([
    ["IMG_0001.png", "file:///picked/IMG_0001.png-100"],
    ["IMG_0001.png", "file:///picked/IMG_0001.png-300"],
  ])
  expect(result.rejected).toEqual([{ filename: "IMG_0001.png", reason: "unreadable" }])
})

test("count and total limits include files already attached and earlier files in the same pick", () => {
  const existing = [picked("old1.png", 900), picked("old2.png", 900)]
  // 1800 used of 2500: 600 fits (2400), the next 600 does not, 100 fits (2500).
  const result = validatePicked(
    [picked("b.png", 600), picked("c.png", 600), picked("d.png", 100)],
    existing,
    LIMITS,
  )
  expect(pairs(result.accepted)).toEqual([
    ["b.png", "file:///picked/b.png-600"],
    ["d.png", "file:///picked/d.png-100"],
  ])
  expect(result.rejected).toEqual([{ filename: "c.png", reason: "total-exceeded" }])

  const full = validatePicked(
    [picked("x.png", 1), picked("y.png", 1)],
    [1, 2, 3, 4].map((n) => picked(`e${n}.png`, 1)),
    LIMITS,
  )
  expect(pairs(full.accepted)).toEqual([["x.png", "file:///picked/x.png-1"]])
  expect(full.rejected).toEqual([{ filename: "y.png", reason: "count-exceeded" }])
})

test("each accepted file gets its own id", () => {
  const result = validatePicked([picked("a.png", 1), picked("a.png", 1)], [], LIMITS)
  expect(new Set(result.accepted.map((a) => a.id)).size).toBe(2)
})
