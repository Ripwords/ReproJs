<script setup lang="ts">
import PageHeader from "~/components/common/page-header.vue"
import AppErrorState from "~/components/common/app-error-state.vue"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import { describeApiError } from "~/utils/api-error"

useHead({ title: "Account" })

const { session, user, role, signOut } = useSession()
const toast = useToast()
const { confirm } = useConfirm()
const signingOut = ref<"current" | "others">()

async function endSessions(target: "current" | "others") {
  if (signingOut.value) return
  const others = target === "others"
  const ok = await confirm({
    title: others ? "Sign out other sessions?" : "Sign out here?",
    description: others
      ? "All other browsers and devices will need to sign in again. You'll stay signed in here."
      : "You'll return to the sign-in page. Your other sessions will stay active.",
    confirmLabel: others ? "Sign out others" : "Sign out",
    confirmColor: others ? "warning" : "primary",
    icon: "i-heroicons-arrow-right-on-rectangle",
  })
  if (!ok) return
  signingOut.value = target
  try {
    if (!others) {
      await signOut()
      return
    }
    await $fetch("/api/auth/revoke-other-sessions", {
      method: "POST",
      credentials: "include",
    })
    toast.add({
      title: "Other sessions signed out",
      color: "success",
      icon: "i-heroicons-check-circle",
    })
  } catch (err) {
    toast.add({
      title: others ? "Could not sign out other sessions" : "Could not sign out",
      description: describeApiError(err),
      color: "error",
      icon: "i-heroicons-exclamation-triangle",
    })
  } finally {
    signingOut.value = undefined
  }
}
</script>

<template>
  <div class="max-w-3xl space-y-6">
    <PageHeader
      eyebrow="Settings"
      title="Account"
      description="Review your profile, access and sign-in sessions."
    />
    <AppLoadingSkeleton
      v-if="!user && (session.isPending || session.isRefetching)"
      variant="card"
      role="status"
      aria-label="Loading profile"
    />
    <AppErrorState
      v-else-if="!user"
      role="alert"
      title="Could not load your profile"
      message="Try again to check your current session."
      @retry="session.refetch()"
    />
    <UCard v-else>
      <template #header>
        <h2 class="text-base font-semibold text-default">Profile</h2>
      </template>
      <div class="flex items-center gap-3">
        <UAvatar
          size="lg"
          aria-hidden="true"
          :text="(user.name?.trim() || user.email || '?').slice(0, 2).toUpperCase()"
        />
        <div class="min-w-0 wrap-anywhere">
          <p class="font-medium">{{ user.name?.trim() || user.email }}</p>
          <p v-if="user.name?.trim() && user.name !== user.email" class="text-sm text-muted">
            {{ user.email }}
          </p>
        </div>
      </div>
      <div class="mt-5 space-y-2 border-t border-default pt-5 text-sm">
        <h3 class="flex items-center gap-2 font-medium">
          Install role
          <UBadge
            variant="subtle"
            :color="role === 'admin' ? 'primary' : 'neutral'"
            class="capitalize"
            >{{ role ?? "Unavailable" }}</UBadge
          >
        </h3>
        <p class="text-muted" v-if="role">
          {{
            role === "admin"
              ? "You can manage users and integrations and have owner access to every project."
              : "You can access projects you belong to. Your role in each project determines what you can do there."
          }}
        </p>
      </div>
      <template #footer>
        <UButton
          to="/settings/identities"
          color="neutral"
          variant="link"
          class="px-0"
          icon="i-simple-icons-github"
          trailing-icon="i-heroicons-arrow-right"
          label="Manage linked accounts"
        />
      </template>
    </UCard>
    <UCard>
      <template #header><h2 class="text-base font-semibold text-default">Sessions</h2></template>
      <div class="space-y-5 text-sm">
        <div class="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <h3 class="font-medium">This browser</h3>
            <p class="mt-1 text-muted">Keep your other sessions active.</p>
          </div>
          <UButton
            label="Sign out"
            color="neutral"
            variant="outline"
            :disabled="!!signingOut"
            :loading="signingOut === 'current'"
            @click="endSessions('current')"
          />
        </div>
        <div
          class="flex flex-col items-start justify-between gap-3 border-t border-default pt-5 sm:flex-row sm:items-center"
        >
          <div>
            <h3 class="font-medium">Other browsers and devices</h3>
            <p class="mt-1 text-muted">Sign out everywhere else and stay signed in here.</p>
          </div>
          <UButton
            label="Sign out all other sessions"
            class="shrink-0"
            color="warning"
            variant="soft"
            :disabled="!!signingOut"
            :loading="signingOut === 'others'"
            @click="endSessions('others')"
          />
        </div>
      </div>
    </UCard>
  </div>
</template>
