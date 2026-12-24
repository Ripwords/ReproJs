<script setup lang="ts">
import type { InstallRole, UserDTO } from "@reprojs/shared"
import { describeApiError } from "~/utils/api-error"

const open = defineModel<boolean>("open", { required: true })
const emit = defineEmits<{ invited: [user: UserDTO] }>()
const email = ref("")
const role = ref<InstallRole>("member")
const sending = ref(false)
const failure = ref("")
const toast = useToast()

watch(open, (visible) => {
  if (visible) {
    email.value = ""
    role.value = "member"
    failure.value = ""
  }
})

async function invite() {
  if (sending.value || !email.value.trim()) return
  sending.value = true
  failure.value = ""
  try {
    const user = await $fetch<UserDTO>("/api/users", {
      method: "POST",
      credentials: "include",
      body: { email: email.value.trim(), role: role.value },
    })
    open.value = false
    emit("invited", user)
    toast.add({
      title: "Invitation created",
      description: `Waiting for ${user.email} to sign in.`,
      color: "success",
      icon: "i-heroicons-check-circle",
    })
  } catch (err) {
    failure.value = describeApiError(err)
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    title="Invite user"
    description="We'll email them instructions to sign in to Repro."
    :dismissible="!sending"
    :close="!sending"
    :ui="{ content: 'max-w-md' }"
  >
    <template #body>
      <form class="space-y-5" @submit.prevent="invite">
        <UFormField label="Email address" name="email" required>
          <UInput
            v-model="email"
            type="email"
            required
            autofocus
            autocomplete="off"
            placeholder="person@company.com"
            class="w-full"
            :disabled="sending"
            @input="failure = ''"
          />
        </UFormField>
        <fieldset class="space-y-2" :disabled="sending">
          <legend class="mb-2 text-sm font-medium">Install role</legend>
          <label
            v-for="option in ['member', 'admin'] as const"
            :key="option"
            class="flex cursor-pointer items-start gap-3 rounded-lg border border-default p-3 text-sm has-checked:border-primary has-checked:bg-primary/5"
          >
            <input
              v-model="role"
              type="radio"
              name="role"
              :value="option"
              class="mt-1 accent-primary"
            />
            <span>
              <span class="block font-medium capitalize">{{ option }}</span>
              <span class="text-muted">{{
                option === "member"
                  ? "Can access projects they join. Set their role in each project."
                  : "Can read every report and manage all projects, users and integrations."
              }}</span>
            </span>
          </label>
        </fieldset>
        <p v-if="failure" role="alert" class="text-sm text-error wrap-anywhere">{{ failure }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <UButton
            type="button"
            label="Cancel"
            color="neutral"
            variant="ghost"
            :disabled="sending"
            @click="open = false"
          />
          <UButton
            type="submit"
            :label="role === 'admin' ? 'Invite as admin' : 'Send invite'"
            :loading="sending"
          />
        </div>
      </form>
    </template>
  </UModal>
</template>
