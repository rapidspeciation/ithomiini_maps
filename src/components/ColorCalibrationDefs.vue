<script setup>
import { useColorCalibration } from '../composables/useColorCalibration'

const { activeDefs } = useColorCalibration()
</script>

<template>
  <!-- NEVER display:none (Firefox & Safari ignore url(#id) filters inside display:none subtrees) -->
  <svg class="atlas-cc-defs" aria-hidden="true">
    <defs>
      <filter v-for="f in activeDefs" :key="f.id" :id="f.id" color-interpolation-filters="sRGB">
        <feComponentTransfer>
          <feFuncR type="table" :tableValues="f.r" />
          <feFuncG type="table" :tableValues="f.g" />
          <feFuncB type="table" :tableValues="f.b" />
        </feComponentTransfer>
      </filter>
    </defs>
  </svg>
</template>

<style scoped>
.atlas-cc-defs {
  position: absolute;
  width: 0;
  height: 0;
  overflow: hidden;
  pointer-events: none;
}
</style>
