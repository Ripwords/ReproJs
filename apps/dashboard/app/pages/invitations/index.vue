<script setup lang="ts">
import RelativeTime from "~/components/common/relative-time.vue"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import AppEmptyState from "~/components/common/app-empty-state.vue"
import AppErrorState from "~/components/common/app-error-state.vue"
import type { PendingInvitationDTO } from "@reprojs/shared"

useHead({ title: "Pending invitations" })
const { user } = useSession()
const { data, pending, error, refresh } = await useApi<PendingInvitationDTO[]>("/api/invitations", {
  default: () => [],
})
const search = ref("")
const query = computed(() => search.value.trim().toLowerCase())
const invites = computed(() =>
  (data.value ?? []).toSorted((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt)),
)
const results = computed(() =>
  invites.value.filter((inv) =>
    [inv.projectName, inv.inviterName, inv.inviterEmail, inv.role].some((value) =>
      value?.toLowerCase().includes(query.value),
    ),
  ),
)
const searchInput = useTemplateRef<{ inputRef: HTMLInputElement | null }>("searchInput")
function clearSearch() {
  search.value = ""
  searchInput.value?.inputRef?.focus()
}
</script>

<template>
  <div class="max-w-2xl mx-auto space-y-5 sm:mt-8">
    <header>
      <div class="flex items-center justify-between gap-3">
        <h1 class="text-2xl font-semibold text-default tracking-tight">Pending invitations</h1>
        <UButton
          icon="i-heroicons-arrow-path"
          aria-label="Refresh invitations"
          color="neutral"
          variant="ghost"
          :loading="pending"
          @click="refresh()"
        />
      </div>
      <p class="mt-1.5 text-sm text-muted wrap-anywhere">
        Review project invitations sent to {{ user?.email || "your account" }} before you join.
      </p>
    </header>
    <div v-if="pending && !invites.length" class="space-y-3" role="status">
      <span class="sr-only">Loading invitations</span>
      <AppLoadingSkeleton v-for="n in 2" :key="n" variant="card" />
    </div>
    <AppErrorState
      v-else-if="error"
      title="Couldn’t load invitations"
      message="Check your connection and try again."
      @retry="refresh()"
    />
    <AppEmptyState
      v-else-if="!invites.length"
      icon="i-heroicons-envelope-open"
      title="No pending invitations"
      description="Expecting an invitation? Check that you’re signed in with the email address the project owner invited."
      action-label="Go to dashboard"
      action-to="/"
    />
    <template v-else>
      <div class="space-y-3">
        <UInput
          v-if="invites.length > 1 || search"
          ref="searchInput"
          v-model="search"
          type="search"
          icon="i-heroicons-magnifying-glass"
          placeholder="Search projects, people or roles"
          aria-label="Search invitations by project, inviter or role"
          class="w-full"
          @keydown.esc.stop="clearSearch"
        />
        <p class="text-sm text-muted" role="status">
          {{ query ? `${results.length} of ` : "" }}{{ invites.length }} pending
          <span v-if="results.length > 1"> · Soonest to expire first</span>
        </p>
      </div>
      <AppEmptyState
        v-if="!results.length"
        title="No matching invitations"
        icon="i-heroicons-magnifying-glass"
        action-label="Clear search"
        @action="clearSearch"
      />
      <ul v-else class="divide-y divide-default rounded-xl border border-default bg-default">
        <li
          v-for="inv in results"
          :key="inv.token"
          class="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 sm:p-5"
        >
          <div class="min-w-0 wrap-anywhere">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="font-semibold text-default">{{ inv.projectName }}</h2>
              <UBadge color="neutral" variant="subtle" class="capitalize">{{ inv.role }}</UBadge>
            </div>
            <p class="mt-1 text-sm text-muted">
              Invited by {{ inv.inviterName || inv.inviterEmail || "a project owner" }}
            </p>
            <div class="mt-2 flex items-center gap-1.5 text-sm text-toned">
              <UIcon name="i-heroicons-clock" class="size-4" aria-hidden="true" />
              <RelativeTime :value="inv.expiresAt" prefix="Expires" />
            </div>
          </div>
          <UButton
            :to="`/invitations/${inv.token}`"
            label="Review"
            :aria-label="`Review invitation to ${inv.projectName} as ${inv.role}`"
            trailing-icon="i-heroicons-arrow-right"
            class="justify-center shrink-0"
          />
        </li>
      </ul>
    </template>
  </div>
</template>
