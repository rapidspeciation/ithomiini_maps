<script setup>
import { computed, ref, watch } from 'vue'
import { useDataStore } from '../stores/data'
import { coverage, statuses } from '../utils/sequencing'
import { getStatusColor } from '../utils/constants'
import review from '../data/sequencingCoverage.json'

const store = useDataStore()
const summary = computed(() => coverage(store.allFeatures))
const format = n => n.toLocaleString('en-US')
const percent = n => (100 * n / summary.value.total).toFixed(1) + '%'
const reports = Object.entries(review.mechanitis).map(([name, data]) => ({
  name, ...data, url: 'https://tolqc.cog.sanger.ac.uk/meier/insects/' + name.replace(' ', '_') + '/',
})).sort((a, b) => b.missing.length - a.missing.length)
const missing = reports.reduce((sum, row) => sum + row.missing.length, 0)
const aliases = reports.reduce((sum, row) => sum + row.aliases, 0)
// Open a clean map selection while keeping the visitor's display preferences.
function mapLink(key, value) {
  const params = new URLSearchParams({ [key]: value })
  if (store.basemap) params.set('style', store.basemap)
  if (store.colorByChosen) params.set('color_by', store.colorBy)
  return '?' + params.toString()
}
const query = ref('')
const page = ref(0)
const size = 10
const results = computed(() => {
  const q = query.value.trim().toLowerCase()
  return summary.value.confirmed.filter(row =>
    [row.id, row.sequencing_tolid, row.scientific_name].some(value => value.toLowerCase().includes(q)))
})
watch(query, () => { page.value = 0 })
</script>

<template>
  <section class="tracker" aria-labelledby="tracker-heading">
    <div class="tracker-body">
      <header>
        <h1 id="tracker-heading">Sequencing tracker</h1>
        <p>All Sanger specimens in Maps, independent of map filters. Select a count to open those records on the map.</p>
      </header>
      <p v-if="!summary.total" role="alert">Sanger records are unavailable. Reload the page to try again.</p>
      <template v-else>
        <div class="coverage-title">
          <h2>Sequencing coverage</h2>
          <strong>{{ format(summary.total) }} specimens</strong>
        </div>
        <div class="bar" aria-hidden="true">
          <span v-for="status in statuses" :key="status"
            :style="{ width: percent(summary.counts[status]), background: getStatusColor(status) }"></span>
        </div>
        <div class="counts">
          <a v-for="status in statuses" :key="status" :href="mapLink('status', status)">
            <span><i :style="{ background: getStatusColor(status) }"></i>{{ status }}</span>
            <strong>{{ format(summary.counts[status]) }}</strong>
            <small>{{ percent(summary.counts[status]) }}</small>
          </a>
        </div>
        <p>Sequenced means positive yield reported by Sanger ToLQC. The other groups lack confirmed yield. Unverified means no matching sequencing, manifest or tissue evidence.</p>
      </template>

      <section>
        <h2>Manifest matches</h2>
        <p>Of {{ format(review.manifest) }} distinct manifest ToLIDs starting with “il”, {{ format(review.manifest - review.unmatched) }} matched a collection ToLID.
          <strong>{{ format(review.unmatched) }} had no exact match</strong> across all taxa. {{ format(review.likelyIthomiini) }} of the unmatched IDs have an Ithomiini genus. Within that group, {{ format(review.noOtherKey) }} lack any other matching identifier.</p>
      </section>

      <section>
        <h2>Missing <em>Mechanitis</em> IDs</h2>
        <p>Across {{ reports.length }} public species reports, <strong>{{ missing }} ToLIDs with positive yield</strong> lack an exact collection match. Another {{ aliases }} aliases need review. These counts refer to labels and may include the same specimen more than once.</p>
        <table aria-label="Mechanitis ToLQC labels by collection match">
          <thead><tr><th>ToLQC report</th><th>Matched</th><th>Missing</th></tr></thead>
          <tbody>
            <tr v-for="row in reports" :key="row.name">
              <td><a :href="row.url" target="_blank" rel="noopener noreferrer"><em>{{ row.name }}</em> ↗</a></td>
              <td>{{ row.matched }}</td>
              <td>{{ row.missing.length }}</td>
            </tr>
          </tbody>
        </table>
        <details>
          <summary>Show {{ missing }} missing ToLIDs</summary>
          <p v-for="row in reports.filter(r => r.missing.length)" :key="row.name">
            <strong><em>{{ row.name }}</em></strong><br>{{ row.missing.join(', ') }}
          </p>
        </details>
      </section>

      <section v-if="summary.confirmed.length">
        <h2>Confirmed specimens</h2>
        <p>Select a specimen to open the map or a ToLID to check the public report.</p>
        <input v-model="query" type="search" placeholder="Species, CAM ID or ToLID" aria-label="Search confirmed specimens">
        <table v-if="results.length" aria-label="Confirmed specimens">
          <thead><tr><th>Species</th><th>Map</th><th>ToLQC</th></tr></thead>
          <tbody>
            <tr v-for="row in results.slice(page * size, (page + 1) * size)" :key="row.sequencing_tolid">
              <td><em>{{ row.scientific_name }}</em></td>
              <td><a :href="mapLink('cam', row.id)">{{ row.id }}</a></td>
              <td><a :href="row.sequencing_url" target="_blank" rel="noopener noreferrer">{{ row.sequencing_tolid }} ↗</a></td>
            </tr>
          </tbody>
        </table>
        <div class="pager">
          <button type="button" :disabled="!page" @click="page--">Previous</button>
          <span aria-live="polite">{{ results.length ? (page * size + 1) + '–' + Math.min((page + 1) * size, results.length) + ' of ' + results.length : 'No matches' }}</span>
          <button type="button" :disabled="(page + 1) * size >= results.length" @click="page++">Next</button>
        </div>
      </section>
      <footer>Manifest review {{ review.date }} · Positive yield does not establish read depth, QC success or a finished assembly.</footer>
    </div>
  </section>
