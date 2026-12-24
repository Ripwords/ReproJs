<!--
  apps/dashboard/app/pages/projects/[id]/reports/[reportId].vue

  Dedicated full-page report view. Supersedes the 470px USlideover drawer
  which was too cramped for reports containing screenshots, replay video,
  console tables, and a triage panel. Full-width layout matches the
  Linear/Jira/Sentry pattern, yields a shareable URL, and restores the
  browser back button.
-->
<script setup lang="ts">
import type { LogsAttachment, ReportDetailDTO } from "@reprojs/shared"
import AppErrorState from "~/components/common/app-error-state.vue"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import ActivityTab from "~/components/report-drawer/activity-tab.vue"
import AttachmentsTab from "~/components/report-drawer/attachments-tab.vue"
import CommentsTab from "~/components/report-drawer/comments-tab.vue"
import ConsoleTab from "~/components/report-drawer/console-tab.vue"
import CookiesTab from "~/components/report-drawer/cookies-tab.vue"
import NetworkTab from "~/components/report-drawer/network-tab.vue"
import OverviewTab from "~/components/report-drawer/overview-tab.vue"
import ReplayTab from "~/components/report-drawer/replay-tab.vue"
import DrawerTabs from "~/components/report-drawer/tabs.vue"
import TriageFooter from "~/components/report-drawer/triage-footer.vue"
import {
  REPORT_PRIORITIES,
  REPORT_STATUSES,
  priorityLabel,
  statusLabel,
} from "~/composables/use-report-format"
import { useReportPatch } from "~/composables/use-report-patch"
import { isDialogOpen } from "~/composables/useKeyboardShortcuts"
import RelativeTime from "~/components/common/relative-time.vue"
import { hasProjectRole } from "~/utils/project-role"
import type { ReportPriority, ReportStatus } from "@reprojs/shared"

const route = useRoute()
const projectId = computed(() => String(route.params.id))
const reportId = computed(() => String(route.params.reportId))

// Single-report endpoint returns exactly one list-row's shape. useApi forwards
// the session cookie so protected routes resolve during SSR.
const {
  data: fetched,
  pending,
  refresh,
  error,
} = useApi<ReportDetailDTO>(() => `/api/projects/${projectId.value}/reports/${reportId.value}`, {
  key: computed(() => `report-${projectId.value}-${reportId.value}`),
  watch: [projectId, reportId],
})

// useFetch clears `data` whenever a request fails. refresh() runs after every
// triage save and live update, so one dropped request would blank the whole
// page ("Report not found"). Keep the last copy that loaded for this report
// and render from it; only a 404 (deleted / no access) takes it away.
const lastGood = shallowRef<ReportDetailDTO | null>(null)
watch(
  fetched,
  (next) => {
    if (next) lastGood.value = next
  },
  { immediate: true },
)
const report = computed<ReportDetailDTO | null>(() => {
  if (fetched.value) return fetched.value
  if (error.value?.statusCode === 404) return null
  return lastGood.value?.id === reportId.value ? lastGood.value : null
})

useHead({ title: () => report.value?.title ?? "Report" })

// Role check — viewers see read-only controls in the triage panel. Mirrors the
// drawer's canEdit wiring.
const { data: meRole } = useApi<{ role: string }>(() => `/api/projects/${projectId.value}/me`, {
  key: computed(() => `me-role-${projectId.value}`),
  watch: [projectId],
  default: () => ({ role: "viewer" }),
})
const canEdit = computed(() => meRole.value?.role !== "viewer")
// Creating a GitHub label (integrations/github/labels.post) is developer+,
// a rank above the manager-level triage edits canEdit covers.
const canCreateLabels = computed(() => hasProjectRole(meRole.value?.role, "developer"))

type TabId =
  | "overview"
  | "console"
  | "network"
  | "replay"
  | "activity"
  | "comments"
  | "cookies"
  | "attachments"
  | "system"
  | "raw"
const activeTab = ref<TabId>("overview")

// Logs attachment is lazy-loaded when a tab that needs it is opened, so the
// Console/Network bundles aren't fetched up-front for reports the reviewer
// never drills into.
const {
  state: logsState,
  ensure: ensureLogs,
  retry: retryLogs,
  reset: resetLogs,
} = useReportLogs({
  url: () => `/api/projects/${projectId.value}/reports/${reportId.value}/attachment?kind=logs`,
  hasLogs: () => (report.value?.attachments ?? []).some((a) => a.kind === "logs"),
  fetcher: (url) => $fetch<LogsAttachment>(url, { credentials: "include" }),
})
const needsLogs = (t: TabId) => t === "console" || t === "network"
watch(activeTab, (t) => {
  if (needsLogs(t)) void ensureLogs()
})
watch(reportId, () => {
  resetLogs()
  if (needsLogs(activeTab.value)) void ensureLogs()
})

