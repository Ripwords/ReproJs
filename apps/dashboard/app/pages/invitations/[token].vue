<script setup lang="ts">
import type { InvitationDetailDTO, PendingInvitationDTO, ProjectRole } from "@reprojs/shared"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import { describeApiError } from "~/utils/api-error"
import { formatAbsolute } from "~/utils/date-format"
import { signInPathFor } from "~~/shared/auth-redirect"

useHead({ title: "Project invitation" })
const route = useRoute()
const token = encodeURIComponent(String(route.params.token))
const signInPath = signInPathFor(`/invitations/${token}`)
const toast = useToast()
const { user, signOut } = useSession()
const { confirm } = useConfirm()
const { refresh: refreshInvitations } = await useApi<PendingInvitationDTO[]>("/api/invitations", {
  default: () => [],
})
const {
  data: invite,
  error,
  pending,
  refresh,
} = await useApi<InvitationDetailDTO>(`/api/invitations/${token}`)
const busy = ref<"accept" | "decline" | "switch" | null>(null)

const roles: Record<ProjectRole, string> = {
  viewer: "You can read bug reports and review screenshots and session replays.",
  manager: "You can triage reports, set priorities, assign teammates and link GitHub issues.",
  developer: "You can triage reports, link GitHub issues and retry failed GitHub syncs.",
  owner: "You can manage reports, invite teammates and change project settings and integrations.",
}

const messages = {
  email_mismatch: [
    "Switch accounts to join",
    "This invitation is for another email address. Sign out and use the address that received the invitation. We’ll bring you back here.",
  ],
  disabled: [
    "This account is disabled",
    "Ask a Repro admin to restore your access before you join.",
  ],
  expired: [
    "This invitation has expired",
    "Ask the project owner for a new invitation, then open the link in the latest email.",
  ],
  revoked: [
    "This invitation is closed",
    "It was declined or withdrawn. Ask the project owner for another invitation if you still want to join.",
  ],
  accepted: [
    "Invitation already accepted",
    "You’ve used this link before. Find the project in your dashboard or contact the owner if it’s missing.",
  ],
  invalid: [
    "We couldn’t find this invitation",
    "Open the full link from your latest invitation email or ask the project owner to send a new one.",
  ],
  retry: ["We couldn’t load your invitation", "Check your connection and try again."],
} as const

function problemFor(err: unknown): keyof typeof messages | "signin" {
  const status = err && typeof err === "object" && "statusCode" in err ? err.statusCode : undefined
  const body = err && typeof err === "object" && "data" in err ? err.data : null
  const reason =
    body && typeof body === "object" && "statusMessage" in body
      ? body.statusMessage
      : describeApiError(err)
  if (status === 401) return "signin"
  if (status === 403 && reason === "email_mismatch") return "email_mismatch"
  if (status === 403 && reason === "Account disabled") return "disabled"
  if (status === 404 || status === 400) return "invalid"
  if (status === 409) {
    if (reason === "expired" || reason === "revoked") return reason
    if (reason === "already_accepted" || reason === "accepted") return "accepted"
  }
  return "retry"
}

const actionProblem = ref<keyof typeof messages | null>(null)
const problem = computed(() => {
  if (actionProblem.value) return actionProblem.value
  if (!error.value) return null
  const code = problemFor(error.value)
  return code === "signin" ? null : code
})
if (error.value?.statusCode === 401) await navigateTo(signInPath)

async function retry() {
  await refresh()
  if (error.value?.statusCode === 401) await navigateTo(signInPath)
}

async function switchAccount() {
  busy.value = "switch"
  try {
    await signOut({ redirectTo: signInPath })
  } catch {
    toast.add({ title: "Couldn’t sign out. Please try again.", color: "error" })
  } finally {
    busy.value = null
  }
}

async function respond(action: "accept" | "decline") {
  if (busy.value || !invite.value) return
  const project = invite.value.projectName
  if (
    action === "decline" &&
    !(await confirm({
      title: "Decline this invitation?",
      description:
        "You won’t join this project. This link will stop working and you’ll need a new invitation to join later.",
      confirmLabel: "Decline invitation",
      cancelLabel: "Keep invitation",
      confirmColor: "error",
      icon: "i-heroicons-envelope",
    }))
  )
    return

  busy.value = action
  let destination = "/"
  try {
    if (action === "accept") {
      const result = await $fetch(`/api/invitations/${token}/accept`, { method: "POST" })
      destination = `/projects/${result.projectId}`
    } else {
      await $fetch(`/api/invitations/${token}/decline`, { method: "POST" })
    }
  } catch (err) {
    busy.value = null
    const code = problemFor(err)
    if (code === "signin") await navigateTo(signInPath)
    else if (code === "retry")
      toast.add({
        title: `Couldn’t ${action} invitation`,
        description: "Check your connection and try again.",
        color: "error",
      })
    else {
      actionProblem.value = code
      await refreshInvitations()
    }
    return
  }
  toast.add({
    title: action === "accept" ? "Invitation accepted" : "Invitation declined",
    description: project,
    color: "success",
    icon: "i-heroicons-check-circle",
  })
  await Promise.all([refreshInvitations(), action === "accept" && refreshProjectsList()])
  await navigateTo(destination)
}
</script>

