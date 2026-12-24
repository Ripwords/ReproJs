<script setup lang="ts">
import type { InstallRole, UpdateUserInput, UserDTO, UserStatus } from "@reprojs/shared"
import PageHeader from "~/components/common/page-header.vue"
import RelativeTime from "~/components/common/relative-time.vue"
import AppEmptyState from "~/components/common/app-empty-state.vue"
import AppErrorState from "~/components/common/app-error-state.vue"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import InviteDialog from "~/components/settings/users/invite-dialog.vue"
import { describeApiError } from "~/utils/api-error"
import { installRoleChangeConfirm } from "~/utils/role-change-confirm"

definePageMeta({ middleware: "admin-only" })
useHead({ title: "Users" })

const toast = useToast()
const { confirm } = useConfirm()
const { user: sessionUser, session } = useSession()
const {
  data: users,
  pending,
  error,
  refresh,
} = await useFetch<UserDTO[]>("/api/users", { lazy: true, credentials: "include" })
const list = computed<UserDTO[]>(() => users.value ?? [])
const search = ref("")
const status = ref<UserStatus | "all">("all")
const role = ref<InstallRole | "all">("all")
const inviteOpen = ref(false)
const saving = ref<string>()
const roles = [
  { label: "Member", value: "member" },
  { label: "Admin", value: "admin" },
] satisfies { label: string; value: InstallRole }[]
const roleFilters = [{ label: "All roles", value: "all" } as const, ...roles]
const labels = { active: "Active", invited: "Pending invite", disabled: "Disabled" }
const colors = { active: "success", invited: "warning", disabled: "neutral" } as const
const statuses = computed(() => [
  { label: "All", value: "all", count: list.value.length } as const,
  ...(["active", "invited", "disabled"] as const).map((value) => ({
    value,
    label: value === "invited" ? "Pending invites" : labels[value],
    count: list.value.filter((user) => user.status === value).length,
  })),
])
const filtered = computed(() => {
  const query = search.value.trim().toLowerCase()
  return list.value.filter(
    (user) =>
      (status.value === "all" || status.value === user.status) &&
      (role.value === "all" || role.value === user.role) &&
      (!query || [user.name, user.email].some((text) => text?.toLowerCase().includes(query))),
  )
})

const batchSize = 25
const limit = ref(batchSize)
const summary = ref<HTMLElement>()
watch([search, status, role], () => {
  limit.value = batchSize
})

const rows = ref<HTMLUListElement>()
async function showMore() {
  const firstNewRow = limit.value
  limit.value += batchSize
  await nextTick()
  rows.value?.children[firstNewRow]?.querySelector<HTMLElement>("button")?.focus()
}

function resetFilters() {
  search.value = ""
  status.value = "all"
  role.value = "all"
}

function showInvite(user: UserDTO) {
  if (error.value) void refresh()
  users.value = [user, ...list.value.filter((item) => item.id !== user.id)].slice(0, 500)
  resetFilters()
  status.value = "invited"
}

async function changeRole(user: UserDTO, next: InstallRole) {
  if (user.role === next || saving.value) return
  const ok = await confirm(
    installRoleChangeConfirm({
      email: user.email,
      to: next,
      isSelf: user.id === sessionUser.value?.id,
    }),
  )
  if (ok) await update(user, { role: next })
}

async function toggleAccess(user: UserDTO) {
  const restore = user.status === "disabled"
  const self = user.id === sessionUser.value?.id
  const ok = await confirm({
    title: restore ? "Reactivate user?" : self ? "Disable your own account?" : "Disable user?",
    description: restore
      ? `${user.email} will be able to sign in as ${user.role === "admin" ? "an admin with access to every project" : "a member"}. No new invitation will be sent.`
      : self
        ? "You'll be signed out everywhere. Only another admin can restore your access."
        : user.status === "invited"
          ? `${user.email} won't be able to sign in unless you reactivate this account.`
          : `${user.email} will be signed out everywhere and lose access to all projects until reactivated.`,
    confirmLabel: restore ? "Reactivate" : self ? "Disable my account" : "Disable user",
    confirmColor: restore ? "primary" : "error",
    icon: restore ? "i-heroicons-arrow-path" : "i-heroicons-no-symbol",
  })
  if (ok) await update(user, { status: restore ? "active" : "disabled" })
}

