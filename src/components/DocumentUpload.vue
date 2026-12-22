<template>
  <div class="document-upload">
    <!-- Per-file table (mirrors gsp-portal document-upload.vue) -->
    <div v-if="filesToUpload.length" class="uploaded-table-list">
      <table class="doc-table">
        <thead>
          <tr>
            <th class="icon-header"></th>
            <th>Status</th>
            <th>Name</th>
            <th>Auto Rename</th>
            <th>Detected (PoC)</th>
            <th>Integrity</th>
            <th>Category <span class="required">*</span></th>
            <th>
              Sub Category <span v-if="IS_SUB_CATEGORY_REQUIRED" class="required">*</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <template v-for="file in filesToUpload" :key="file.id">
          <tr>
            <td>
              <span
                v-if="!file.uploaded && !file.uploading"
                class="trash"
                title="Remove"
                @click="removeFileFromList(file)"
                >&times;</span
              >
            </td>
            <td>
              <span v-if="file.uploading" class="status status-info">Uploading...</span>
              <span
                v-else
                class="status"
                :class="{
                  'status-success': file.uploaded,
                  'status-danger':
                    file.uploadFailed ||
                    !file.categoryId ||
                    (file.subCategoryRequired && !file.subCategoryId),
                }"
                >{{ fileStatus(file) }}</span
              >
            </td>
            <td class="name-cell">
              <span :title="file.filename">{{ file.filename }}</span>
            </td>
            <td class="text-center">
              <input
                type="checkbox"
                v-model="file.autoRename"
                :disabled="uploadOngoing || file.uploaded"
              />
            </td>
            <!-- PoC: classification result -->
            <td class="detect-cell" :title="file.detectTitle">
              <span v-if="file.classifying" class="muted">Reading…</span>
              <span v-else-if="file.canSplit" class="muted small-note">Several document types</span>
              <span v-else-if="file.predictedType && file.predictedType !== 'UNKNOWN'">
                <span class="badge">{{ file.predictedLabel }}</span>
                <small class="muted"> {{ Math.round(file.confidence * 100) }}%</small>
              </span>
              <span v-else-if="file.detectReason" class="muted small-note">{{ file.detectReason }}</span>
              <span v-else class="muted">—</span>
            </td>
            <td class="integrity-cell" :title="file.verificationTitle">
              <span v-if="file.classifying" class="muted">Waiting…</span>
              <span v-else-if="file.verifying" class="muted">Checking…</span>
              <span v-else-if="file.verification && file.verification.status === 'review'" class="mismatch-warning">
                Review · {{ file.verification.score }}
              </span>
              <span v-else-if="file.verification && file.verification.status === 'skipped'" class="muted">Not checked</span>
              <span v-else-if="file.verification && file.verification.status === 'clear'" class="muted">
                No flags · {{ file.verification.score }}
              </span>
              <span v-else class="muted">—</span>
            </td>
            <td>
              <select
                v-model="file.categoryId"
                class="form-control"
                :disabled="uploadOngoing || file.uploaded"
                @change="onChangeCategoryForFile(file)"
              >
                <option
                  v-for="category in file.categoryPickList"
                  :key="category.id ?? 'none'"
                  :value="category.id"
                >
                  {{ category.name }}
                </option>
              </select>
            </td>
            <td>
              <select
                v-model="file.subCategoryId"
                class="form-control"
                :disabled="!file.categoryId || uploadOngoing || file.uploaded"
              >
                <option
                  v-for="subCategory in file.subCategoryPickList"
                  :key="subCategory.id ?? 'none'"
                  :value="subCategory.id"
                >
                  {{ subCategory.name }}
                </option>
              </select>
              <!-- PoC: soft, non-blocking wrong-file warning -->
              <div v-if="mismatchWarning(file)" class="mismatch-warning">
                ⚠ {{ mismatchWarning(file) }}
              </div>
            </td>
          </tr>
          <tr v-if="(file.canSplit || file.splitFromMerged) && !file.uploaded" class="split-row">
            <td colspan="8">
              <div v-if="file.canSplit" class="split-panel">
                <p class="split-report">{{ segmentReport(file) }}</p>
                <div class="mismatch-warning">
                  ⚠ Please check these page ranges before splitting or uploading.
                </div>
                <div v-if="file.splitError" class="mismatch-warning">⚠ {{ file.splitError }}</div>
                <button
                  type="button"
                  class="btn btn-secondary split-btn"
                  :disabled="uploadOngoing || file.uploaded || file.splitting"
                  @click="onClickSplit(file)"
                >
                  {{ file.splitting ? 'Splitting…' : 'Split into documents' }}
                </button>
              </div>
              <div v-else class="mismatch-warning">
                ⚠ Split from a merged PDF. Verify this file before you upload.
              </div>
            </td>
          </tr>
          </template>
        </tbody>
      </table>
    </div>

    <!-- FilePond drop zone -->
    <div v-if="!uploadOngoing" class="uploader">
      <file-pond
        name="document"
        ref="pond"
        :label-idle="labelIdle"
        :allow-multiple="allowMultiple"
        :allow-replace="true"
        :max-files="allowMultiple ? null : 1"
        :max-file-size="uploadMaxFileSize"
        file-validate-size-label-max-file-size-exceeded="File is too large"
        :file-validate-size-label-max-file-size="`Maximum allowed file size is ${uploadMaxFileSize}`"
        :accepted-file-types="uploadAcceptedFileTypes"
        @addfile="onAddFile"
      />
    </div>

    <p class="footnote">{{ FILE_UPLOAD_NOTE }}</p>

    <hr />
    <div class="actions">
      <button class="btn btn-secondary" @click="onClickCancel">Clear</button>
      <button class="btn btn-primary" :disabled="disableUploadButton" @click="onClickUpload">
        Upload
      </button>
    </div>
  </div>
