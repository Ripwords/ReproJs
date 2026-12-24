<!-- apps/dashboard/app/components/report-drawer/triage-footer.vue
     Triage panel for the report drawer sidebar. Three collapsible
     sections (Properties · Labels · GitHub) separated by whitespace,
     each with a single unified typographic scale — text-sm everywhere.

     Assignees + milestone are GitHub-mirrored — they only render when
     the project has a connected GitHub integration AND this report is
     already linked to an issue. Status/priority/tags/labels always
     render. -->
<script setup lang="ts">
import { describeApiError } from "~/utils/api-error"
import type {
  GithubConfigDTO,
  ReportDetailDTO,
  ReportPriority,
  ReportStatus,
} from "@reprojs/shared"
import RelativeTime from "~/components/common/relative-time.vue"
import LabelsPicker from "./pickers/labels-picker.vue"
import AssigneesPicker from "./pickers/assignees-picker.vue"
import MilestonePicker from "./pickers/milestone-picker.vue"
import UnlinkDialog from "~/components/integrations/github/unlink-dialog.vue"
import LinkIssueDialog from "~/components/integrations/github/link-issue-dialog.vue"
import { safeHref } from "~/composables/use-safe-href"
import {
  REPORT_PRIORITIES,
  REPORT_STATUSES,
  priorityLabel,
  statusLabel,
} from "~/composables/use-report-format"
import { pollUntil } from "~/composables/use-poll-until"
import { useGithubIntegration } from "~/composables/use-github-integration"
import type { ReportPatchBody } from "~/composables/use-report-patch"

interface Props {
  projectId: string
  report: ReportDetailDTO
  canEdit: boolean
  /** Creating a new label on the linked repo is developer+ on the server. */
  canCreateLabels: boolean
  /** The page's single PATCH path (see use-report-patch): optimistic local
   *  update, silent on success, toast on failure. Shared with the header
   *  controls so both surfaces behave identically. */
  patch: (body: ReportPatchBody) => Promise<boolean>
  posting: boolean
}
const props = defineProps<Props>()
const emit = defineEmits<{ patched: [] }>()

const toast = useToast()

const { data: githubConfig } = useApi<GithubConfigDTO>(
  `/api/projects/${props.projectId}/integrations/github`,
)
const githubConnected = computed(
  () => Boolean(githubConfig.value?.installed) && githubConfig.value?.status === "connected",
)

const projectIdRef = toRef(() => props.projectId)
const { state: integrationState } = useGithubIntegration(projectIdRef)
// Linked = App installed + connected + a repository picked. Between "Install
// App" and "pick a repository" the row is connected with an empty repo, and
// every GitHub write 409s — so attach/create controls key off this, not
// `githubConnected`.
const isProjectLinked = computed(() => integrationState.value.isLinked)
const needsRepository = computed(() => githubConnected.value && !isProjectLinked.value)
const isReportLinked = computed(
  () => isProjectLinked.value && props.report.githubIssueNumber !== null,
)

const tagDraft = ref("")
const unlinkOpen = ref(false)
const ghSubmitting = ref(false)

// "Attach to existing issue" dialog. `linkInitial` pre-fills the paste tab
// when opened from the reporter-hint banner; null opens on the search tab.
const linkOpen = ref(false)
const linkInitial = ref<number | null>(null)
function openLinkDialog(issueNumber: number | null = null) {
  linkInitial.value = issueNumber
  linkOpen.value = true
}
const isAttached = computed(() => props.report.githubLinkKind === "attached")
// The reporter typed an issue number into the widget. Stored as plain data:
// nothing is posted to GitHub until someone confirms in the dialog.
const reporterHint = computed(() =>
  props.report.githubIssueNumber === null ? props.report.reporterIssueHint : null,
)

// GitHub sync is async (in-process worker); poll the report until the issue
// link lands, ~12s ceiling (12 attempts × 1s).
const GITHUB_SYNC_POLL = { attempts: 12, intervalMs: 1_000 } as const

