<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch } from 'vue'
import { Search, X } from 'lucide-vue-next'

/** Search box and name list: a column on wide screens, a list under the box on phones. */
const props = defineProps({
  text: { type: Object, required: true },
  label: { type: String, required: true },
  placeholder: { type: String, required: true },
  status: { type: String, required: true },
  hits: { type: Array, required: true },
  selectedKey: { type: String, default: null },
  itemKey: { type: Function, required: true },
  groupOf: { type: Function, default: null },
})
const query = defineModel('query', { type: String, required: true })
const emit = defineEmits(['select'])

const id = useId()
const root = useTemplateRef('root')
const input = useTemplateRef('input')
const list = useTemplateRef('list')
const open = ref(false)

const rows = computed(() => {
  let previous = null
  return props.hits.map(hit => {
    const group = props.groupOf?.(hit.item) ?? null
    const heading = group !== previous ? group : null
    previous = group
    return { hit, heading, key: props.itemKey(hit.item) }
  })
})
function choose(item) {
  open.value = false
  emit('select', item)
}
function clear() {
  query.value = ''
  input.value?.focus()
}

const options = () => [...(list.value?.querySelectorAll('button[data-option]') ?? [])]
function onInputKey(event) {
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    open.value = true
    nextTick(() => options()[0]?.focus())
  } else if (event.key === 'Enter' && query.value && props.hits.length) {
    event.preventDefault()
    choose(props.hits[0].item)
    input.value?.blur()
  } else if (event.key === 'Escape') {
    if (query.value) query.value = ''
    else open.value = false
  }
}
function onListKey(event) {
  if (event.key === 'Escape') {
    open.value = false
    return input.value?.focus()
  }
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (!step) return
  event.preventDefault()
  const all = options()
  const next = all.indexOf(document.activeElement) + step
  if (next < 0) input.value?.focus()
  else all[Math.min(next, all.length - 1)]?.focus()
}

/** Keeps the chosen name in view inside the list, without moving the page. */
function reveal() {
  const box = list.value
  const row = box?.querySelector('[aria-current="true"]')
  if (!row) return
  const top = row.offsetTop - box.offsetTop
  if (top < box.scrollTop || top + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = Math.max(0, top - 2 * row.offsetHeight)
}
watch(query, () => { if (list.value) list.value.scrollTop = 0 })
watch(() => [props.selectedKey, open.value], () => nextTick(() => { if (!query.value) reveal() }))

// A click elsewhere closes the phone's list. The path is read because the clicked button may be gone by now.
const onOutside = event => { if (root.value && !event.composedPath().includes(root.value)) open.value = false }
onMounted(() => { document.addEventListener('click', onOutside, true); reveal() })
onBeforeUnmount(() => document.removeEventListener('click', onOutside, true))
</script>

<template>
  <section ref="root" class="picker" :class="{ open }" :aria-label="label">
    <div class="bar">
      <div class="search">
        <Search :size="17" aria-hidden="true" />
        <input ref="input" v-model="query" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false"
          :aria-label="label" :aria-controls="`${id}-list`" :placeholder="placeholder"
          @focus="open = true; $event.target.select()" @input="open = true" @keydown="onInputKey" />
        <button v-if="query" type="button" class="clear" :aria-label="text.clear" :title="text.clear" @click="clear"><X :size="17" aria-hidden="true" /></button>
      </div>
      <slot name="aside" />
    </div>
    <div class="results">
      <p class="status" role="status">{{ status }}</p>
      <slot name="other" />
      <ul v-show="hits.length" :id="`${id}-list`" ref="list" @keydown="onListKey">
        <template v-for="row in rows" :key="row.key">
          <li v-if="row.heading" class="heading">{{ row.heading }}</li>
          <li><button type="button" data-option :aria-current="row.key === selectedKey ? 'true' : undefined" @click="choose(row.hit.item)"><slot :hit="row.hit" /></button></li>
        </template>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.picker { position: relative; display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--color-border); background: var(--color-bg-primary); }
.bar { display: flex; gap: 8px; padding: 10px 12px 6px; }
.search { position: relative; flex: 1; min-width: 0; }
.search > svg { position: absolute; top: 50%; left: 11px; color: var(--color-text-muted); transform: translateY(-50%); pointer-events: none; }
input { width: 100%; height: 40px; padding: 0 40px 0 35px; border: 1px solid var(--color-border-control); border-radius: 9px; color: var(--color-text-primary); background: var(--color-bg-secondary); font-size: 14px; }
input::placeholder { color: var(--color-text-muted); opacity: 1; }
input:focus-visible { outline: 2px solid var(--color-focus); outline-offset: 1px; }
.clear { position: absolute; top: 0; right: 0; display: grid; place-items: center; width: 40px; height: 100%; border: 0; color: var(--color-text-secondary); background: none; cursor: pointer; }
.results { display: flex; flex: 1; flex-direction: column; min-height: 0; }
.status { margin: 0; padding: 0 14px 6px; color: var(--color-text-secondary); font-size: 12.5px; }
ul { position: relative; flex: 1; min-height: 0; margin: 0; padding: 0 6px 12px; overflow-y: auto; overscroll-behavior: contain; list-style: none; scrollbar-width: thin; }
.heading { position: sticky; top: 0; z-index: 1; padding: 6px 8px; color: var(--color-text-secondary); background: var(--color-bg-primary); font-size: 12px; font-weight: 700; }
li + li { border-top: 1px solid var(--color-border); }
li button { display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; min-height: 42px; padding: 5px 8px; border: 0; border-radius: 7px; color: var(--color-text-primary); background: none; font-size: 13.5px; text-align: left; cursor: pointer; transition: background 0.15s; }
li button:hover { background: var(--color-bg-hover); }
li button:active { transform: scale(0.99); }
li button[aria-current] { background: var(--color-accent-subtle); box-shadow: inset 4px 0 0 var(--color-accent-text); }
button:focus-visible { outline: 2px solid var(--color-focus); outline-offset: -2px; }
@media (max-width: 768px) {
  .picker { z-index: 20; border-right: 0; }
  .bar { padding: 6px 10px; }
  input { height: 44px; font-size: 16px; }
  .clear { width: 44px; }
  .results { display: none; }
  .picker.open .results { position: absolute; top: 100%; right: 10px; left: 10px; display: flex; max-height: min(56dvh, 460px); padding-top: 8px; border: 1px solid var(--color-border-control); border-radius: 11px; background: var(--color-bg-primary); box-shadow: 0 12px 30px rgb(0 0 0 / 0.35); }
  li button { min-height: 46px; }
}
</style>