async function update(user: UserDTO, body: UpdateUserInput) {
  if (saving.value) return
  saving.value = user.id
  try {
    const updated = await $fetch<UserDTO>(`/api/users/${user.id}`, {
      method: "PATCH",
      credentials: "include",
      body,
    })
    users.value = list.value.map((item) => (item.id === updated.id ? updated : item))
    if (!filtered.value.some((item) => item.id === updated.id)) {
      await nextTick()
      summary.value?.focus()
    }
    toast.add({
      title: body.role
        ? "Role updated"
        : updated.status === "disabled"
          ? "User disabled"
          : "User reactivated",
      description: `${updated.email} · ${updated.role} · ${labels[updated.status]}`,
      color: "success",
      icon: "i-heroicons-check-circle",
    })
    if (
      updated.id === sessionUser.value?.id &&
      (updated.status === "disabled" || updated.role !== "admin")
    ) {
      window.location.replace(updated.status === "disabled" ? "/auth/sign-in" : "/")
    }
  } catch (err) {
    toast.add({
      title: "Could not update user",
      description: describeApiError(err),
      color: "error",
    })
  } finally {
    saving.value = undefined
  }
}
</script>

<template>
  <div class="min-w-0 space-y-6">
    <PageHeader
      eyebrow="Admin"
      title="Users"
      class="max-sm:flex-col max-sm:items-start"
      description="Manage who can sign in and what they can access."
    >
      <template #actions>
        <UButton
          label="Invite user"
          icon="i-heroicons-plus"
          :disabled="pending || !!saving"
          @click="inviteOpen = true"
        />
      </template>
    </PageHeader>
    <AppLoadingSkeleton
      v-if="!users && (pending || !error)"
      variant="table"
      role="status"
      aria-label="Loading users"
    />
    <AppErrorState
      v-else-if="error"
      role="alert"
      title="Could not load users"
      :message="describeApiError(error)"
      @retry="refresh()"
    />
    <AppErrorState
      v-else-if="!sessionUser?.id && !session.isPending && !session.isRefetching"
      role="alert"
      title="Could not verify your session"
      message="Retry to manage user access."
      @retry="session.refetch()"
    />
    <template v-else>
      <div class="space-y-3">
        <div
          class="flex flex-wrap items-center gap-2"
          role="group"
          aria-label="Filter by account status"
        >
          <UButton
            v-for="item in statuses"
            :key="item.value"
            size="sm"
            :color="status === item.value ? 'primary' : 'neutral'"
            :variant="status === item.value ? 'soft' : 'ghost'"
            :aria-pressed="status === item.value"
            @click="status = item.value"
          >
            {{ item.label }} <span class="tabular-nums">{{ item.count }}</span>
          </UButton>
        </div>
        <div class="flex flex-wrap gap-2">
          <UInput
            v-model="search"
            type="search"
            icon="i-heroicons-magnifying-glass"
            class="min-w-0 w-full sm:w-auto sm:flex-auto sm:max-w-sm"
            placeholder="Search by name or email"
            aria-label="Search by name or email"
          />
          <USelect
            v-model="role"
            :items="roleFilters"
            class="w-32"
            aria-label="Filter by install role"
          />
          <UButton
            color="neutral"
            variant="outline"
            icon="i-heroicons-arrow-path"
            aria-label="Refresh users"
            :loading="pending"
            :disabled="!!saving"
            @click="refresh()"
          />
        </div>
        <p ref="summary" tabindex="-1" class="text-sm text-muted" role="status">
          <span v-if="filtered.length > limit">Showing {{ limit }} of </span>
          {{ filtered.length }} {{ filtered.length === 1 ? "user" : "users" }}
          <span v-if="list.length === 500"> · Only the 500 newest accounts are available.</span>
          <span v-if="status === 'invited'">
            · Invitations stay pending until the first sign-in.</span
          >
        </p>
      </div>
      <AppEmptyState
        v-if="!list.length"
        title="No users yet"
        icon="i-heroicons-users"
        action-label="Invite user"
        @action="inviteOpen = true"
      />
      <AppEmptyState
        v-else-if="!filtered.length"
        title="No matching users"
        icon="i-heroicons-magnifying-glass"
        description="Try a different name, email or filter."
        action-label="Clear filters"
        @action="resetFilters"
      />
      <div v-else class="overflow-hidden rounded-xl border border-default bg-default">
        <div
          aria-hidden="true"
          class="hidden lg:grid grid-cols-[1fr_8rem_8rem_7rem_7rem] gap-3 bg-muted px-4 py-2.5 text-sm font-medium text-muted"
        >
          <span>User</span><span>Install role</span><span>Status</span><span>Created</span
          ><span class="text-right">Access</span>
        </div>
        <ul ref="rows" aria-label="Users" class="divide-y divide-default">
          <li
            v-for="user in filtered.slice(0, limit)"
            :key="user.id"
            class="grid grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 lg:grid-cols-[1fr_8rem_8rem_7rem_7rem]"
          >
            <div class="col-span-2 flex min-w-0 items-center gap-3 lg:col-span-1">
              <UAvatar
                aria-hidden="true"
                size="sm"
                :text="(user.name?.trim() || user.email).slice(0, 2).toUpperCase()"
              />
              <div class="min-w-0 text-sm wrap-anywhere">
                <p class="font-medium">
                  {{ user.name?.trim() || user.email }}
                  <UBadge
                    v-if="user.id === sessionUser?.id"
                    size="sm"
                    color="neutral"
                    variant="soft"
                    >You</UBadge
                  >
                </p>
                <p v-if="user.name?.trim() && user.name !== user.email" class="text-muted">
                  {{ user.email }}
                </p>
              </div>
            </div>
            <USelect
              :model-value="user.role"
              :items="roles"
              :aria-label="`Install role for ${user.email}`"
              class="w-28"
              :disabled="!!saving || pending || !sessionUser?.id"
              @update:model-value="changeRole(user, $event)"
            />
            <UBadge
              :color="colors[user.status]"
              variant="subtle"
              class="justify-self-end lg:justify-self-start"
              >{{ labels[user.status] }}</UBadge
            >
            <div class="text-sm text-muted">
              <span class="lg:sr-only">Created </span
              ><RelativeTime :value="user.createdAt" compact />
            </div>
            <UButton
              class="justify-self-end"
              variant="ghost"
              :color="user.status === 'disabled' ? 'primary' : 'neutral'"
              :label="user.status === 'disabled' ? 'Reactivate' : 'Disable'"
              :aria-label="`${user.status === 'disabled' ? 'Reactivate' : 'Disable'} ${user.email}`"
              :loading="saving === user.id"
              :disabled="!!saving || pending || !sessionUser?.id"
              @click="toggleAccess(user)"
            />
          </li>
        </ul>
        <div v-if="filtered.length > limit" class="flex justify-center border-t border-default p-3">
          <UButton
            variant="outline"
            color="neutral"
            :label="`Show ${Math.min(batchSize, filtered.length - limit)} more users`"
            @click="showMore"
          />
        </div>
      </div>
      <p class="text-sm leading-relaxed text-muted">
        <strong class="text-default">Admins</strong> manage users and have owner access to every
        project. <strong class="text-default">Members</strong> have the permissions assigned to them
        in each project they join. Keep at least one active admin.
      </p>
    </template>
    <InviteDialog v-model:open="inviteOpen" @invited="showInvite" />
  </div>
</template>
