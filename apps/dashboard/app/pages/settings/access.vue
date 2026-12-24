<script setup lang="ts">
import type { AppSettingsDTO, UpdateAppSettingsInput } from "@reprojs/shared"
import PageHeader from "~/components/common/page-header.vue"
import RelativeTime from "~/components/common/relative-time.vue"
import AppErrorState from "~/components/common/app-error-state.vue"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import { describeApiError } from "~/utils/api-error"

definePageMeta({ middleware: "admin-only" })
useHead({ title: "Access" })

const toast = useToast()
const { user } = useSession()
const { confirm } = useConfirm()
const { data: settings, pending, error, refresh } = await useApi<AppSettingsDTO>("/api/settings")
const signupGated = ref(false)
const domainsText = ref("")
const saving = ref(false)

function reset() {
  if (!settings.value) return
  signupGated.value = settings.value.signupGated
  domainsText.value = settings.value.allowedEmailDomains.join("\n")
}
watch(settings, reset, { immediate: true })

const domains = computed(() =>
  Array.from(
    new Set(
      domainsText.value
        .split(/[\n,]+/)
        .map((domain) => domain.trim().toLowerCase())
        .filter(Boolean),
    ),
  ),
)
// The domain rule lives in the shared schema (one definition for server and
// UI). It is loaded in the browser only: importing the schema as a value
// during server rendering breaks the page in dev. Until it arrives, entries
// are simply not pre-checked; the server validates on save either way.
const isValidDomain = shallowRef<((domain: string) => boolean) | null>(null)
onMounted(async () => {
  const { UpdateAppSettingsInput: schema } = await import("@reprojs/shared")
  const element = schema.shape.allowedEmailDomains.unwrap().element
  isValidDomain.value = (domain) => element.safeParse(domain).success
})
const validationError = computed(() => {
  if (domains.value.length > 50) return "Keep up to 50 different domains."
  const check = isValidDomain.value
  const invalid = check ? domains.value.filter((domain) => !check(domain)) : []
  return invalid.length
    ? `Check these entries and use a domain like acme.com — ${invalid.join(", ")}`
    : undefined
})
const domainsChanged = computed(() => {
  const saved = new Set(settings.value?.allowedEmailDomains ?? [])
  return saved.size !== domains.value.length || domains.value.some((domain) => !saved.has(domain))
})
const dirty = computed(
  () =>
    !!settings.value && (domainsChanged.value || signupGated.value !== settings.value.signupGated),
)
const excludesMe = computed(() => {
  const domain = user.value?.email?.toLowerCase().split("@")[1]
  return !!domain && domains.value.length > 0 && !domains.value.includes(domain)
})
const impact = computed(() => {
  const signup = signupGated.value
    ? "New accounts need an admin invitation."
    : "New accounts can sign up without an invitation."
  const restriction = domains.value.length
    ? "Only listed domains can sign in or receive invitations. Everyone else will be blocked at their next sign-in."
    : "Email addresses from any domain are allowed."
  return `${signup} ${restriction}`
})

async function save() {
  if (!settings.value || saving.value || !dirty.value || validationError.value) return
  const body: UpdateAppSettingsInput = {}
  if (domainsChanged.value) body.allowedEmailDomains = domains.value
  if (signupGated.value !== settings.value.signupGated) body.signupGated = signupGated.value
  // The server refuses a list that leaves out the saving admin's own domain
  // (it would lock every admin out), so stop here with a clear reason.
  if (excludesMe.value && domainsChanged.value) {
    toast.add({
      title: "Add your own email domain first",
      description: "This list would block your own next sign-in, so it cannot be saved.",
      color: "error",
      icon: "i-heroicons-exclamation-triangle",
    })
    return
  }
  if (
    !(await confirm({
      title: "Apply access changes now?",
      description: impact.value,
      confirmLabel: "Apply changes",
      confirmColor: "primary",
      icon: "i-heroicons-lock-closed",
    }))
  )
    return
  saving.value = true
  try {
    settings.value = await $fetch<AppSettingsDTO>("/api/settings", {
      method: "PATCH",
      credentials: "include",
      body,
    })
    toast.add({
      title: "Access settings saved",
      color: "success",
      icon: "i-heroicons-check-circle",
    })
  } catch (err) {
    toast.add({
      title: "Could not save access settings",
      description: describeApiError(err),
      color: "error",
    })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="space-y-6 max-w-3xl">
    <PageHeader
      eyebrow="Admin"
      title="Access"
      description="Choose who can join Repro and sign in across all projects. Saved changes take effect immediately."
    />
    <div v-if="pending && !settings" role="status">
      <span class="sr-only">Loading access settings</span>
      <AppLoadingSkeleton variant="card" />
    </div>
    <AppErrorState
      v-else-if="error || !settings"
      title="Couldn’t load access settings"
      message="Check your connection and try again."
      @retry="refresh()"
    />
    <form v-else @submit.prevent="save">
      <UCard>
        <template #header>
          <div class="flex items-start justify-between gap-4">
            <div>
              <h2 id="signup-label" class="font-semibold text-default">
                Require an invitation to sign up
              </h2>
              <p id="signup-help" class="mt-1 text-sm text-muted leading-relaxed">
                When this is on, an admin must invite each new user. Existing users don’t need
                another invitation.
              </p>
            </div>
            <USwitch
              v-model="signupGated"
              aria-labelledby="signup-label"
              aria-describedby="signup-help"
              size="lg"
              :disabled="saving"
            />
          </div>
        </template>
        <div class="space-y-4 wrap-anywhere">
          <UFormField
            label="Allowed email domains"
            :hint="`${domains.length} / 50`"
            :error="validationError"
            description="Enter one domain per line or separate them with commas. List subdomains separately. Leave blank to allow all domains. This list applies whether or not the sign-up gate is on."
          >
            <UTextarea
              v-model="domainsText"
              :disabled="saving"
              :spellcheck="false"
              autocapitalize="none"
              placeholder="acme.com&#10;team.acme.com"
              :rows="4"
              class="w-full font-mono"
            />
          </UFormField>
          <div aria-live="polite" class="space-y-3">
            <UAlert
              v-if="excludesMe"
              color="warning"
              variant="subtle"
              icon="i-heroicons-exclamation-triangle"
              title="You could lose access"
              :description="`Add your domain before saving to keep signing in as ${user?.email}.`"
            />
            <UAlert
              v-if="!validationError"
              color="neutral"
              variant="subtle"
              icon="i-heroicons-shield-check"
              :title="dirty ? 'After saving' : 'Current access'"
              :description="impact"
            />
          </div>
        </div>
        <template #footer>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <span class="text-sm text-muted" role="status">
              <template v-if="dirty">Unsaved changes</template>
              <template v-else>Last updated <RelativeTime :value="settings.updatedAt" /></template>
            </span>
            <div class="flex gap-2 ml-auto">
              <UButton
                label="Reset"
                type="button"
                color="neutral"
                variant="ghost"
                :disabled="!dirty || saving"
                @click="reset"
              />
              <UButton
                label="Save changes"
                type="submit"
                :loading="saving"
                :disabled="!dirty || !!validationError"
              />
            </div>
          </div>
        </template>
      </UCard>
    </form>
  </div>
</template>