</template>

<script>
import vueFilePond from 'vue-filepond';
import 'filepond/dist/filepond.min.css';
import 'filepond-plugin-image-preview/dist/filepond-plugin-image-preview.min.css';

import FilePondPluginImagePreview from 'filepond-plugin-image-preview';
import FilePondPluginFileValidateType from 'filepond-plugin-file-validate-type';
import FilePondPluginFileValidateSize from 'filepond-plugin-file-validate-size';

import documentService from '@/services/mock-document-service.js';
import { splitPdfBySegments } from '@/helpers/pdf-split.helper.js';
import { SUB_CATEGORY_LABELS } from '@/data/taxonomy.js';
import { REVIEW_MESSAGE, verificationTooltip } from '@/helpers/verification-ui.js';
import { cancelRowJobs, classifyDocument, verifyDocument } from '@/helpers/document-jobs.js';

const FilePond = vueFilePond(
  FilePondPluginFileValidateType,
  FilePondPluginFileValidateSize,
  FilePondPluginImagePreview
);

// Confidence threshold for auto-filling the dropdowns (PoC section 2.4).
const AUTOFILL_THRESHOLD = 0.6;

export default {
  name: 'DocumentUpload',
  components: { FilePond },
  props: {
    // Bulk upload simply toggles FilePond allow-multiple.
    allowMultiple: { type: Boolean, default: false },
    uploadMaxFileSize: { type: String, default: '10MB' },
    uploadAcceptedFileTypes: {
      type: String,
      default:
        'application/pdf,image/png,image/jpeg,image/jpg,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain',
    },
  },
  data() {
    return {
      uploadOngoing: false,
      categoryPickList: [],
      filesToUpload: [],
    };
  },
  async created() {
    const catList = await documentService.getDocumentCategoryPicklist('STUDENT');
    this.categoryPickList = [{ id: null, name: '', sequence: 0 }, ...catList];
  },
  computed: {
    IS_SUB_CATEGORY_REQUIRED() {
      return true;
    },
    labelIdle() {
      return this.allowMultiple
        ? 'Drop documents here to upload (bulk)'
        : 'Drop a document here to upload';
    },
    FILE_UPLOAD_NOTE() {
      return 'Note: Documents must be of type .doc, .docx, .xls, .xlsx, .png, .jpeg, .jpg, .pdf, .txt. File size max 10 MB';
    },
    disableUploadButton() {
      const hasFileWithNoCategory = this.filesToUpload.some(({ categoryId }) => !categoryId);
      const hasFileWithNoSubCategory = this.filesToUpload.some(
        ({ subCategoryId, subCategoryRequired }) => subCategoryRequired && !subCategoryId
      );
      return (
        !this.filesToUpload.length ||
        this.uploadOngoing ||
        hasFileWithNoCategory ||
        hasFileWithNoSubCategory
      );
    },
  },
  methods: {
    fileStatus(file) {
      if (!file.categoryId) return 'No Category';
      if (file.subCategoryRequired && !file.subCategoryId) return 'No Sub Category';
      if (file.uploading) return 'Uploading...';
      if (file.uploaded) return 'Uploaded';
      if (file.uploadFailed) return 'Upload Failed';
      return 'Ready';
    },
    /**
     * Build the per-file row and detect on its own worker. Verification starts
     * after that result, on the integrity worker, using the rules for the type.
     */
    onAddFile(err, file) {
      if (err) return;

      const row = {
        id: file.id,
        uploading: false,
        uploaded: false,
        uploadFailed: false,
        categoryId: null,
        subCategoryId: null,
        autoRename: true,
        subCategoryRequired: this.IS_SUB_CATEGORY_REQUIRED,
        filename: file.filename,
        categoryPickList: this.categoryPickList,
        subCategoryPickList: [],
        file,
        // PoC fields
        classifying: true,
        predictedType: null,
        predictedLabel: null,
        confidence: 0,
        detectReason: null,
        detectTitle: null,
        canSplit: false,
        segments: [],
        splitting: false,
        splitFromMerged: false,
        verifying: false,
        verification: null,
        verificationTitle: '',
        verificationPromise: null,
      };
      this.filesToUpload.push(row);
      // Use the reactive proxy stored in the array (not the raw `row`) so async
      // mutations from classification trigger re-renders in Vue 3.
      const reactiveRow = this.filesToUpload[this.filesToUpload.length - 1];

      // Remove from FilePond's own list; we manage our own table.
      this.$refs.pond.removeFile(file.id);

      this.classifyAndPrefill(reactiveRow, file.file);
    },
    /**
     * Integrity checks run on their own worker and must finish before upload.
     */
    verifyRow(row, rawFile, facts) {
      row.verifying = true;
      const job = verifyDocument(row.id, rawFile, { facts })
        .then((result) => {
          if (!this.filesToUpload.includes(row)) return;
          row.verification = result;
          row.verificationTitle = verificationTooltip(result);
        })
        .catch((e) => {
          if (e && e.cancelled) return;
          if (!this.filesToUpload.includes(row)) return;
          console.error('Verification failed for', row.filename, e);
          row.verification = { status: 'skipped', checks: [] };
          row.verificationTitle = e && e.message ? e.message : String(e);
        })
        .finally(() => {
          row.verifying = false;
        });
      row.verificationPromise = job;
      return job;
    },
    async classifyAndPrefill(row, rawFile) {
      let facts = null;
      try {
        const prediction = await classifyDocument(row.id, rawFile);
        if (!this.filesToUpload.includes(row)) return;
        facts = prediction.integrityFacts || { predictedType: prediction.predictedType, textChecked: false };
        row.predictedType = prediction.predictedType;
        row.predictedLabel = prediction.label;
        row.confidence = prediction.confidence;
        row.prediction = prediction;
        row.canSplit = !!prediction.canSplit;
        row.segments = prediction.segments || [];
        row.detectTitle = this.buildDetectTitle(prediction);

        // A merged PDF is not one category. Leave the dropdowns empty until
        // the user splits it or deliberately picks a single category.
        if (prediction.canSplit) {
          row.detectReason = null;
        } else if (
          prediction.confidence >= AUTOFILL_THRESHOLD &&
          prediction.category_id &&
          prediction.sub_category_id
        ) {
          row.categoryId = prediction.category_id;
          await this.updateSubCategoryPickListForFile(row, false);
          row.subCategoryId = prediction.sub_category_id;
        } else {
          // No confident match: explain why so it's not a silent blank.
          row.detectReason = this.buildNoMatchReason(prediction);
        }
      } catch (e) {
        if (e && e.cancelled) return;
        if (!this.filesToUpload.includes(row)) return;
        console.error('Classification failed for', row.filename, e);
        row.detectReason = 'Could not read file';
        row.detectTitle = String(e && e.message ? e.message : e);
        facts = { predictedType: 'UNKNOWN', textChecked: false };
      } finally {
        row.classifying = false;
      }
      if (facts && this.filesToUpload.includes(row)) this.verifyRow(row, rawFile, facts);
    },
    buildNoMatchReason(prediction) {
      if (prediction.extractionMethod === 'unsupported') {
        return 'Unsupported for auto-sort — pick manually';
      }
      if (!prediction.textLength) {
        return 'No readable text — pick manually';
      }
      if (prediction.predictedType === 'UNKNOWN') {
        return 'No match — pick manually';
      }
      // Matched something but below the auto-fill threshold.
      return `Low confidence (${Math.round(prediction.confidence * 100)}%) — pick manually`;
    },
    buildDetectTitle(prediction) {
      const parts = [
        `Extraction: ${prediction.extractionMethod} (${prediction.textLength} chars)`,
      ];
      if (prediction.scored && prediction.scored.length) {
        parts.push(
          'Scores: ' +
            prediction.scored
              .map((s) => `${s.type} ${Math.round(s.confidence * 100)}%`)
              .join(', ')
        );
      }
      if (prediction.canSplit && prediction.segments && prediction.segments.length) {
        parts.push(
          'Segments: ' +
            prediction.segments
              .map((s) => `${s.type} p${s.startPage}-${s.endPage}`)
              .join(', ')
        );
      }
      if (prediction.textSnippet) {
        parts.push('Text: ' + prediction.textSnippet);
      }
      return parts.join('\n');
    },
    segmentReport(file) {
      return (file.segments || [])
        .map((segment) => {
          const name =
            segment.type === 'UNKNOWN' || !segment.label
              ? 'an unclassified document'
              : segment.label;
          if (segment.startPage === segment.endPage) {
            return `Page ${segment.startPage} seems like ${name}.`;
          }
          return `Pages ${segment.startPage}–${segment.endPage} seem like ${name}.`;
        })
        .join(' ');
    },
    async onClickSplit(file) {
      if (file.splitting || file.uploaded || !file.canSplit) return;
      const confirmed = window.confirm(
        'This will replace the file with one document per range. Check each file before you upload.'
      );
      if (!confirmed) return;

      file.splitting = true;
      file.splitError = null;
      try {
        const parts = await splitPdfBySegments(file.file.file, file.segments);
        const rows = parts.map((part) => this.rowFromSplit(part));
        for (const row of rows) {
          await this.prefillFromSegment(row);
        }
        const idx = this.filesToUpload.indexOf(file);
        if (idx < 0) {
          file.splitting = false;
          return;
        }
        cancelRowJobs(file.id);
        this.filesToUpload.splice(idx, 1, ...rows);
        const inserted = this.filesToUpload.slice(idx, idx + rows.length);
        for (const row of inserted) {
          this.verifyRow(row, row.file.file, {
            predictedType: row.predictedType || 'UNKNOWN',
            categoryId: row.prediction && row.prediction.category_id,
            subCategoryId: row.prediction && row.prediction.sub_category_id,
            extractionMethod: 'split',
            textChecked: false,
            textLength: 0,
          });
        }
      } catch (e) {
        console.error('Split failed for', file.filename, e);
        file.splitting = false;
        file.splitError = 'Could not split this PDF. You can still pick a category and upload it as one file.';
        file.detectTitle = String(e && e.message ? e.message : e);
      }
    },
    rowFromSplit(part) {
      return {
        id: `split-${crypto.randomUUID()}`,
        uploading: false,
        uploaded: false,
        uploadFailed: false,
        categoryId: null,
        subCategoryId: null,
        autoRename: true,
        subCategoryRequired: this.IS_SUB_CATEGORY_REQUIRED,
        filename: part.filename,
        categoryPickList: this.categoryPickList,
        subCategoryPickList: [],
        file: { file: part.file, filename: part.filename },
        classifying: false,
        predictedType: part.segment.type,
        predictedLabel: part.segment.label,
        confidence: part.segment.confidence,
        detectReason: null,
        detectTitle: `Split from a merged PDF, pages ${part.segment.startPage}–${part.segment.endPage}`,
        canSplit: false,
        segments: [],
        splitting: false,
        splitFromMerged: true,
        verifying: true,
        verification: null,
        verificationTitle: '',
        verificationPromise: null,
        prediction: {
          predictedType: part.segment.type,
          confidence: part.segment.confidence,
          category_id: part.segment.category_id,
          sub_category_id: part.segment.sub_category_id,
          label: part.segment.label,
        },
        segment: part.segment,
      };
    },
    async prefillFromSegment(row) {
      const segment = row.segment;
      if (
        segment &&
        segment.type !== 'UNKNOWN' &&
        segment.confidence >= AUTOFILL_THRESHOLD &&
        segment.category_id &&
        segment.sub_category_id
      ) {
        row.categoryId = segment.category_id;
        await this.updateSubCategoryPickListForFile(row, false);
        row.subCategoryId = segment.sub_category_id;
      } else if (!segment || segment.type === 'UNKNOWN') {
        row.detectReason = 'No match — pick manually';
      } else {
        row.detectReason = `Low confidence (${Math.round(segment.confidence * 100)}%) — pick manually`;
      }
    },
    async onChangeCategoryForFile(file) {
      await this.updateSubCategoryPickListForFile(file, true);
    },
    async updateSubCategoryPickListForFile(file, resetSelection = true) {
      if (resetSelection) file.subCategoryId = null;
      if (file.categoryId) {
        const subCatList = await documentService.getDocumentSubCategoryPicklist(file.categoryId);
        file.subCategoryPickList = [{ id: null, name: '', sequence: 0 }, ...subCatList];
      } else {
        file.subCategoryPickList = [];
      }
    },
    /**
     * Soft, non-blocking warning when a high-confidence prediction conflicts
     * with the user-selected sub-category (PoC section 2.5).
     */
    mismatchWarning(file) {
      if (!file.prediction || file.confidence < AUTOFILL_THRESHOLD) return null;
      const predictedSub = file.prediction.sub_category_id;
      if (file.subCategoryId && predictedSub && file.subCategoryId !== predictedSub) {
        const selectedLabel = SUB_CATEGORY_LABELS[file.subCategoryId] || 'this type';
        return `This looks like a ${file.predictedLabel}, not a ${selectedLabel}.`;
      }
      return null;
    },
    removeFileFromList(file) {
      cancelRowJobs(file.id);
      const idx = this.filesToUpload.indexOf(file);
      if (idx > -1) this.filesToUpload.splice(idx, 1);
    },
    onClickCancel() {
      for (const file of this.filesToUpload) cancelRowJobs(file.id);
      this.filesToUpload = [];
    },
    async onClickUpload() {
      const filesReady = this.filesToUpload.filter(
        (f) =>
          !f.uploading &&
          !f.uploaded &&
          !!f.categoryId &&
          (!f.subCategoryRequired || !!f.subCategoryId)
      );

      await Promise.all(filesReady.map((f) => f.verificationPromise || Promise.resolve()));
      const flagged = filesReady.some((f) => f.verification && f.verification.status === 'review');
      if (flagged) {
        const proceed = window.confirm(`${REVIEW_MESSAGE}\n\nUpload anyway?`);
        if (!proceed) return;
      }

      this.uploadOngoing = true;
      await Promise.all(filesReady.map((f) => this.uploadFile(f)));
      this.uploadOngoing = false;

      const failed = filesReady.filter((f) => !f.uploaded);
      this.$emit('upload-complete', {
        success: filesReady.filter((f) => f.uploaded),
        failed,
      });
    },
    async uploadFile(fileToUpload) {
      try {
        fileToUpload.uploading = true;
        const { document_id, link, filename } = await documentService.uploadDocument(
          fileToUpload.file.file,
          'STUDENT',
          fileToUpload.categoryId,
          fileToUpload.subCategoryId,
          fileToUpload.filename,
          fileToUpload.autoRename
        );
        fileToUpload.uploading = false;
        fileToUpload.uploaded = true;
        fileToUpload.documentId = document_id;
        fileToUpload.filelink = link;
        return { document_id, link, filename };
      } catch (err) {
        console.error('Error on file upload', err);
        fileToUpload.uploading = false;
        fileToUpload.uploadFailed = true;
      }
    },
  },
};
</script>