const logs = computed(() => (logsState.value.kind === "ready" ? logsState.value.logs : null))
// Console/Network are lazy-loaded, so until the bundle is opened we only know
// that a logs attachment exists (dot); once loaded the tabs show real counts.
const hasLogsAttachment = computed(() =>
  (report.value?.attachments ?? []).some((a) => a.kind === "logs"),
)
const consoleCount = computed(() =>
  logs.value === null ? undefined : logs.value.console.length + logs.value.breadcrumbs.length,
)
const networkCount = computed(() => (logs.value === null ? undefined : logs.value.network.length))
const cookiesCount = computed(() => report.value?.context?.cookies?.length ?? 0)
const userFileCount = computed(
  () =>
    (report.value?.attachments ?? []).filter((a) => a.kind === "user-file" || a.kind === "media")
      .length,
)

const tabs = computed(() => {
  const base: { id: TabId; label: string; hasData?: boolean; count?: number }[] = [
    { id: "overview", label: "Overview" },
    {
      id: "console",
      label: "Console",
      hasData: hasLogsAttachment.value,
      count: consoleCount.value,
    },
    {
      id: "network",
      label: "Network",
      hasData: hasLogsAttachment.value,
      count: networkCount.value,
    },
  ]
  if (report.value?.source !== "expo") {
    base.push({ id: "replay", label: "Replay", hasData: report.value?.hasReplay ?? false })
  }
  base.push({ id: "activity", label: "Activity" })
  base.push({ id: "comments", label: "Comments" })
  if (report.value?.source !== "expo") {
    base.push({ id: "cookies", label: "Cookies", count: cookiesCount.value })
  }
  if (userFileCount.value > 0) {
    base.push({ id: "attachments", label: "Attachments", count: userFileCount.value })
  }
  base.push({ id: "system", label: "System" })
  base.push({ id: "raw", label: "Raw" })
  return base
})

// ---- Copy JSON (System / Raw tabs) ----
const toast = useToast()
const systemJson = computed(() => JSON.stringify(report.value?.context?.systemInfo ?? {}, null, 2))
const rawJson = computed(() => JSON.stringify(report.value ?? {}, null, 2))
async function copyJson(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.add({
      title: `${what} copied`,
      color: "success",
      icon: "i-heroicons-clipboard-document-check",
    })
  } catch {
    toast.add({ title: "Copy failed", color: "error", icon: "i-heroicons-exclamation-triangle" })
  }
}

// After a triage mutation, re-fetch the report row and refresh the activity
// feed so the timeline reflects the new event immediately.
const activityRef = ref<InstanceType<typeof ActivityTab> | null>(null)
const commentsRef = ref<InstanceType<typeof CommentsTab> | null>(null)
async function onPatched() {
  await refresh()
  if (activityRef.value) await activityRef.value.refresh()
  if (commentsRef.value) await commentsRef.value.refresh()
}

// Live-update subscription: the SSE endpoint pushes an event every time this
// report is touched (locally or via a GitHub webhook). Each event triggers the
// same refetch used by the PATCH round-trip — the activity tab, triage
// footer, and comments tab repaint from their new data.
useReportStream(
  () => projectId.value,
  () => reportId.value,
  async (e) => {
    if (e.kind === "comment_added" || e.kind === "comment_edited" || e.kind === "comment_deleted") {
      if (commentsRef.value) await commentsRef.value.refresh()
      if (activityRef.value) await activityRef.value.refresh()
      return
    }
    // triage / github_synced / github_unlinked all warrant a full refetch so
    // the drawer's every tab reflects the new row state.
    await onPatched()
  },
)

// Open by default: the panel holds the controls a reviewer came here to use.
// Collapsing it is remembered across reports and sessions.
const triageOpen = useCookie<boolean>("triage-panel-open", { default: () => true })

