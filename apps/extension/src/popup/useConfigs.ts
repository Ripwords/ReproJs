import { useCallback, useEffect, useState } from "preact/hooks"
import type { Config, ConfigInput } from "../types"
import {
  canAddConfig,
  intakeOriginOf,
  permissionsToRevoke,
  withPermissionStatus,
  type PermissionStatus,
} from "../lib/config-rules"
import {
  hasOriginPermission,
  removeOriginPermission,
  requestOriginPermission,
  requestOriginPermissions,
} from "../lib/permissions"
import {
  addConfig,
  deleteConfig,
  getLastIntakeEndpoint,
  listConfigs,
  setLastIntakeEndpoint,
  updateConfig,
} from "../lib/storage"

export type { PermissionStatus }
export type ConfigWithStatus = Config & { permission: PermissionStatus }

// The popup dies the instant Chrome shows the native permission prompt, which
// cancels any pending async JS after the `await requestOriginPermissions(...)`
// line. The config save has to run BEFORE that prompt appears so it persists
// even when the popup disappears. If the user denies or ignores the prompt,
// the config still shows up next time they open the popup — marked "pending"
// with a Grant button.
export function useConfigs() {
  const [items, setItems] = useState<ConfigWithStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [lastIntakeEndpoint, setLastIntake] = useState("")

  const refresh = useCallback(async () => {
    const [stored, lastIntake] = await Promise.all([listConfigs(), getLastIntakeEndpoint()])
    const withStatus = await withPermissionStatus(stored, hasOriginPermission)
    setItems(withStatus)
    setLastIntake(lastIntake)
    setLoading(false)
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const onChange = (): void => {
      void refresh()
    }
    chrome.permissions.onAdded.addListener(onChange)
    chrome.permissions.onRemoved.addListener(onChange)
    return () => {
      chrome.permissions.onAdded.removeListener(onChange)
      chrome.permissions.onRemoved.removeListener(onChange)
    }
  }, [refresh])

  const add = useCallback(
    async (input: ConfigInput): Promise<{ ok: true } | { ok: false; message: string }> => {
      // http(s) only. A scheme-less "localhost:3003" parses as a URL whose
      // origin is "null"; saving it broke every permission call afterwards.
      const intakeOrigin = intakeOriginOf(input.intakeEndpoint)
      if (intakeOrigin === null) {
        return {
          ok: false,
          message: "Intake endpoint must start with http:// or https://.",
        }
      }
      try {
        // Read storage rather than `items`: the options page and popup can
        // both be open, and this hook's state may lag a save made elsewhere.
        const allowed = canAddConfig(input.origin, await listConfigs())
        if (!allowed.ok) return allowed
        // Persist FIRST — survives popup tear-down triggered by the native
        // permission prompt. setLastIntakeEndpoint captures the explicit choice
        // so the next Add form pre-fills it.
        await addConfig(input)
        await setLastIntakeEndpoint(input.intakeEndpoint)
        await refresh()
      } catch (err) {
        // Always answer the form, so it never sits on "Saving…".
        return {
          ok: false,
          message: `Could not save: ${err instanceof Error ? err.message : String(err)}`,
        }
      }
      // Fire-and-forget the permission request. Whether it resolves before
      // the popup dies or after is irrelevant now: storage is already
      // committed, and chrome.permissions.onAdded will wake up this list
      // the next time the popup opens. A rejection leaves the config
      // "pending" with a Grant button.
      requestOriginPermissions([input.origin, intakeOrigin]).catch((err: unknown) => {
        console.warn("[repro-extension] permission request failed", err)
      })
      return { ok: true }
    },
    [refresh],
  )

  const remove = useCallback(
    async (id: string): Promise<void> => {
      const target = items.find((c) => c.id === id)
      if (!target) return
      await deleteConfig(id)
      // Drop the page-origin permission only when no remaining config still
      // needs it (see permissionsToRevoke). The intake origin is never
      // dropped here: other configs usually point at the same dashboard.
      const remaining = await listConfigs()
      try {
        for (const origin of permissionsToRevoke(target, remaining)) {
          await removeOriginPermission(origin)
        }
      } catch (err) {
        // The config is already deleted; a permission left behind is
        // harmless and must not keep the removed row on screen.
        console.warn("[repro-extension] could not revoke host permission", err)
      }
      await refresh()
    },
    [items, refresh],
  )

  const regrant = useCallback(
    async (id: string): Promise<void> => {
      const target = items.find((c) => c.id === id)
      if (!target) return
      const intakeOrigin = intakeOriginOf(target.intakeEndpoint)
      const request =
        intakeOrigin === null
          ? requestOriginPermission(target.origin)
          : requestOriginPermissions([target.origin, intakeOrigin])
      request.catch((err: unknown) => {
        console.warn("[repro-extension] permission request failed", err)
      })
    },
    [items],
  )

  const setRelatedIssueField = useCallback(
    async (id: string, enabled: boolean): Promise<void> => {
      await updateConfig(id, { relatedIssueField: enabled })
      await refresh()
    },
    [refresh],
  )

  return {
    items,
    loading,
    lastIntakeEndpoint,
    refresh,
    add,
    remove,
    regrant,
    setRelatedIssueField,
  }
}
