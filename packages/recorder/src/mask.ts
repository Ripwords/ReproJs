export type MaskingMode = "strict" | "moderate" | "minimal"

export interface MaskConfig {
  masking: MaskingMode
  maskSelectors?: string[]
  blockSelectors?: string[]
}

export interface Mask {
  shouldMaskInput(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): boolean
  /** Whether text nodes whose parent element is `parent` must be masked. */
  shouldMaskText(parent: Element): boolean
  shouldBlock(el: Element): boolean
  maskValue(value: string): string
}

const MODERATE_MASKED_TYPES = new Set(["password", "email", "tel", "number"])

// `data-repro-*` is the documented name; `data-feedback-*` is the original
// one and stays supported so existing host markup keeps working.
const MASK_ATTRS = ["data-repro-mask", "data-feedback-mask"]
const BLOCK_ATTRS = ["data-repro-block", "data-feedback-block"]

// Password / payment fields stay sensitive whatever their current `type` is.
const SENSITIVE_AUTOCOMPLETE = /(^|\s)(current-password|new-password|cc-[a-z-]+)(\s|$)/i

function hasAttrInAncestors(el: Element, names: readonly string[]): boolean {
  let cur: Element | null = el
  while (cur) {
    for (const name of names) {
      if (cur.hasAttribute?.(name)) return true
    }
    cur = cur.parentElement
  }
  return false
}

/** True when `el` or any ancestor matches one of the selectors. */
function closestAny(el: Element, selectors: string[]): boolean {
  if (selectors.length === 0) return false
  // Callers also pass text nodes (mutation adds), which have no closest().
  const start = el.nodeType === 1 ? el : el.parentElement
  if (!start) return false
  for (const sel of selectors) {
    try {
      if (start.closest(sel)) return true
    } catch {
      // invalid selector — ignore
    }
  }
  return false
}

export function createMask(config: MaskConfig): Mask {
  const { masking } = config
  const maskSelectors = config.maskSelectors ?? []
  const blockSelectors = config.blockSelectors ?? []
  // Inputs seen as type=password at least once. A "show password" toggle
  // flips the type to text; the value must not start being recorded then.
  const everPassword = new WeakSet<Element>()

  const isMaskedSubtree = (el: Element): boolean =>
    hasAttrInAncestors(el, MASK_ATTRS) || closestAny(el, maskSelectors)

  function shouldMaskInput(
    el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  ): boolean {
    const isInput = el.tagName === "INPUT"
    const type = isInput ? ((el as HTMLInputElement).type?.toLowerCase() ?? "text") : ""
    // Record password-ness first, before any early return, so the memory is
    // complete even when another rule already masks the field today.
    if (type === "password") everPassword.add(el)
    if (masking === "strict") return true
    if (type === "password" || everPassword.has(el)) return true
    if (masking === "moderate" && MODERATE_MASKED_TYPES.has(type)) return true
    if (SENSITIVE_AUTOCOMPLETE.test(el.getAttribute?.("autocomplete") ?? "")) return true
    return isMaskedSubtree(el)
  }

  return {
    shouldMaskInput,
    shouldMaskText(parent) {
      // CSS is not user data, and masking it would break the replay's styling.
      if (parent.tagName === "STYLE") return false
      if (masking === "strict") return true
      // A textarea's child text node mirrors its (default) value.
      if (parent.tagName === "TEXTAREA") return shouldMaskInput(parent as HTMLTextAreaElement)
      return isMaskedSubtree(parent)
    },
    shouldBlock(el) {
      if (hasAttrInAncestors(el, BLOCK_ATTRS)) return true
      return closestAny(el, blockSelectors)
    },
    maskValue(value) {
      return "*".repeat(value.length)
    },
  }
}

/**
 * The value to record for a text node: empty when its parent is blocked,
 * masked when the mask rules say so, otherwise unchanged. Shared by the
 * snapshot serializer and the mutation observer so the two paths cannot drift.
 * Whitespace is preserved so indentation between elements doesn't turn into
 * visible runs of asterisks in the replay.
 */
export function recordableText(node: Node, value: string, mask: Mask): string {
  const parent = node.parentElement
  if (!parent) return value
  if (mask.shouldBlock(parent)) return ""
  return mask.shouldMaskText(parent) ? value.replace(/\S/g, "*") : value
}