// ---- Triage edits (header selects + triage panel share one path) ----
const { patch: patchReport, posting } = useReportPatch({
  projectId: () => projectId.value,
  reportId: () => reportId.value,
  report,
  afterPatch: onPatched,
})
const statusItems = REPORT_STATUSES.map((s) => ({ label: statusLabel(s), value: s }))
const priorityItems = REPORT_PRIORITIES.map((p) => ({ label: priorityLabel(p), value: p }))
const headerStatus = computed<ReportStatus | undefined>({
  get: () => report.value?.status,
  set: (v) => {
    if (v && v !== report.value?.status) void patchReport({ status: v })
  },
})
const headerPriority = computed<ReportPriority | undefined>({
  get: () => report.value?.priority,
  set: (v) => {
    if (v && v !== report.value?.priority) void patchReport({ priority: v })
  },
})

// Keyboard shortcuts: 1-9 then 0 jump to the tabs in the order they are
// rendered; Esc navigates back to the inbox.
function onKey(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null
  const tag = target?.tagName.toLowerCase() ?? ""
  if (tag === "input" || tag === "textarea" || target?.isContentEditable) return
  // Leave Cmd/Ctrl/Alt+digit to the browser (switching browser tabs).
  if (e.metaKey || e.ctrlKey || e.altKey) return
  // While a popover, menu or dialog is open, Esc closes it (reka-ui's own
  // listener, whichever fires first) and digits must not switch tabs behind
  // the focus trap. The replay's fullscreen view marks its Esc as handled.
  if (e.defaultPrevented || isDialogOpen(target)) return

  if (e.key === "Escape") {
    navigateTo(`/projects/${projectId.value}/reports`)
    return
  }
  const next = tabForShortcut(tabs.value, e.key)
  if (next) activeTab.value = next
}
onMounted(() => window.addEventListener("keydown", onKey))
onUnmounted(() => window.removeEventListener("keydown", onKey))
</script>