// Aborts the in-flight github-sync poll if the drawer/route unmounts mid-poll,
// so a stale success/info toast can't surface on an unrelated page.
const syncAbort = new AbortController()
onUnmounted(() => syncAbort.abort())

async function createIssue() {
  ghSubmitting.value = true
  try {
    await $fetch(`/api/projects/${props.projectId}/reports/${props.report.id}/github-sync`, {
      method: "POST",
      credentials: "include",
      signal: syncAbort.signal,
    })
    // github-sync is async: it enqueues an in-process worker and returns
    // immediately. Poll the report until the worker links the issue, then
    // refetch once so the parent renders consistent data. ~12s ceiling.
    const linked = await pollUntil(
      () =>
        $fetch<ReportDetailDTO>(`/api/projects/${props.projectId}/reports/${props.report.id}`, {
          credentials: "include",
          signal: syncAbort.signal,
        }),
      (r) => r.githubIssueNumber !== null,
      GITHUB_SYNC_POLL,
    )
    if (syncAbort.signal.aborted) return
    emit("patched")
    if (linked) {
      toast.add({
        title: "GitHub issue created",
        color: "success",
        icon: "i-heroicons-check-circle",
      })
    } else {
      toast.add({
        title: "Issue is being created",
        description: "It'll appear here shortly.",
        color: "info",
        icon: "i-heroicons-information-circle",
      })
    }
  } catch (err) {
    if (syncAbort.signal.aborted) return
    toast.add({
      title: "Could not create GitHub issue",
      description: describeApiError(err),
      color: "error",
      icon: "i-heroicons-exclamation-triangle",
    })
  } finally {
    ghSubmitting.value = false
  }
}

// ---- Sync job state (reconcile job for this report) ----
const syncJob = computed(() => props.report.githubSync ?? null)
const syncFailed = computed(() => syncJob.value?.state === "failed")
const syncInFlight = computed(
  () => syncJob.value?.state === "pending" || syncJob.value?.state === "syncing",
)
const retrying = ref(false)

// Retry = re-enqueue the reconcile job (same endpoint as "Create issue" and
// the Integrations page's per-report Retry). The row flips to pending and
// the SSE stream refreshes the report when the worker finishes.
async function retrySync() {
  retrying.value = true
  try {
    await $fetch(`/api/projects/${props.projectId}/reports/${props.report.id}/github-sync`, {
      method: "POST",
      credentials: "include",
    })
    emit("patched")
    toast.add({
      title: "Retry queued",
      description: "The issue sync will run again in a moment.",
      color: "success",
      icon: "i-heroicons-check-circle",
    })
  } catch (err) {
    toast.add({
      title: "Could not retry",
      description: describeApiError(err),
      color: "error",
      icon: "i-heroicons-exclamation-triangle",
    })
  } finally {
    retrying.value = false
  }
}

const unlinking = ref(false)
async function unlink() {
  // A double-click would send a second POST that fails after the first won.
  if (unlinking.value) return
  unlinking.value = true
  try {
    await $fetch(`/api/projects/${props.projectId}/reports/${props.report.id}/github-unlink`, {
      method: "POST",
      credentials: "include",
    })
    unlinkOpen.value = false
    emit("patched")
    toast.add({ title: "Unlinked from GitHub", color: "success", icon: "i-heroicons-check-circle" })
  } catch (err) {
    toast.add({
      title: "Could not unlink",
      description: describeApiError(err),
      color: "error",
      icon: "i-heroicons-exclamation-triangle",
    })
  } finally {
    unlinking.value = false
  }
}

function ghRepoFullName(url: string | null): string {
  if (!url) return ""
  const match = /github\.com\/([^/]+\/[^/]+)\/issues\//.exec(url)
  return match?.[1] ?? ""
}

async function addTag() {
  const name = tagDraft.value.trim()
  if (!name || props.report.tags.includes(name)) {
    tagDraft.value = ""
    return
  }
  tagDraft.value = ""
  await props.patch({ tags: [...props.report.tags, name] })
}
async function removeTag(name: string) {
  await props.patch({ tags: props.report.tags.filter((t) => t !== name) })
}

