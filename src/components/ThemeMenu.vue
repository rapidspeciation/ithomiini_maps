<script setup>
import { computed, onUnmounted, ref, useId, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import { Palette } from 'lucide-vue-next'
import { useThemeStore } from '../stores/theme'
import { getThemeOptions } from '../themes/presets'
import ThemeModeSwitch from './ThemeModeSwitch.vue'

defineProps({
  variant: {
    type: String,
    default: 'table',
    validator: (value) => ['table', 'map'].includes(value),
  },
})

const themeStore = useThemeStore()
const themeOptions = getThemeOptions()
const open = ref(false)
const rootRef = ref(null)
const triggerRef = ref(null)
const panelId = `theme-menu-panel-${useId()}`

onClickOutside(rootRef, () => {
  open.value = false
})

const currentThemeName = computed(() => {
  return themeStore.availableThemes[themeStore.currentTheme]?.name || 'Emerald'
})

function close(restoreFocus = false) {
  if (!open.value) return
  open.value = false
  if (restoreFocus) triggerRef.value?.focus()
}

function selectTheme(themeKey) {
  themeStore.setTheme(themeKey)
  close(true)
}

function handleFocusOut(event) {
  if (!open.value) return
  const nextTarget = event.relatedTarget
  if (nextTarget && !rootRef.value?.contains(nextTarget)) {
    open.value = false
  }
}

function handleDocumentKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    close(true)
  }
}

watch(open, (isOpen) => {
  if (typeof window === 'undefined') return
  if (isOpen) window.addEventListener('keydown', handleDocumentKeydown)
  else window.removeEventListener('keydown', handleDocumentKeydown)
})

onUnmounted(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', handleDocumentKeydown)
  }
})
</script>

<template>
  <div
    ref="rootRef"
    class="theme-menu-root"
    :class="`theme-menu-root--${variant}`"
    @focusout="handleFocusOut"
  >
    <button
      ref="triggerRef"
      type="button"
      class="theme-menu-trigger"
      :aria-label="`Colour palette and light/dark: ${currentThemeName}`"
      :aria-expanded="open"
      :aria-controls="panelId"
      @click.stop="open = !open"
    >
      <Palette class="theme-menu-icon" aria-hidden="true" />
      <span>{{ currentThemeName }}</span>
      <svg class="theme-menu-chevron" :class="{ open }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <polyline points="6 9 12 15 18 9" />
      </svg>
    </button>

    <Transition :name="variant === 'map' ? 'dropdown' : 'fade'">
      <div
        v-if="open"
        :id="panelId"
        class="theme-menu-panel"
        role="group"
        aria-label="Colour palette and mode"
      >
        <ThemeModeSwitch />
        <button
          v-for="option in themeOptions"
          :key="option.value"
          type="button"
          class="theme-menu-option"
          :aria-pressed="themeStore.currentTheme === option.value"
          :class="{ active: themeStore.currentTheme === option.value }"
          @click="selectTheme(option.value)"
        >
          <div
            class="theme-swatch"
            :style="{ backgroundColor: themeStore.isDarkMode ? option.previewBgDark : option.previewBgLight }"
          >
            <div
              class="theme-swatch-accent"
              :style="{ backgroundColor: option.accentColor }"
            />
          </div>
          <span>{{ option.label }}</span>
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.theme-menu-root {
  position: relative;
}

.theme-menu-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-text-primary);
  font-size: 0.8rem;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.theme-menu-root--table .theme-menu-trigger {
  min-height: 32px;
  padding: 6px 10px;
  background: var(--color-bg-tertiary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
}

.theme-menu-root--table .theme-menu-trigger:hover {
  background: var(--color-bg-secondary);
  border-color: var(--color-border-light);
}

.theme-menu-root--map .theme-menu-trigger {
  gap: 6px;
  padding: 8px 12px;
  background: var(--color-bg-overlay);
  border: 1px solid var(--color-border-control);
  border-radius: 8px;
  box-shadow: 0 2px 10px var(--color-shadow-color);
  backdrop-filter: blur(4px);
}

.theme-menu-root--map .theme-menu-trigger:hover {
  background: var(--color-bg-secondary);
  border-color: var(--color-accent);
}

.theme-menu-icon {
  width: 16px;
  height: 16px;
  color: var(--color-accent-text);
  flex-shrink: 0;
}

.theme-menu-root--map .theme-menu-icon {
  width: 14px;
  height: 14px;
}

.theme-menu-chevron {
  width: 13px;
  height: 13px;
  color: var(--color-text-muted);
  transition: transform 0.2s;
  flex-shrink: 0;
}

.theme-menu-root--map .theme-menu-chevron {
  width: 14px;
  height: 14px;
}

.theme-menu-chevron.open {
  transform: rotate(180deg);
}

.theme-menu-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  min-width: 160px;
  background: var(--color-bg-overlay);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 8px 24px var(--color-shadow-color);
  z-index: 20;
}

.theme-menu-root--table .theme-menu-panel {
  padding: 4px;
}

.theme-menu-root--map .theme-menu-panel {
  box-shadow: 0 4px 20px var(--color-shadow-color);
  backdrop-filter: blur(8px);
  overflow: hidden;
}

.theme-menu-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  background: transparent;
  border: none;
  color: var(--color-text-secondary);
  font-size: 0.8rem;
  text-align: left;
  cursor: pointer;
  transition: all 0.15s;
}

.theme-menu-root--table .theme-menu-option {
  border-radius: 5px;
}

.theme-menu-root--map .theme-menu-option {
  padding: 8px 12px;
}

.theme-menu-root--table .theme-menu-option:hover,
.theme-menu-option.active {
  background: var(--color-accent-subtle);
  color: var(--color-accent-text);
}

.theme-menu-root--map .theme-menu-option:hover:not(.active) {
  background: var(--color-bg-secondary);
  color: var(--color-text-primary);
}

.theme-swatch {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  border: 1px solid var(--color-border);
  position: relative;
  flex-shrink: 0;
}

.theme-swatch-accent {
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.fade-enter-active,
.fade-leave-active,
.dropdown-enter-active,
.dropdown-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.dropdown-enter-from,
.dropdown-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@media (max-width: 768px) {
  .theme-menu-root--table .theme-menu-trigger {
    min-height: 44px;
  }

  .theme-menu-root--map .theme-menu-trigger {
    min-height: 40px;
    padding: 0;
    width: 40px;
    justify-content: center;
  }

  .theme-menu-root--map .theme-menu-trigger > span,
  .theme-menu-root--map .theme-menu-chevron {
    display: none;
  }
}
</style>
