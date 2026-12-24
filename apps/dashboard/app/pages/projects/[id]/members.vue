<script setup lang="ts">
import type {
  ProjectDTO,
  ProjectInvitationDTO,
  ProjectMemberDTO,
  ProjectRole,
} from "@reprojs/shared"
import PageHeader from "~/components/common/page-header.vue"
import RelativeTime from "~/components/common/relative-time.vue"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import AppEmptyState from "~/components/common/app-empty-state.vue"
import AppErrorState from "~/components/common/app-error-state.vue"
import { describeApiError } from "~/utils/api-error"
import { formatRelative } from "~/utils/date-format"
import { projectRoleChangeConfirm } from "~/utils/role-change-confirm"

const route = useRoute()
const base = `/api/projects/${String(route.params.id)}` as const
const lastProjectId = useCookie<string | null>("last-project-id")
const toast = useToast()
const { confirm } = useConfirm()
const { user: sessionUser, isAdmin } = useSession()

const {
  data: project,
  error: projectError,
  refresh: refreshProject,
} = await useApi<ProjectDTO>(base)
const isOwner = computed(() => project.value?.effectiveRole === "owner")
const {
  data: members,
  error: memberError,
  pending,
  refresh,
} = useApi<ProjectMemberDTO[]>(`${base}/members`, { lazy: true })
const {
  data: invitations,
  error: inviteError,
  pending: loadingInvites,
  refresh: refreshInvites,
} = useApi<ProjectInvitationDTO[]>(`${base}/invitations`, { immediate: isOwner.value, lazy: true })

useHead({ title: () => (project.value?.name ? `${project.value.name} · Members` : "Members") })

const roles: Record<ProjectRole, { label: string; description: string }> = {
  viewer: { label: "Viewer", description: "Read reports and comments without making changes." },
  manager: {
    label: "Manager",
    description:
      "Triage reports one at a time or in bulk. Change status, priority, assignees and tags, and link or unlink GitHub issues. Managers can’t manage members, settings, keys or integrations.",
  },
  developer: {
    label: "Developer",
    description: "Do everything a manager can, plus create GitHub labels and retry failed syncs.",
  },
  owner: {
    label: "Owner",
    description:
      "Full developer access, plus managing members, settings and integrations. Owners can rotate keys and delete the project.",
  },
}
const roleOptions = (["viewer", "manager", "developer", "owner"] as const).map((value) => ({
  value,
  label: roles[value].label,
}))
const roleFilters = [{ label: "All roles", value: "all" as const }, ...roleOptions]
const search = ref("")
const roleFilter = ref<ProjectRole | "all">("all")
const showInvites = ref(false)
const filtersActive = computed(() => !!search.value.trim() || roleFilter.value !== "all")
const now = useNow({ interval: 60_000 })

function resetFilters() {
  search.value = ""
  roleFilter.value = "all"
}

watch(isOwner, (allowed) => {
  if (allowed) void refreshInvites()
  else showInvites.value = false
})

function matches(person: ProjectMemberDTO | ProjectInvitationDTO) {
  if (roleFilter.value !== "all" && person.role !== roleFilter.value) return false
  const name = "name" in person ? (person.name ?? "") : ""
  return `${name} ${person.email}`.toLowerCase().includes(search.value.trim().toLowerCase())
}

const visibleMembers = computed(() =>
  (members.value ?? [])
    .filter(matches)
    .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email)),
)
const visibleInvites = computed(() => (invitations.value ?? []).filter(matches).reverse())
const resultCount = computed(() =>
  showInvites.value ? visibleInvites.value.length : visibleMembers.value.length,
)
const listError = computed(() => (showInvites.value ? inviteError.value : memberError.value))
const loading = computed(() => (showInvites.value ? loadingInvites.value : pending.value))
const lastOwnerId = computed(() => {
  const owners = members.value?.filter((member) => member.role === "owner")
  return owners?.length === 1 ? owners[0]?.userId : undefined
})

async function reloadAccess() {
  const wasOwner = isOwner.value
  await Promise.all([refreshProject(), refresh()])
  // The owner watcher handles newly granted access.
  if (wasOwner && isOwner.value) await refreshInvites()
}