const statusModel = computed<ReportStatus>({
  get: () => props.report.status,
  set: (v) => {
    if (v !== props.report.status) void props.patch({ status: v })
  },
})
const priorityModel = computed<ReportPriority>({
  get: () => props.report.priority,
  set: (v) => {
    if (v !== props.report.priority) void props.patch({ priority: v })
  },
})

const statusItems = REPORT_STATUSES.map((s) => ({ label: statusLabel(s), value: s }))
const priorityItems = REPORT_PRIORITIES.map((p) => ({ label: priorityLabel(p), value: p }))

const assigneeLogins = computed(() => props.report.assignees.map((a) => a.login))

// Collapsed-state summaries — shown inline when the section is closed so
// the sidebar stays informative at a glance without forcing an expand.
const propertiesSummary = computed(() => {
  const parts: string[] = [statusLabel(props.report.status), priorityLabel(props.report.priority)]
  if (isReportLinked.value) {
    const n = props.report.assignees.length
    if (n > 0) parts.push(`${n} assignee${n === 1 ? "" : "s"}`)
    if (props.report.milestoneTitle) parts.push(props.report.milestoneTitle)
  }
  return parts.join(" · ")
})
const labelsSummary = computed(() => {
  const n = props.report.tags.length
  if (n === 0) return "None"
  return `${n} ${n === 1 ? "label" : "labels"}`
})
const githubSummary = computed(() => {
  if (syncFailed.value) return "Sync failed"
  if (props.report.githubIssueNumber && props.report.githubIssueUrl) {
    return isAttached.value
      ? `#${props.report.githubIssueNumber} · Attached`
      : `#${props.report.githubIssueNumber}`
  }
  if (syncInFlight.value) return "Syncing…"
  if (reporterHint.value !== null && isProjectLinked.value)
    return `Referenced #${reporterHint.value}`
  if (isProjectLinked.value) return "Not linked"
  return needsRepository.value ? "No repository" : "Not configured"
})

const open = reactive({ properties: true, labels: true, github: true })

// Priority dot colour — quiet signal in the collapsed header so severity
// stays legible without expanding Properties.
const priorityDotClass = computed<string>(() => {
  switch (props.report.priority) {
    case "urgent":
      return "bg-error"
    case "high":
      return "bg-warning"
    case "normal":
      return "bg-primary/70"
    case "low":
    default:
      return "bg-muted-foreground/50"
  }
})
</script>