<template>
  <div class="max-w-lg mx-auto sm:mt-12 space-y-4 wrap-anywhere">
    <UButton
      to="/invitations"
      label="All invitations"
      icon="i-heroicons-arrow-left"
      color="neutral"
      variant="link"
      class="px-0"
    />
    <div v-if="pending" role="status">
      <span class="sr-only">Loading invitation</span>
      <AppLoadingSkeleton variant="card" />
    </div>
    <UCard v-else-if="problem">
      <div role="alert">
        <UIcon
          :name="
            problem === 'accepted' ? 'i-heroicons-check-circle' : 'i-heroicons-information-circle'
          "
          class="size-8 text-primary"
          aria-hidden="true"
        />
        <h1 class="mt-3 text-xl font-semibold tracking-tight">{{ messages[problem][0] }}</h1>
        <p v-if="problem === 'email_mismatch' && user?.email" class="mt-2 text-sm font-medium">
          Signed in as {{ user.email }}
        </p>
        <p class="mt-2 text-sm leading-relaxed text-muted">{{ messages[problem][1] }}</p>
      </div>
      <div class="mt-5">
        <UButton
          v-if="problem === 'email_mismatch'"
          label="Sign out and switch accounts"
          :loading="busy === 'switch'"
          @click="switchAccount"
        />
        <UButton v-else-if="problem === 'retry'" label="Try again" @click="retry" />
        <UButton v-else to="/" label="Go to dashboard" />
      </div>
    </UCard>
    <UCard v-else-if="invite">
      <div class="space-y-5">
        <header>
          <div class="flex items-center gap-2 text-primary text-sm font-medium">
            <UIcon name="i-heroicons-envelope" class="size-5" aria-hidden="true" />
            Repro project invitation
          </div>
          <h1 class="mt-3 text-2xl font-semibold tracking-tight text-default">
            Join {{ invite.projectName }}
          </h1>
          <p class="mt-2 text-sm leading-relaxed text-muted">
            <strong class="font-medium text-default">{{
              invite.inviterName || invite.inviterEmail || "A project owner"
            }}</strong>
            <span
              v-if="
                invite.inviterName &&
                invite.inviterEmail &&
                invite.inviterName !== invite.inviterEmail
              "
            >
              ({{ invite.inviterEmail }})</span
            >
            invited you to collaborate on this project.
          </p>
        </header>
        <div class="rounded-lg bg-muted p-4">
          <div class="flex items-center gap-2">
            <h2 class="text-sm font-medium">Your role</h2>
            <UBadge variant="subtle" class="capitalize">{{ invite.role }}</UBadge>
          </div>
          <p class="mt-2 text-sm text-toned leading-relaxed">{{ roles[invite.role] }}</p>
        </div>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt class="text-muted">Joining as</dt>
          <dd class="min-w-0 font-medium">{{ invite.email }}</dd>
          <dt class="text-muted">Expires</dt>
          <dd>
            <time :datetime="invite.expiresAt" data-allow-mismatch="text">{{
              formatAbsolute(invite.expiresAt)
            }}</time>
          </dd>
        </dl>
      </div>
      <template #footer>
        <p class="mb-3 text-sm text-muted">
          Accept to join the team and open the project overview.
        </p>
        <div class="flex flex-col gap-2 sm:flex-row">
          <UButton
            label="Accept invitation"
            trailing-icon="i-heroicons-arrow-right"
            class="justify-center sm:flex-1"
            size="lg"
            :disabled="!!busy"
            :loading="busy === 'accept'"
            @click="respond('accept')"
          />
          <UButton
            label="Decline"
            color="neutral"
            variant="ghost"
            class="justify-center"
            size="lg"
            :disabled="!!busy"
            :loading="busy === 'decline'"
            @click="respond('decline')"
          />
        </div>
      </template>
    </UCard>
  </div>
</template>
