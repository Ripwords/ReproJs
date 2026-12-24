<script setup lang="ts">
import type { InternalApi } from "nitropack/types"
import RelativeTime from "~/components/common/relative-time.vue"

type IdentityItem = InternalApi["/api/me/identities"]["get"]["items"][number]

defineProps<{
  label: string
  icon: string
  item: IdentityItem | null
  connecting: boolean
  disconnecting: boolean
}>()
const emit = defineEmits<{
  connect: []
  disconnect: []
}>()
</script>

<template>
  <UCard>
    <div class="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
      <div class="min-w-0 space-y-2 text-sm">
        <div class="flex flex-wrap items-center gap-2">
          <UIcon :name="icon" class="size-5" aria-hidden="true" />
          <h2 class="text-base font-semibold">{{ label }}</h2>
          <UBadge :color="item ? 'success' : 'neutral'" variant="subtle" role="status">{{
            item ? "Connected" : "Not connected"
          }}</UBadge>
        </div>
        <div v-if="item" class="wrap-anywhere">
          <p>
            <span v-if="item.externalName">{{ item.externalName }} · </span
            ><span class="font-mono">@{{ item.externalHandle }}</span>
          </p>
          <p class="mt-1 text-muted"><RelativeTime :value="item.linkedAt" prefix="Linked" /></p>
        </div>
        <p v-else class="text-muted">You'll go to {{ label }} to approve access to your profile.</p>
      </div>
      <UButton
        v-if="!item"
        :loading="connecting"
        trailing-icon="i-heroicons-arrow-top-right-on-square"
        @click="emit('connect')"
      >
        {{ connecting ? "Connecting…" : `Connect ${label}` }}
      </UButton>
      <UButton
        v-else
        variant="outline"
        color="error"
        :loading="disconnecting"
        :aria-label="`Disconnect ${label} account @${item.externalHandle}`"
        @click="emit('disconnect')"
      >
        Disconnect
      </UButton>
    </div>
  </UCard>
</template>
