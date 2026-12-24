<script setup>
import { getStatusColor } from '../utils/constants'

defineProps({ record: Object })
</script>

<template>
  <span class="detail-value">
    <span
      class="status-badge"
      :title="record?.sequencing_status === 'Unverified' ? 'No ToLQC yield, manifest, or tissue record matched' : undefined"
    >
      <span class="status-dot" :style="{ background: getStatusColor(record?.sequencing_status) }"></span>
      {{ record?.sequencing_status || 'Unknown' }}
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
}
</style>
