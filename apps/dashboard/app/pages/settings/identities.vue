<script setup lang="ts">
import PageHeader from "~/components/common/page-header.vue"
import AppErrorState from "~/components/common/app-error-state.vue"
import AppLoadingSkeleton from "~/components/common/app-loading-skeleton.vue"
import SettingsIdentityRow from "~/components/settings/identity-row.vue"
import { describeApiError } from "~/utils/api-error"

useHead({ title: "Linked accounts" })

const { data, pending, error, refresh } = await useFetch("/api/me/identities", {
  credentials: "include",
  lazy: true,
})
const github = computed(() => data.value?.items.find((i) => i.provider === "github") ?? null)
const route = useRoute()
const router = useRouter()
const toast = useToast()
const { confirm } = useConfirm()
const connecting = ref(false)
const disconnecting = ref(false)

onMounted(() => {
  const { linked, error: failure, ...rest } = route.query
  if (typeof failure === "string") {
    toast.add({
      title: "Could not connect GitHub",
      description:
        failure === "This GitHub account is already linked to another dashboard user."
          ? failure
          : "Try connecting again or ask an admin to check the GitHub App.",
      color: "error",
    })
  } else if (linked === "github") {
    if (github.value) showLinkedToast(github.value.externalHandle)
    else
      watch(
        github,
        (item) => {
          if (item) showLinkedToast(item.externalHandle)
        },
        { once: true },
      )
  } else return
  void router.replace({ query: rest, hash: route.hash })
})

function showLinkedToast(handle: string) {
  toast.add({
    title: "GitHub account linked",
    description: `Connected as @${handle}`,
    color: "success",
  })
}

async function connectGithub() {
  if (connecting.value) return
  connecting.value = true
  try {
    const res = await $fetch("/api/me/identities/github/start", {
      method: "POST",
      credentials: "include",
    })
    window.location.assign(res.redirectUrl)
  } catch (err) {
    toast.add({
      title: "Could not connect GitHub",
      description: describeApiError(err),
      color: "error",
    })
    connecting.value = false
  }
}

async function disconnectGithub() {
  if (!github.value || disconnecting.value) return
  const ok = await confirm({
    title: "Disconnect GitHub?",
    description: `Repro will stop matching @${github.value.externalHandle} to your account on synced issues. You can reconnect later.`,
    confirmLabel: "Disconnect",
    confirmColor: "error",
    icon: "i-heroicons-link-slash",
  })
  if (!ok) return
  disconnecting.value = true
  try {
    await $fetch("/api/me/identities/github", { method: "DELETE", credentials: "include" })
    if (data.value)
      data.value = {
        ...data.value,
        items: data.value.items.filter((item) => item.provider !== "github"),
      }
    toast.add({
      title: "GitHub account disconnected",
      color: "success",
      icon: "i-heroicons-check-circle",
    })
  } catch (err) {
    toast.add({
      title: "Could not disconnect GitHub",
      description: describeApiError(err),
      color: "error",
    })
  } finally {
    disconnecting.value = false
  }
}
</script>

<template>
  <div class="max-w-3xl space-y-6">
    <PageHeader
      eyebrow="Account"
      title="Linked accounts"
      description="Link GitHub so Repro can match your GitHub username to your account on synced issues."
    />
    <AppLoadingSkeleton
      v-if="pending || (!data && !error)"
      variant="card"
      role="status"
      aria-label="Loading linked accounts"
    />
    <AppErrorState
      v-else-if="error"
      title="Could not load linked accounts"
      role="alert"
      :message="describeApiError(error)"
      @retry="refresh()"
    />
    <SettingsIdentityRow
      v-else
      label="GitHub"
      icon="i-simple-icons-github"
      :item="github"
      :connecting="connecting"
      :disconnecting="disconnecting"
      @connect="connectGithub"
      @disconnect="disconnectGithub"
    />
  </div>
</template>