<template>
  <div class="divide-y divide-default/60">
    <!-- Properties -->
    <section class="py-4 first:pt-0">
      <p v-if="!canEdit" class="pb-3 text-sm text-muted">
        Only project managers, developers, and owners can change triage.
      </p>
      <button
        type="button"
        class="flex w-full items-center gap-2 pb-3 text-sm font-semibold text-default hover:text-primary transition-colors"
        :aria-expanded="open.properties"
        @click="open.properties = !open.properties"
      >
        <UIcon name="i-lucide-sliders-horizontal" class="size-4 shrink-0 opacity-80" />
        <span>Properties</span>
        <span
          class="ml-auto inline-flex items-center gap-1.5 min-w-0 max-w-[60%] truncate text-sm font-normal text-dimmed"
        >
          <span
            class="inline-block size-1.5 rounded-full shrink-0"
            :class="priorityDotClass"
            aria-hidden="true"
          />
          <span class="truncate">{{ propertiesSummary }}</span>
        </span>
        <UIcon
          name="i-heroicons-chevron-down"
          class="size-4 shrink-0 opacity-60 transition-transform duration-200"
          :class="{ '-rotate-90': !open.properties }"
        />
      </button>
      <div v-show="open.properties" class="flex flex-col gap-2 pt-1">
        <div class="grid grid-cols-[5.5rem_1fr] items-center gap-3">
          <span class="text-sm font-medium text-muted">Status</span>
          <USelectMenu
            v-model="statusModel"
            :items="statusItems"
            value-key="value"
            size="md"
            class="w-full min-w-0"
            :disabled="!canEdit || posting"
          />
        </div>

        <div v-if="isReportLinked" class="flex flex-col gap-1.5">
          <span class="text-sm font-medium text-muted">Assignees</span>
          <AssigneesPicker
            :project-id="projectId"
            :model-value="assigneeLogins"
            :disabled="!canEdit || posting"
            @update:model-value="patch({ assignees: $event })"
          />
        </div>

        <div class="grid grid-cols-[5.5rem_1fr] items-center gap-3">
          <span class="text-sm font-medium text-muted">Priority</span>
          <USelectMenu
            v-model="priorityModel"
            :items="priorityItems"
            value-key="value"
            size="md"
            class="w-full min-w-0"
            :disabled="!canEdit || posting"
          />
        </div>

        <div v-if="isReportLinked" class="grid grid-cols-[5.5rem_1fr] items-center gap-3">
          <span class="text-sm font-medium text-muted">Milestone</span>
          <MilestonePicker
            :project-id="projectId"
            :model-value="
              report.milestoneNumber !== null && report.milestoneTitle !== null
                ? {
                    number: report.milestoneNumber as number,
                    title: report.milestoneTitle as string,
                  }
                : null
            "
            :disabled="!canEdit || posting"
            class="w-full min-w-0"
            @update:model-value="patch({ milestone: $event })"
          />
        </div>
      </div>
    </section>

    <!-- Labels / Tags -->
    <section class="py-4">
      <button
        type="button"
        class="flex w-full items-center gap-2 pb-3 text-sm font-semibold text-default hover:text-primary transition-colors"
        :aria-expanded="open.labels"
        @click="open.labels = !open.labels"
      >
        <UIcon name="i-lucide-tag" class="size-4 shrink-0 opacity-80" />
        <span>Labels</span>
        <span class="ml-auto truncate text-sm font-normal text-dimmed">
          {{ labelsSummary }}
        </span>
        <UIcon
          name="i-heroicons-chevron-down"
          class="size-4 shrink-0 opacity-60 transition-transform duration-200"
          :class="{ '-rotate-90': !open.labels }"
        />
      </button>
      <div v-show="open.labels" class="pt-1">
        <template v-if="isProjectLinked">
          <LabelsPicker
            :project-id="projectId"
            :model-value="report.tags"
            :disabled="!canEdit || posting"
            :can-create="canCreateLabels"
            @update:model-value="patch({ tags: $event })"
          />
        </template>
        <template v-else>
          <div class="flex flex-col gap-2">
            <UInput
              v-model="tagDraft"
              :disabled="!canEdit || posting"
              placeholder="Add a label…"
              size="md"
              variant="outline"
              icon="i-heroicons-plus"
              class="w-full"
              @keydown.enter.prevent="addTag"
            />
            <div v-if="report.tags.length" class="flex flex-wrap gap-1.5">
              <span
                v-for="t in report.tags"
                :key="t"
                class="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full text-sm font-semibold leading-snug tracking-tight ring-1 ring-inset ring-black/10 bg-primary/15 text-primary"
              >
                <span>{{ t }}</span>
                <button
                  v-if="canEdit"
                  type="button"
                  class="inline-flex items-center justify-center size-4 rounded-full text-current opacity-60 hover:opacity-100 hover:bg-black/10 transition-opacity cursor-pointer"
                  :aria-label="`Remove label ${t}`"
                  :title="`Remove ${t}`"
                  @click="removeTag(t)"
                >
                  <UIcon name="i-lucide-x" class="size-3 shrink-0" />
                </button>
              </span>
            </div>
          </div>
        </template>
      </div>
    </section>

    <!-- GitHub -->
    <section class="py-4 last:pb-0">
      <button
        type="button"
        class="flex w-full items-center gap-2 pb-3 text-sm font-semibold text-default hover:text-primary transition-colors"
        :aria-expanded="open.github"
        @click="open.github = !open.github"
      >
        <UIcon name="i-simple-icons-github" class="size-4 shrink-0 opacity-80" />
        <span>GitHub</span>
        <span class="ml-auto truncate text-sm font-normal text-dimmed">
          {{ githubSummary }}
        </span>
        <UIcon
          name="i-heroicons-chevron-down"
          class="size-4 shrink-0 opacity-60 transition-transform duration-200"
          :class="{ '-rotate-90': !open.github }"
        />
      </button>
      <div v-show="open.github" class="flex flex-col gap-2 pt-1">
        <!-- Failed sync: the error and attempt count were previously only
             visible on the Integrations page. Retry re-enqueues the job. -->
        <div
          v-if="syncFailed && syncJob"
          class="flex flex-col gap-2 rounded-lg border border-error/30 bg-error/5 p-3"
          role="status"
        >
          <div class="flex items-start gap-2">
            <UIcon
              name="i-heroicons-exclamation-triangle"
              class="size-4 text-error shrink-0 mt-0.5"
            />
            <div class="min-w-0 flex-1">
              <p class="text-sm font-semibold text-default">GitHub sync failed</p>
              <p class="mt-0.5 text-sm text-muted break-words">
                {{ syncJob.lastError ?? "Unknown error" }}
              </p>
              <p class="mt-1 text-sm text-muted tabular-nums">
                {{ syncJob.attempts }} attempt{{ syncJob.attempts === 1 ? "" : "s" }} · last tried
                <RelativeTime :value="syncJob.updatedAt" />
              </p>
            </div>
          </div>
          <UButton
            v-if="canEdit"
            label="Retry sync"
            icon="i-heroicons-arrow-path"
            size="sm"
            color="neutral"
            variant="outline"
            block
            :loading="retrying"
            :disabled="!isProjectLinked"
            @click="retrySync"
          />
          <p v-else class="text-sm text-muted">A project manager or higher can retry the sync.</p>
        </div>

        <template v-if="report.githubIssueNumber && report.githubIssueUrl">
          <a
            :href="safeHref(report.githubIssueUrl)"
            target="_blank"
            rel="noopener"
            class="group flex items-center gap-2.5 px-3 py-2.5 rounded-lg border border-default bg-elevated/40 hover:bg-elevated/80 hover:border-primary/30 transition-colors text-default"
          >
            <UIcon name="i-simple-icons-github" class="size-4 shrink-0" />
            <span class="inline-flex items-baseline gap-1.5 flex-1 min-w-0">
              <span class="truncate text-sm text-muted">
                {{ ghRepoFullName(report.githubIssueUrl) }}
              </span>
              <span class="shrink-0 font-mono text-sm font-medium">
                #{{ report.githubIssueNumber }}
              </span>
            </span>
            <UTooltip
              v-if="isAttached"
              text="This report follows the issue; Repro only adds comments to it."
            >
              <UBadge color="neutral" variant="subtle" size="xs" class="shrink-0">Attached</UBadge>
            </UTooltip>
            <UIcon
              name="i-heroicons-arrow-top-right-on-square"
              class="size-4 shrink-0 text-muted group-hover:text-primary transition-colors"
            />
          </a>
          <button
            v-if="canEdit"
            type="button"
            class="inline-flex items-center gap-1.5 self-start px-2 py-1 rounded-md text-sm text-muted hover:text-error hover:bg-error/10 transition-colors cursor-pointer"
            @click="unlinkOpen = true"
          >
            <UIcon name="i-heroicons-link-slash" class="size-4" />
            <span>Unlink issue</span>
          </button>
        </template>

        <div
          v-else-if="isProjectLinked && syncInFlight && !syncFailed"
          class="flex items-center gap-2 px-3 py-2.5 rounded-lg border border-default bg-elevated/40 text-sm text-muted"
          role="status"
        >
          <UIcon name="i-heroicons-arrow-path" class="size-4 animate-spin shrink-0" />
          <span>Creating the GitHub issue…</span>
        </div>

        <template v-else-if="isProjectLinked">
          <!-- Reporter hint: shown only while unlinked. Nothing has been
               posted to GitHub; Attach opens the dialog pre-filled so the
               manager sees the live issue title before confirming. -->
          <div
            v-if="reporterHint !== null"
            class="flex flex-col gap-2 rounded-lg border border-primary/30 bg-primary/5 p-3"
            role="status"
          >
            <div class="flex items-start gap-2">
              <UIcon name="i-heroicons-link" class="size-4 text-primary shrink-0 mt-0.5" />
              <div class="min-w-0 flex-1">
                <p class="text-sm font-semibold text-default">
                  Reporter referenced
                  <span class="font-mono">#{{ reporterHint }}</span>
                </p>
                <p class="mt-0.5 text-sm text-muted leading-relaxed">
                  Not attached yet. Nothing has been posted to GitHub; review the issue before
                  attaching.
                </p>
              </div>
            </div>
            <UButton
              v-if="canEdit"
              :label="`Attach to #${reporterHint}`"
              icon="i-heroicons-paper-clip"
              size="sm"
              color="primary"
              variant="soft"
              block
              @click="openLinkDialog(reporterHint)"
            />
          </div>

          <UButton
            v-if="canEdit"
            size="md"
            color="neutral"
            variant="outline"
            icon="i-simple-icons-github"
            :loading="ghSubmitting"
            :label="ghSubmitting ? 'Creating…' : 'Create GitHub issue'"
            block
            @click="createIssue"
          />
          <UButton
            v-if="canEdit"
            size="md"
            color="neutral"
            variant="ghost"
            icon="i-heroicons-paper-clip"
            label="Attach to existing issue…"
            block
            :disabled="ghSubmitting"
            @click="openLinkDialog()"
          />
          <p v-if="!canEdit" class="text-sm text-muted">Not linked to a GitHub issue.</p>
        </template>

        <div
          v-else-if="needsRepository && canEdit"
          class="flex flex-col gap-2.5 p-3 rounded-lg border border-dashed border-default bg-elevated/40"
        >
          <div class="flex items-start gap-2">
            <UIcon
              name="i-heroicons-information-circle"
              class="size-4 text-muted shrink-0 mt-0.5"
            />
            <p class="text-sm text-muted leading-relaxed">
              The GitHub App is installed, but no repository is selected yet. Choose one to create
              or attach issues.
            </p>
          </div>
          <UButton
            :to="`/projects/${projectId}/integrations`"
            size="md"
            color="neutral"
            variant="outline"
            icon="i-simple-icons-github"
            label="Choose a repository"
            trailing-icon="i-heroicons-arrow-right"
            block
          />
        </div>
        <p v-else-if="needsRepository" class="text-sm text-muted">
          GitHub is connected but no repository is selected for this project.
        </p>

        <div
          v-else-if="canEdit"
          class="flex flex-col gap-2.5 p-3 rounded-lg border border-dashed border-default bg-elevated/40"
        >
          <div class="flex items-start gap-2">
            <UIcon
              name="i-heroicons-information-circle"
              class="size-4 text-muted shrink-0 mt-0.5"
            />
            <p class="text-sm text-muted leading-relaxed">
              Connect the GitHub App to this project to sync reports as issues.
            </p>
          </div>
          <UButton
            :to="`/projects/${projectId}/integrations`"
            size="md"
            color="neutral"
            variant="outline"
            icon="i-simple-icons-github"
            label="Set up GitHub integration"
            trailing-icon="i-heroicons-arrow-right"
            block
          />
        </div>
        <p v-else class="text-sm text-muted">GitHub isn't connected to this project.</p>
      </div>
    </section>

    <UnlinkDialog
      v-if="report.githubIssueNumber && report.githubIssueUrl"
      :issue-number="report.githubIssueNumber"
      :repo-full-name="ghRepoFullName(report.githubIssueUrl)"
      :link-kind="report.githubLinkKind"
      :open="unlinkOpen"
      @cancel="unlinkOpen = false"
      @confirm="unlink"
    />
    <LinkIssueDialog
      v-model:open="linkOpen"
      :project-id="projectId"
      :report-id="report.id"
      :initial-issue-number="linkInitial"
      @attached="emit('patched')"
    />
  </div>
</template>
