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
.detail-value {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}

.status-badge .status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  box-shadow: none;
}

a {
  color: var(--color-accent-text);
  text-decoration: underline;
  text-underline-offset: 2px;
  white-space: nowrap;
}
</style>
