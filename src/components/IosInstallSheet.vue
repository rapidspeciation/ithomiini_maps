<script setup>
import { Share, SquarePlus, Check } from 'lucide-vue-next'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, DialogClose } from 'reka-ui'
import { useInstallPrompt } from '../composables/useInstallPrompt'

const { showIosSheet } = useInstallPrompt()
const icon = `${import.meta.env.BASE_URL}icons/icon.svg`
const steps = [
  { icon: Share, title: 'Share', text: 'In the Safari toolbar' },
  { icon: SquarePlus, title: 'Add to Home Screen', text: 'Further down the list' },
  { icon: Check, title: 'Add', text: 'At the top right' },
]
</script>

<template>
  <DialogRoot v-model:open="showIosSheet">
    <DialogPortal>
      <DialogOverlay class="ios-overlay" />
      <DialogContent class="ios-sheet">
        <header>
          <img :src="icon" alt="" width="44" height="44" />
          <div>
            <DialogTitle class="title">Install Wings Atlas</DialogTitle>
            <DialogDescription class="sub">Three taps in Safari</DialogDescription>
          </div>
        </header>
        <ol>
          <li v-for="({ icon, title, text }, index) in steps" :key="title">
            <span class="number">{{ index + 1 }}</span>
            <span class="step"><strong>{{ title }}</strong><small>{{ text }}</small></span>
            <component :is="icon" :size="22" aria-hidden="true" />
          </li>
        </ol>
        <DialogClose class="done">Done</DialogClose>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.ios-overlay { position: fixed; inset: 0; z-index: 1300; background: rgb(0 0 0 / 0.5); }
.ios-sheet { position: fixed; z-index: 1301; left: 50%; bottom: max(12px, env(safe-area-inset-bottom)); transform: translateX(-50%); width: min(420px, calc(100vw - 24px)); padding: 18px; border: 1px solid var(--color-border-control); border-radius: 16px; color: var(--color-text-primary); background: var(--color-bg-secondary); }
header { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
.title { font-size: 17px; font-weight: 650; }
.sub, small { color: var(--color-text-secondary); font-size: 13px; }
ol { list-style: none; border: 1px solid var(--color-border-control); border-radius: 12px; overflow: hidden; }
li { display: flex; align-items: center; gap: 12px; padding: 12px 14px; }
li + li { border-top: 1px solid var(--color-border); }
li svg { color: var(--color-accent-text); }
.number { display: grid; place-items: center; flex: none; width: 26px; height: 26px; border-radius: 50%; color: var(--color-on-accent); background: var(--color-accent); font-size: 13px; font-weight: 700; }
.step { display: grid; flex: 1; }
.done { width: 100%; min-height: 44px; margin-top: 14px; border-radius: 10px; color: var(--color-on-accent); background: var(--color-accent); font-weight: 600; cursor: pointer; }
</style>
