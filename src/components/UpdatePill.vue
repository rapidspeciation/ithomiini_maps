<script setup>
import { RotateCw, X } from 'lucide-vue-next'
import { usePwaUpdate } from '../composables/usePwaUpdate'

const { updateReady, applyUpdate, dismissUpdate } = usePwaUpdate()
</script>

<template>
  <Transition name="fade">
    <div v-if="updateReady" class="update-pill" role="status">
      New version ready
      <button type="button" class="reload" @click="applyUpdate"><RotateCw :size="14" aria-hidden="true" /> Reload</button>
      <button type="button" class="later" aria-label="Later" @click="dismissUpdate"><X :size="16" aria-hidden="true" /></button>
    </div>
  </Transition>
</template>

<style scoped>
.update-pill { position: fixed; z-index: 140; left: 50%; bottom: calc(24px + env(safe-area-inset-bottom)); transform: translateX(-50%); display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 16px; border: 1px solid var(--color-accent); border-radius: 999px; color: var(--color-text-primary); background: var(--color-bg-secondary); box-shadow: 0 4px 16px var(--color-shadow-color); font-size: 13px; white-space: nowrap; }
button { display: flex; align-items: center; justify-content: center; gap: 6px; min-height: 32px; border-radius: 999px; cursor: pointer; }
.reload { padding: 0 12px; color: var(--color-on-accent); background: var(--color-accent); font-weight: 600; }
.later { width: 32px; color: var(--color-text-secondary); }
.later:hover { background: var(--color-bg-hover); }
@media (max-width: 768px) { .update-pill { bottom: calc(96px + env(safe-area-inset-bottom)); } button { min-height: 44px; } .later { width: 44px; } }
</style>