<template>
  <!-- Skeleton on first load only. `pending` is also true during refresh(),
       which runs after every triage save and live update; swapping the
       content out then would unmount every tab (replay restarts, comment
       drafts and the issue-creation poll are lost). -->
  <div v-if="pending && !report" class="p-6">
    <AppLoadingSkeleton variant="card" />
  </div>
  <!-- A failed background refresh keeps the report on screen; only a
       report we never loaded, or one that is now gone, shows the error. -->
  <div v-else-if="!report || error?.statusCode === 404" class="p-6">
    <AppErrorState
      title="Report not found"
      message="It may have been deleted, or you may not have access."
    />
  </div>
  <div
    v-else
    class="flex h-[calc(100vh-6rem)] min-h-0 rounded-xl border border-default bg-default overflow-hidden"
  >
    <!-- Main column -->
    <div class="flex-1 min-w-0 flex flex-col">
      <!-- Breadcrumb + header -->
      <header class="px-6 pt-5 pb-5 border-b border-default">
        <nav class="flex items-center gap-1.5 text-sm text-muted mb-3 font-medium">
          <NuxtLink
            :to="`/projects/${projectId}/reports`"
            class="hover:text-default transition-colors"
          >
            Reports
          </NuxtLink>
          <UIcon name="i-heroicons-chevron-right" class="size-3.5 opacity-60" />
          <span class="text-default truncate max-w-[24rem]">{{ report.title }}</span>
        </nav>
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0 flex-1">
            <h1 class="text-2xl font-semibold text-default tracking-tight truncate">
              {{ report.title }}
            </h1>
            <div class="mt-1.5 flex items-center gap-2 text-sm text-muted">
              <UIcon name="i-heroicons-globe-alt" class="size-3.5 shrink-0" />
              <span class="truncate font-mono text-sm">
                {{ report.context?.pageUrl ?? report.pageUrl }}
              </span>
              <span class="text-muted/60">·</span>
              <span class="whitespace-nowrap tabular-nums text-sm">
                <RelativeTime :value="report.receivedAt" />
              </span>
            </div>
          </div>
          <!-- Status + priority are editable right here; the same controls
               live in the triage panel for people who prefer it there. -->
          <div class="flex items-center gap-2 shrink-0">
            <USelectMenu
              v-model="headerStatus"
              :items="statusItems"
              value-key="value"
              size="sm"
              class="w-36"
              aria-label="Status"
              :disabled="!canEdit || posting"
            />
            <USelectMenu
              v-model="headerPriority"
              :items="priorityItems"
              value-key="value"
              size="sm"
              class="w-32"
              aria-label="Priority"
              :disabled="!canEdit || posting"
            />
          </div>
        </div>
      </header>

      <!-- Tab strip -->
      <DrawerTabs
        :model-value="activeTab"
        :tabs="tabs"
        class="border-b border-default px-4"
        @update:model-value="(v) => (activeTab = v as TabId)"
      />

      <!-- Tab content -->
      <div class="flex-1 min-h-0 overflow-y-auto">
        <OverviewTab
          v-if="activeTab === 'overview'"
          :project-id="projectId"
          :report="report"
          @select-tab="(t) => (activeTab = t)"
        />
        <ConsoleTab v-else-if="activeTab === 'console'" :state="logsState" @retry="retryLogs" />
        <NetworkTab v-else-if="activeTab === 'network'" :state="logsState" @retry="retryLogs" />
        <ReplayTab
          v-else-if="activeTab === 'replay'"
          :key="report.id"
          :project-id="projectId"
          :report-id="report.id"
          :has-replay="report.hasReplay"
        />
        <ActivityTab
          v-else-if="activeTab === 'activity'"
          ref="activityRef"
          :project-id="projectId"
          :report="report"
        />
        <CommentsTab
          v-else-if="activeTab === 'comments'"
          ref="commentsRef"
          :project-id="projectId"
          :report-id="report.id"
          :can-comment="canEdit"
        />
        <CookiesTab v-else-if="activeTab === 'cookies'" :project-id="projectId" :report="report" />
        <AttachmentsTab
          v-else-if="activeTab === 'attachments'"
          :attachments="report.attachments ?? []"
        />
        <div v-else-if="activeTab === 'system'" class="p-5">
          <UCard :ui="{ body: 'p-4' }">
            <template #header>
              <div class="flex items-center justify-between gap-3">
                <h3 class="text-sm font-semibold text-default">System info</h3>
                <UButton
                  label="Copy JSON"
                  icon="i-heroicons-clipboard"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  @click="copyJson(systemJson, 'System info')"
                />
              </div>
            </template>
            <pre class="text-sm font-mono whitespace-pre-wrap break-all">{{ systemJson }}</pre>
          </UCard>
        </div>
        <div v-else-if="activeTab === 'raw'" class="p-5">
          <UCard :ui="{ body: 'p-4' }">
            <template #header>
              <div class="flex items-center justify-between gap-3">
                <h3 class="text-sm font-semibold text-default">Raw report</h3>
                <UButton
                  label="Copy JSON"
                  icon="i-heroicons-clipboard"
                  size="xs"
                  color="neutral"
                  variant="outline"
                  @click="copyJson(rawJson, 'Raw report')"
                />
              </div>
            </template>
            <pre class="text-sm font-mono whitespace-pre-wrap break-all">{{ rawJson }}</pre>
          </UCard>
        </div>
      </div>
    </div>

    <!-- Right triage panel. Distinct surface (elevated bg + left border)
         so it reads as "meta / controls" against the main report content.
         Scrolls independently so long tag piles don't push GitHub off.
         Collapsible to a 48px rail so reviewers can reclaim horizontal
         space on narrow windows. -->
    <aside
      :class="[
        'flex-shrink-0 border-l border-default bg-elevated/40 overflow-y-auto transition-[width] duration-200',
        triageOpen ? 'w-80' : 'w-12',
      ]"
    >
      <div v-if="triageOpen" class="p-6">
        <div class="flex items-center justify-between gap-2 mb-5">
          <div class="flex items-center gap-2">
            <UIcon name="i-heroicons-adjustments-horizontal" class="size-4 text-muted" />
            <h2 class="text-sm font-semibold uppercase tracking-[0.14em] text-muted">Triage</h2>
          </div>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-heroicons-chevron-double-right"
            aria-label="Collapse triage panel"
            @click="triageOpen = false"
          />
        </div>
        <TriageFooter
          :project-id="projectId"
          :report="report"
          :can-edit="canEdit"
          :can-create-labels="canCreateLabels"
          :patch="patchReport"
          :posting="posting"
          @patched="onPatched"
        />
      </div>
      <button
        v-else
        type="button"
        class="flex w-full flex-col items-center gap-3 py-4 text-muted hover:text-default transition-colors"
        aria-label="Expand triage panel"
        @click="triageOpen = true"
      >
        <UIcon name="i-heroicons-chevron-double-left" class="size-4" />
        <UIcon name="i-heroicons-adjustments-horizontal" class="size-4" />
        <span class="text-sm font-semibold uppercase tracking-[0.14em] [writing-mode:vertical-rl]">
          Triage
        </span>
      </button>
    </aside>
  </div>
</template>
