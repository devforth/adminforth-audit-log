<script setup>
import { useCoreStore } from '@/stores/core';
import { computed, ref, watch, defineAsyncComponent, onMounted } from 'vue';

const DiffView = defineAsyncComponent(async () => {
  // pure styles come without tailwind preflight, which would otherwise reset fonts of the whole SPA
  await import("@git-diff-view/vue/styles/diff-view-pure.css");
  const { DiffView } = await import("@git-diff-view/vue");
  return DiffView;
});

const props = defineProps(['column', 'record', 'meta', 'resource', 'adminUser']);
const coreStore = useCoreStore();
const theme = computed(() => coreStore.theme === 'dark' ? 'dark' : 'light');

const { oldRecord, newRecord } = props.record[props.meta.resourceColumns.resourceDataColumnName];
const hasChanges = Object.keys(oldRecord).length > 0 || Object.keys(newRecord).length > 0;

const diffFile = ref();
const diffViewMode = ref();

onMounted(async () => {
  if (!hasChanges) {
    return;
  }
  const { DiffModeEnum } = await import("@git-diff-view/vue");
  const { generateDiffFile } = await import("@git-diff-view/file");
  // the value column of the show view is narrow, so old and new lines go one under another
  diffViewMode.value = DiffModeEnum.Unified;
  const file = generateDiffFile(
    'diff.json',
    JSON.stringify(oldRecord, null, 2),
    'diff.json',
    JSON.stringify(newRecord, null, 2),
    'json',
    'json'
  );
  file.initTheme(theme.value);
  file.init();
  file.buildUnifiedDiffLines();
  diffFile.value = file;
});

watch(theme, (t) => {
  if (!diffFile.value) return;
  diffFile.value.initTheme(t);
  diffFile.value.buildUnifiedDiffLines();
});

</script>

<template>
  <div
    v-if="diffFile"
    class="af-audit-log-diff overflow-hidden rounded-default border border-border"
  >
    <DiffView
      :diff-file="diffFile"
      :diff-view-mode="diffViewMode"
      :diff-view-theme="theme"
      :diff-view-highlight="true"
      :diff-view-wrap="true"
      :diff-view-font-size="13"
    />
  </div>
  <p v-else-if="!hasChanges" class="text-text-muted">
    {{ $t('No changes to display') }}
  </p>
</template>

<style>
@reference "@/index.css";

/* the diff view sets Menlo inline */
.af-audit-log-diff .unified-diff-table-wrapper {
  font-family: var(--font-family-mono) !important;
}

.af-audit-log-diff .diff-tailwindcss-wrapper[data-theme] .diff-style-root {
  --diff-border--: var(--border);
  --diff-plain-content--: var(--surface);
  --diff-plain-lineNumber--: var(--surface);
  --diff-plain-lineNumber-color--: var(--text-faint);
  --diff-expand-content--: var(--surface-subtle);
  --diff-expand-lineNumber--: var(--surface-subtle);
  --diff-expand-lineNumber-color--: var(--text-faint);
  --diff-empty-content--: var(--surface-subtle);
  --diff-hunk-content--: var(--surface-subtle);
  --diff-hunk-lineNumber--: var(--surface-subtle);
  --diff-hunk-lineNumber-hover--: var(--primary);
  --diff-hunk-content-color--: var(--text-muted);
  --diff-add-widget--: var(--primary);
  --diff-add-widget-color--: var(--on-primary);
  --diff-add-content--: var(--success-soft);
  --diff-add-lineNumber--: var(--success-soft);
  --diff-add-content-highlight--: var(--success-border);
  --diff-del-content--: var(--danger-soft);
  --diff-del-lineNumber--: var(--danger-soft);
  --diff-del-content-highlight--: var(--danger-border);
  color: var(--text);
}

/* since 0.1.x the library colours the line rows, so set the text colour there too */
.af-audit-log-diff .diff-tailwindcss-wrapper[data-theme] .diff-style-root [data-state] {
  color: var(--text);
}
</style>