const inviteOpen = ref(false)
const inviteEmail = ref("")
const inviteRole = ref<ProjectRole>("manager")
const inviteFailure = ref("")
const inviting = ref(false)
const busy = ref("")
const locked = computed(() => !!busy.value || inviting.value)
const listControls = ref<HTMLDivElement | null>(null)

watch(locked, async (active) => {
  if (active) return
  await nextTick()
  // A removed or filtered row can take the focused control with it.
  if (document.activeElement === document.body) listControls.value?.focus()
})
const duplicate = computed(() => {
  const email = inviteEmail.value.trim().toLowerCase()
  if (members.value?.some((member) => member.email.toLowerCase() === email))
    return "This person is already a member."
  if (invitations.value?.some((inv) => inv.email.toLowerCase() === email))
    return "Already invited. Open Pending invites to resend or revoke the link."
  return ""
})

function openInvite() {
  inviteEmail.value = ""
  inviteRole.value = "manager"
  inviteFailure.value = ""
  inviteOpen.value = true
}

async function sendInvite() {
  const email = inviteEmail.value.trim()
  if (!email || duplicate.value || locked.value || !isOwner.value) return
  inviting.value = true
  inviteFailure.value = ""
  try {
    const created = await $fetch<ProjectInvitationDTO>(`${base}/invitations`, {
      method: "POST",
      credentials: "include",
      body: { email, role: inviteRole.value },
    })
    inviteOpen.value = false
    resetFilters()
    showInvites.value = true
    toast.add({
      title: "Invitation created",
      description: `${created.email} · ${roles[created.role].label}`,
      color: "success",
      icon: "i-heroicons-check-circle",
    })
    await Promise.all([refresh(), refreshInvites()])
  } catch (err) {
    inviteFailure.value = describeApiError(err)
  } finally {
    inviting.value = false
  }
}

async function changeMember(member: ProjectMemberDTO, next: ProjectRole | null) {
  if (
    !sessionUser.value?.id ||
    locked.value ||
    !isOwner.value ||
    member.userId === lastOwnerId.value ||
    member.role === next
  )
    return
  const isSelf = member.userId === sessionUser.value?.id
  const ok = await confirm(
    next
      ? projectRoleChangeConfirm({
          email: member.email,
          to: next,
          isSelf,
          selfIsAdmin: isAdmin.value,
        })
      : {
          title: isSelf ? "Leave this project?" : "Remove project member?",
          description: isSelf
            ? isAdmin.value
              ? "Your membership will be removed. As an install admin, you’ll keep owner access."
              : "You’ll lose access immediately. An owner will need to invite you back."
            : `${member.email} will lose access to this project unless they’re an install admin. Their account and other projects won’t change.`,
          confirmLabel: isSelf ? "Leave project" : "Remove member",
          confirmColor: "error",
          icon: "i-heroicons-user-minus",
        },
  )
  if (!ok) return
  busy.value = member.userId
  try {
    const path = `${base}/members/${member.userId}` as const
    if (next) {
      await $fetch(path, { method: "PATCH", credentials: "include", body: { role: next } })
    } else {
      await $fetch(path, { method: "DELETE", credentials: "include" })
    }
    toast.add({
      title: next ? `Role changed to ${roles[next].label}` : "Membership removed",
      description: member.email,
      color: "success",
      icon: "i-heroicons-check-circle",
    })
    if (isSelf && !next && !isAdmin.value) {
      lastProjectId.value = null
      await refreshProjectsList()
      await navigateTo("/")
      return
    }
    await Promise.all([refresh(), isSelf && refreshProject(), isSelf && refreshProjectsList()])
  } catch (err) {
    toast.add({
      title: next ? "Could not update role" : "Could not remove member",
      description: describeApiError(err),
      color: "error",
    })
    await refresh()
  } finally {
    busy.value = ""
  }
}

