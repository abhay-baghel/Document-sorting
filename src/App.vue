<template>
  <div class="page">
    <header class="page-header">
      <h1>Document Upload &amp; Auto-Sort</h1>
      <p class="subtitle">
        Client-side PoC — documents are classified in the browser and the
        Category / Sub-Category are auto-assigned during upload.
      </p>
    </header>

    <div class="card">
      <div class="mode-toggle">
        <button
          class="mode-btn"
          :class="{ active: !bulk }"
          @click="setMode(false)"
        >
          Upload document
        </button>
        <button
          class="mode-btn"
          :class="{ active: bulk }"
          @click="setMode(true)"
        >
          Upload bulk documents
        </button>
      </div>

      <!-- key forces a fresh uploader when switching modes -->
      <document-upload
        :key="bulk ? 'bulk' : 'single'"
        :allow-multiple="bulk"
        @upload-complete="onUploadComplete"
      />

      <div v-if="lastResult" class="result-banner">
        Uploaded {{ lastResult.success.length }} document(s).
        <span v-if="lastResult.failed.length">
          {{ lastResult.failed.length }} failed.
        </span>
      </div>
    </div>
  </div>
</template>

<script>
import DocumentUpload from '@/components/DocumentUpload.vue';

export default {
  name: 'App',
  components: { DocumentUpload },
  data() {
    return {
      bulk: false,
      lastResult: null,
    };
  },
  methods: {
    setMode(bulk) {
      this.bulk = bulk;
      this.lastResult = null;
    },
    onUploadComplete(result) {
      this.lastResult = result;
    },
  },
};
</script>