</template>

<style scoped>
.tracker {
  overflow-y: auto;
  min-height: 0;
  background: var(--color-bg-primary);
  color: var(--color-text-primary);
  font-size: 0.9375rem;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.tracker-body { max-width: 920px; margin: 0 auto; padding: 28px 32px 48px; }
h1, h2, p { margin: 0; }
h1 { font-size: clamp(1.55rem, 3vw, 2rem); line-height: 1.25; letter-spacing: -0.025em; }
h2 { font-size: 1.15rem; }
p, footer { color: var(--color-text-secondary); margin-top: 6px; }
p strong { color: var(--color-text-primary); }
section section, footer { border-top: 1px solid var(--color-border); padding-top: 18px; margin-top: 20px; }
.coverage-title, .pager { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; margin-top: 20px; }
.coverage-title strong, footer, small { font-size: 0.85rem; }
.bar { display: flex; height: 12px; border-radius: 4px; overflow: hidden; margin: 10px 0; }
.counts { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 10px; }
.counts a {
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border-control);
  border-radius: 8px;
  padding: 10px 12px;
  text-decoration: none;
  color: inherit;
}
.counts span { display: block; font-size: 0.875rem; }
.counts i { display: inline-block; border-radius: 50%; width: 10px; height: 10px; margin-right: 6px; }
.counts strong { font-size: 1.5rem; margin-right: 8px; color: var(--color-accent-text); }
small { color: var(--color-text-secondary); }
a, summary { color: var(--color-accent-text); text-underline-offset: 3px; cursor: pointer; }
a:hover, summary:hover { text-decoration: underline; }
.counts a:hover { border-color: var(--color-accent-text); }
table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 0.9rem; }
td, th { text-align: right; padding: 0 6px; border-bottom: 1px solid var(--color-border); }
td:first-child, th:first-child { text-align: left; padding-left: 0; }
th { background: var(--color-bg-secondary); padding-block: 6px; font-size: 0.85rem; }
table a { display: inline-flex; gap: 4px; min-height: 34px; align-items: center; }
summary { padding: 12px 0; font-weight: 600; }
button, input { border: 1px solid var(--color-border-control); border-radius: 6px; color: inherit; background: var(--color-bg-secondary); padding: 8px 12px; font: inherit; min-height: 44px; }
input { width: 100%; margin-top: 12px; }
button:disabled { opacity: 0.55; }
button:enabled { cursor: pointer; color: var(--color-accent-text); }
@media (max-width: 1024px) {
  .counts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 768px) {
  .tracker { margin-top: 108px; font-size: 0.875rem; }
  .tracker-body { padding: 8px 14px 32px; }
  .counts a { padding: 8px; }
  .counts strong { font-size: 1.25rem; }
  h2 { font-size: 1.05rem; }
  table, th { font-size: 0.8rem; }
  table a { min-height: 44px; overflow-wrap: anywhere; }
  td, th { padding-inline: 3px; }
  input { font-size: 1rem; }
}
</style>