async function manageInvite(inv: ProjectInvitationDTO, action: "resend" | "revoke") {
  if (locked.value || !isOwner.value) return
  const resend = action === "resend"
  if (
    !resend &&
    !(await confirm({
      title: "Revoke invitation?",
      description: `${inv.email} won’t be able to join as ${roles[inv.role].label} with this link. You can invite them again later.`,
      confirmLabel: "Revoke invitation",
      confirmColor: "error",
    }))
  )
    return
  busy.value = `${action}-${inv.id}`
  try {
    if (resend) {
      await $fetch(`${base}/invitations/${inv.id}/resend`, {
        method: "POST",
        credentials: "include",
      })
    } else {
      await $fetch(`${base}/invitations/${inv.id}`, { method: "DELETE", credentials: "include" })
    }
    toast.add({
      title: resend ? "Invitation renewed for 7 days" : "Invitation revoked",
      description: inv.email,
      color: "success",
      icon: "i-heroicons-check-circle",
    })
  } catch (err) {
    toast.add({
      title: resend ? "Could not resend invitation" : "Could not revoke invitation",
      description: describeApiError(err),
      color: "error",
    })
  } finally {
    await Promise.all([refreshInvites(), refresh()])
    busy.value = ""
  }
}
</script>

<template>
  <div class="min-w-0 space-y-5">
    <PageHeader
      eyebrow="Project"
      title="Members"
      class="max-sm:flex-col max-sm:items-stretch"
      :description="
        isOwner
          ? 'Manage project access and invitations.'
          : 'Project owners and install admins can invite people, change roles and remove members.'
      "
    >
      <template #actions>
        <UButton
          v-if="isOwner"
          label="Invite member"
          icon="i-heroicons-user-plus"
          :disabled="locked"
          @click="openInvite"
        />
      </template>
    </PageHeader>

    <AppErrorState
      v-if="projectError"
      title="Couldn’t load project access"
      :message="describeApiError(projectError)"
      @retry="refreshProject()"
    />
    <template v-else>
      <details class="rounded-xl border border-default bg-default text-sm">
        <summary
          class="cursor-pointer rounded-xl px-4 py-3 font-medium text-default focus-visible:outline-primary"
        >
          What can each role do?
        </summary>
        <dl class="grid gap-4 px-4 pb-4 sm:grid-cols-2">
          <div v-for="role in roles" :key="role.label">
            <dt class="font-medium text-default">{{ role.label }}</dt>
            <dd class="mt-1 text-muted">{{ role.description }}</dd>
          </div>
        </dl>
        <p class="border-t border-default px-4 py-3 text-muted">
          Only owners manage access, settings, keys and integrations. Install admins have owner
          access even if they aren’t listed here.
        </p>
      </details>

      <div
        ref="listControls"
        tabindex="-1"
        role="group"
        aria-label="Member list controls"
        class="flex flex-wrap items-center justify-between gap-3 rounded-md focus-visible:outline-primary"
      >
        <div v-if="isOwner" role="group" aria-label="People to show" class="flex flex-wrap gap-1">
          <UButton
            label="Members"
            size="sm"
            :variant="showInvites ? 'ghost' : 'soft'"
            :color="showInvites ? 'neutral' : 'primary'"
            :aria-pressed="!showInvites"
            @click="showInvites = false"
          >
            <template #trailing
              ><span v-if="members" class="tabular-nums">{{ members.length }}</span></template
            >
          </UButton>
          <UButton
            label="Pending invites"
            size="sm"
            :variant="showInvites ? 'soft' : 'ghost'"
            :color="showInvites ? 'primary' : 'neutral'"
            :aria-pressed="showInvites"
            @click="showInvites = true"
          >
            <template #trailing>
              <span v-if="inviteError" class="text-error" aria-label="Could not load invitations"
                >!</span
              >
              <span v-else-if="invitations" class="tabular-nums">{{ invitations.length }}</span>
            </template>
          </UButton>
        </div>
        <div class="flex w-full min-w-0 flex-wrap gap-2 sm:w-auto">
          <UInput
            v-model="search"
            type="search"
            icon="i-heroicons-magnifying-glass"
            class="min-w-32 flex-1 sm:w-56"
            :placeholder="showInvites ? 'Search email' : 'Name or email'"
            :aria-label="
              showInvites ? 'Search invites by email' : 'Search members by name or email'
            "
          />
          <USelect
            v-model="roleFilter"
            :items="roleFilters"
            class="w-28"
            aria-label="Filter by project role"
          />
          <UButton
            icon="i-heroicons-arrow-path"
            color="neutral"
            variant="ghost"
            aria-label="Refresh project access"
            title="Refresh project access"
            :loading="pending || (isOwner && loadingInvites)"
            :disabled="locked"
            @click="reloadAccess"
          />
          <UButton
            v-if="filtersActive"
            label="Clear"
            color="neutral"
            variant="ghost"
            aria-label="Clear search and role filter"
            @click="resetFilters"
          />
        </div>
      </div>

      <AppErrorState
        v-if="listError"
        :title="showInvites ? 'Couldn’t load invitations' : 'Couldn’t load members'"
        :message="describeApiError(listError)"
        @retry="showInvites ? refreshInvites() : refresh()"
      />
      <div v-else-if="loading && !(showInvites ? invitations : members)" role="status">
        <span class="sr-only">{{ showInvites ? "Loading invitations" : "Loading members" }}</span>
        <AppLoadingSkeleton variant="table" :rows="4" />
      </div>
      <template v-else>
        <p role="status" class="sr-only">
          {{ resultCount }} {{ showInvites ? "invitations" : "members" }} shown
        </p>
        <AppEmptyState
          v-if="!resultCount && filtersActive"
          icon="i-heroicons-magnifying-glass"
          :title="showInvites ? 'No matching invitations' : 'No matching members'"
          description="Try another search or choose a different role."
          action-label="Clear filters"
          @action="resetFilters"
        />
        <AppEmptyState
          v-else-if="!resultCount"
          :icon="showInvites ? 'i-heroicons-envelope' : 'i-heroicons-users'"
          :title="showInvites ? 'No pending invitations' : 'No project members yet'"
          :description="
            showInvites
              ? 'New invitations appear here until they’re accepted, declined or revoked.'
              : 'Invite someone to start reviewing reports together.'
          "
          :action-label="isOwner && !locked ? 'Invite member' : undefined"
          @action="openInvite"
        />

        <UCard v-else :ui="{ body: 'p-0 sm:p-0' }" :aria-busy="loading">
          <ul
            v-if="showInvites && isOwner"
            class="divide-y divide-default"
            aria-label="Pending invitations"
          >
            <li
              v-for="inv in visibleInvites"
              :key="inv.id"
              class="flex flex-col gap-3 p-4 text-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div class="min-w-0 space-y-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-medium text-default [overflow-wrap:anywhere]">{{
                    inv.email
                  }}</span>
                  <UBadge variant="subtle" color="neutral">{{ roles[inv.role].label }}</UBadge>
                </div>
                <p class="text-muted [overflow-wrap:anywhere]">
                  <RelativeTime :value="inv.createdAt" prefix="Invited" />
                  <span v-if="inv.invitedByEmail"> by {{ inv.invitedByEmail }}</span>
                </p>
                <time
                  :datetime="inv.expiresAt"
                  data-allow-mismatch
                  :class="
                    Date.parse(inv.expiresAt) <= now.getTime() ? 'text-warning' : 'text-muted'
                  "
                >
                  {{ Date.parse(inv.expiresAt) <= now.getTime() ? "Expired" : "Expires" }}
                  {{ formatRelative(inv.expiresAt, { now: now.getTime() }) }}
                </time>
              </div>
              <div class="flex shrink-0 gap-2">
                <UButton
                  label="Resend"
                  color="neutral"
                  variant="outline"
                  :aria-label="`Resend invitation to ${inv.email}`"
                  :loading="busy === 'resend-' + inv.id"
                  :disabled="locked"
                  @click="manageInvite(inv, 'resend')"
                />
                <UButton
                  label="Revoke"
                  color="error"
                  variant="ghost"
                  :aria-label="`Revoke invitation for ${inv.email}`"
                  :loading="busy === 'revoke-' + inv.id"
                  :disabled="locked"
                  @click="manageInvite(inv, 'revoke')"
                />
              </div>
            </li>
          </ul>
          <ul v-else class="divide-y divide-default" aria-label="Project members">
            <li
              v-for="member in visibleMembers"
              :key="member.userId"
              class="flex flex-col gap-3 p-4 text-sm sm:flex-row sm:items-center"
            >
              <div class="flex min-w-0 flex-1 items-start gap-3">
                <UAvatar
                  size="sm"
                  aria-hidden="true"
                  :text="(member.name?.trim() || member.email).slice(0, 2).toUpperCase()"
                />
                <div class="min-w-0 [overflow-wrap:anywhere]">
                  <p class="font-medium text-default">
                    {{ member.name?.trim() || member.email }}
                    <UBadge v-if="member.userId === sessionUser?.id" size="sm" variant="subtle"
                      >You</UBadge
                    >
                  </p>
                  <p v-if="member.name?.trim()" class="text-muted">{{ member.email }}</p>
                  <p
                    v-if="isOwner && member.userId === lastOwnerId"
                    class="mt-1 text-xs text-muted"
                  >
                    Assign another owner before changing or removing this owner.
                  </p>
                </div>
              </div>
              <div class="flex flex-wrap items-center justify-between gap-3 sm:gap-5">
                <span class="text-xs text-muted"
                  ><RelativeTime prefix="Joined" :value="member.joinedAt"
                /></span>
                <div class="flex items-center gap-2" :class="{ 'sm:w-44': isOwner }">
                  <template v-if="isOwner && sessionUser?.id && member.userId !== lastOwnerId">
                    <USelect
                      :model-value="member.role"
                      :items="roleOptions"
                      class="w-32"
                      :disabled="locked"
                      :loading="busy === member.userId"
                      :aria-label="`Project role for ${member.email}`"
                      @update:model-value="changeMember(member, $event)"
                    />
                    <UButton
                      icon="i-heroicons-user-minus"
                      color="error"
                      variant="ghost"
                      :disabled="locked"
                      :aria-label="`Remove ${member.email} from project`"
                      :title="member.userId === sessionUser?.id ? 'Leave project' : 'Remove member'"
                      @click="changeMember(member, null)"
                    />
                  </template>
                  <UBadge v-else color="neutral" variant="subtle">{{
                    roles[member.role].label
                  }}</UBadge>
                </div>
              </div>
            </li>
          </ul>
        </UCard>
      </template>
    </template>

    <UModal
      v-model:open="inviteOpen"
      title="Invite member"
      description="We’ll email a link that expires in 7 days."
      :dismissible="!inviting"
      :close="!inviting"
      :ui="{ content: 'max-w-md' }"
    >
      <template #body>
        <form class="space-y-5" @submit.prevent="sendInvite">
          <UFormField label="Email address" name="email" required :error="duplicate || undefined">
            <UInput
              v-model="inviteEmail"
              type="email"
              required
              autofocus
              autocomplete="email"
              placeholder="person@company.com"
              class="w-full"
              :disabled="inviting"
              @input="inviteFailure = ''"
            />
          </UFormField>
          <UFormField label="Project role" name="role">
            <USelect
              v-model="inviteRole"
              :items="roleOptions"
              class="w-full"
              :disabled="inviting"
              aria-describedby="invite-role-description"
            />
            <p
              id="invite-role-description"
              aria-live="polite"
              class="mt-2 text-sm"
              :class="inviteRole === 'owner' ? 'text-warning' : 'text-muted'"
            >
              {{ roles[inviteRole].description }}
            </p>
          </UFormField>
          <p v-if="inviteFailure" role="alert" class="text-sm text-error [overflow-wrap:anywhere]">
            {{ inviteFailure }}
          </p>
          <div class="flex justify-end gap-2">
            <UButton
              type="button"
              label="Cancel"
              color="neutral"
              variant="ghost"
              :disabled="inviting"
              @click="inviteOpen = false"
            />
            <UButton
              type="submit"
              :label="inviteRole === 'owner' ? 'Invite as owner' : 'Send invite'"
              :loading="inviting"
              :disabled="!!duplicate || !inviteEmail.trim()"
            />
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>