<style scoped>
.document-upload {
  width: 100%;
}
.uploaded-table-list {
  padding: 15px 0;
  overflow-x: auto;
}
.doc-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}
.doc-table th,
.doc-table td {
  border: 1px solid #e3e6ec;
  padding: 8px 10px;
  text-align: left;
  vertical-align: top;
}
.doc-table thead th {
  background-color: #2f3a56;
  color: #fff;
  white-space: nowrap;
}
.doc-table tbody tr:nth-child(odd) {
  background: #f8f9fb;
}
.icon-header {
  width: 28px;
}
.required {
  color: #e53935;
}
.name-cell {
  max-width: 180px;
}
.name-cell span {
  display: inline-block;
  max-width: 180px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.text-center {
  text-align: center;
}
.trash {
  cursor: pointer;
  color: #2f3a56;
  font-size: 18px;
  line-height: 1;
}
.status {
  font-weight: 600;
}
.status-success {
  color: #2e7d32;
}
.status-info {
  color: #1565c0;
}
.status-danger {
  color: #e53935;
}
.form-control {
  width: 100%;
  min-width: 150px;
  padding: 5px 6px;
  border: 1px solid #ccced4;
  border-radius: 4px;
  font-size: 13px;
  background: #fff;
}
.form-control:disabled {
  background: #f1f1f4;
}
.detect-cell {
  white-space: nowrap;
  min-width: 150px;
}
.integrity-cell {
  min-width: 180px;
  max-width: 280px;
  white-space: normal;
}
.integrity-cell .mismatch-warning {
  margin-top: 0;
}
.small-note {
  white-space: normal;
  font-size: 12px;
  cursor: help;
}
.badge {
  display: inline-block;
  background: #e8f0fe;
  color: #1a56db;
  border-radius: 10px;
  padding: 2px 8px;
  font-size: 12px;
  font-weight: 600;
}
.muted {
  color: #8a8f99;
}
.mismatch-warning {
  margin-top: 5px;
  color: #b26a00;
  background: #fff6e5;
  border: 1px solid #ffe0a3;
  border-radius: 4px;
  padding: 4px 6px;
  font-size: 12px;
}
.split-row td {
  background: #fffdf8;
}
.split-panel {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}
.split-report {
  margin: 0;
  color: #2f3a56;
  font-size: 13px;
}
.split-btn {
  padding: 6px 12px;
  font-size: 13px;
}
.uploader {
  padding: 10px 0;
}
.footnote {
  color: #8a8f99;
  font-size: 12px;
  margin: 8px 0 0;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
}
.btn {
  padding: 8px 20px;
  border-radius: 4px;
  border: none;
  cursor: pointer;
  font-size: 14px;
}
.btn-primary {
  background: #2f3a56;
  color: #fff;
}
.btn-primary:disabled {
  background: #9aa0ad;
  cursor: not-allowed;
}
.btn-secondary {
  background: #eceef2;
  color: #2f3a56;
}
</style>
