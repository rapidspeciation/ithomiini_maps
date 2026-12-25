<script setup>
// Shown only where the browser can install the app and it is not installed yet. It never opens by itself.
import { Download } from 'lucide-vue-next'
import { useInstallPrompt } from '../composables/useInstallPrompt'

defineProps({ iconOnly: Boolean })
const { canInstall, install } = useInstallPrompt()
</script>

<template>
  <button v-if="canInstall" type="button" class="chrome-btn" title="Install Wings Atlas on this device"
    :aria-label="iconOnly ? 'Install Wings Atlas' : undefined" @click="install">
    <Download :size="iconOnly ? 20 : 16" aria-hidden="true" /><span v-if="!iconOnly">Install</span>
  </button>
</template>

<style scoped src="./chrome-button.css"></style>
