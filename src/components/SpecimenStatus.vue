<script setup>
import { displayStatusLabel, getStatusColor, getStatusTooltip } from '../utils/constants'

defineProps({ record: Object })
</script>

<template>
  <span class="detail-value">
    <span
      class="status-badge"
      :title="getStatusTooltip(record?.sequencing_status)"
    >
      <span class="status-dot" :style="{ background: getStatusColor(record?.sequencing_status) }"></span>
      {{ displayStatusLabel(record?.sequencing_status) }}
    </span>
    <a
      v-if="record?.sequencing_status === 'Sequenced' && record.sequencing_url && record.sequencing_tolid"
      :href="record.sequencing_url"
      target="_blank"
      rel="noopener noreferrer"
      title="Open the Sanger ToLQC report with positive sequencing yield"
    >ToLQC · {{ record.sequencing_tolid }} ↗</a>
    <span v-else-if="['Manifest only', 'Tissue only'].includes(record?.sequencing_status)">
      No ToLQC yield yet
    </span>
  </span>
</template>

<style scoped>
.status-badge {
  display: flex;
  align-items: center;
  gap: 5px;
}

.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

a {
  color: var(--color-accent-text);
  text-decoration: underline;
  text-underline-offset: 2px;
}
</style>
