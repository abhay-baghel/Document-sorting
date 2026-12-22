# Document Sorting PoC

Client-side proof of concept for document upload and auto-sort. Files are classified in the browser, Category and Sub-Category are pre-filled when the match is confident, and advisory integrity checks run before a mocked upload.

Package name: `document-sorting-poc` (v0.1.0). This is a frontend-only Vue 3 + Vite app. There is no backend.

## Features

- Single-file and bulk upload with FilePond
- Automatic document-type detection from PDF text, plain text, or OCR
- Category / Sub-Category auto-fill when confidence is at least 60%
- Manual category override, with a non-blocking warning if the selection disagrees with a confident prediction
- Merged-PDF detection: page ranges are reported, and the file can be split into one document per range
- Advisory integrity checks with a 0–100 score, review flags, and a confirm-before-upload prompt
- Mock upload that simulates latency and returns a local document id

## Supported document types

Predictions map to the taxonomy in [`src/data/taxonomy.js`](src/data/taxonomy.js).

| Detected type | Category | Sub-Category |
| --- | --- | --- |
| Passport | Personal | Passport |
| English proficiency test | Personal | Proof of English Proficiency |
| Curriculum Vitae | Personal | Curriculum Vitae |
| Academic document | Personal | Academic Achievements |
| Work experience | Personal | Work Experience |
| Letter of Recommendation | Personal | Letter of Recommendation |
| Financial document | Financial | Financial Document |
| Visa document | Visa | Visa Document |
| Acceptance or enrolment (LOA / CAS / CoE) | Acceptance and Enrolment | LOA / CAS / CoE |
| ID card (Aadhaar or PAN) | Identification | ID Card |

Visa, Acceptance and Enrolment, and Identification are PoC-only categories. They are not part of the original gsp-portal taxonomy that the Personal and Financial ids were copied from.

## How it works

Classification and integrity checks run on two long-lived Web Workers so the page stays responsive. Detection finishes first and posts a compact fact sheet. Integrity then runs the checks listed for that document type.

```mermaid
flowchart TD
  dropFile[Drop or select files] --> detectWorker[Detection worker]
  detectWorker --> extractText[Extract text or OCR]
  extractText --> scoreRules[Score keyword, MRZ, and ID-card rules]
  scoreRules --> mergedPdf{Merged PDF with several types?}
  mergedPdf -->|Yes| offerSplit[Offer page-range split]
  mergedPdf -->|No| autofill[Pre-fill Category and Sub-Category if confidence is at least 60%]
  offerSplit --> review[User reviews rows]
  autofill --> integrityWorker[Integrity worker]
  integrityWorker --> review
  review --> confirmFlags{Any review flags?}
  confirmFlags -->|Yes| askConfirm[Confirm upload anyway]
  confirmFlags -->|No| mockUpload[Mock upload]
  askConfirm --> mockUpload
```

### Classification

1. Digital PDFs are read page by page with pdf.js.
2. Images and scanned PDFs with little or no embedded text fall back to Tesseract.js OCR (`eng`).
3. Plain `.txt` files are read directly.
4. Signals include passport MRZ parsing, academic headings, financial wording, visa / offer language, and Aadhaar / PAN card structure.
5. PDFs are scored per page. Consecutive pages of the same type become segments. If several document types are present, the UI asks the user to check the ranges before splitting.

`.doc` and `.docx` can be selected for upload, but they cannot be read in the browser. Auto-sort reports them as unsupported so the user can pick a category manually.

### Integrity checks

Checks are advisory. A clear result is not proof that a document is authentic. Each review finding costs 25 points.

| Detected type | Checks |
| --- | --- |
| Financial | PDF revisions, metadata, amount / date presence |
| Passport | PDF revisions, metadata, MRZ checksum, fonts, visual checks |
| ID card | PDF revisions, metadata, Aadhaar checksum, fonts, visual checks |
| Academic, CV, LOR, English test, work experience, visa, offer | PDF revisions, metadata, readable text |
| Unknown | PDF revisions, metadata |

Visual checks use EXIF metadata and OpenCV (error-level analysis and noise consistency). Identity documents also use font and overlay signals.

## Libraries

### Runtime

| Library | Role |
| --- | --- |
| [Vue 3](https://vuejs.org/) | UI framework |
| [FilePond](https://pqina.nl/filepond/) | Drag-and-drop uploader |
| `filepond-plugin-file-validate-type` | Restricts accepted MIME types |
| `filepond-plugin-file-validate-size` | Enforces the 10 MB limit |
| `filepond-plugin-image-preview` | Image preview in the drop zone |
| [vue-filepond](https://github.com/pqina/vue-filepond) | Vue wrapper for FilePond |
| [pdfjs-dist](https://mozilla.github.io/pdf.js/) | PDF text extraction and page rendering |
| [pdf-lib](https://pdf-lib.js.org/) | Copies page ranges when splitting a merged PDF |
| [tesseract.js](https://tesseract.projectnaptha.com/) | OCR for images and scanned PDFs |
| [mrz](https://github.com/image-js/mrz) | Passport machine-readable zone parsing and checksums |
| [exifr](https://github.com/MikeKovarik/exifr) | Image EXIF / editor metadata |
| [@techstark/opencv-js](https://github.com/TechStark/opencv-js) | Visual integrity checks on images and OCR'd pages |

### Development

| Library | Role |
| --- | --- |
| [Vite](https://vitejs.dev/) | Dev server and production build |
| [@vitejs/plugin-vue](https://github.com/vitejs/vite-plugin-vue) | Vue single-file component support |

## Folder structure

```text
Document-sorting/
├── index.html                 # App shell
├── package.json               # Scripts and dependencies
├── package-lock.json
├── vite.config.js             # Vue plugin, @ alias, worker format, port 5173
├── README.md
├── samples/                   # Small PDFs for trying classification
├── dist/                      # Production build output
└── src/
    ├── main.js                # Vue bootstrap
    ├── App.vue                # Single / bulk mode and upload result banner
    ├── styles.css
    ├── components/
    │   └── DocumentUpload.vue # FilePond, per-file table, split, upload
    ├── data/
    │   └── taxonomy.js        # Categories, sub-categories, type mapping
    ├── services/
    │   └── mock-document-service.js  # Local stand-in for the document API
    ├── workers/
    │   ├── detection.worker.js       # Classification thread
    │   └── integrity.worker.js       # Integrity-check thread
    └── helpers/
        ├── document-jobs.js              # Queues work onto the two workers
        ├── document-classifier.helper.js # Text extraction, scoring, PDF page classification
        ├── document-scan.helper.js       # Canvas, PDF raster, pooled Tesseract worker
        ├── document-segments.helper.js   # Groups page scores into split ranges
        ├── document-verification.helper.js # Integrity checks
        ├── verification-rules.js         # Which checks run for each type
        ├── verification-ui.js            # Review message and tooltip text
        ├── integrity-facts.js            # Compact signals passed from detection to integrity
        ├── id-card.helper.js             # Aadhaar / PAN signals and Verhoeff check
        ├── pdf-open.js                   # Shared pdf.js loader
        ├── pdf-trailers.js               # PDF revision and signature scan
        └── pdf-split.helper.js           # Builds one PDF per page range
```

`@` in imports resolves to `src/`.

## Prerequisites

- Node.js `^18.0.0` or `>=20.0.0` (required by Vite 5)
- npm
- A current browser with Web Workers and OffscreenCanvas (Chrome, Edge, Firefox, or Safari)

The first OCR run needs network access. Tesseract.js downloads its core and English language data from the jsDelivr CDN.

## Local setup

```bash
npm install
npm run dev
```

The dev server defaults to [http://localhost:5173](http://localhost:5173) and opens a browser tab. If that port is already in use:

```bash
npm run dev -- --port 5175
```

Production build and local preview:

```bash
npm run build
npm run preview
```

`npm run build` writes static files to `dist/`.

## Usage

1. Choose **Upload document** or **Upload bulk documents**.
2. Drop files onto the uploader, or click to select them.
3. Wait for **Detected** and **Integrity** to finish. Confident matches fill Category and Sub-Category.
4. Change the dropdowns if needed. A warning appears if a confident prediction disagrees with the selected sub-category.
5. If a PDF contains several document types, check the page ranges and use **Split into documents**.
6. Click **Upload**. Every row needs a category and sub-category. If any file is flagged for review, confirm before the mock upload proceeds.

### File rules

- Maximum size: 10 MB
- Accepted for upload: `.pdf`, `.png`, `.jpeg`, `.jpg`, `.doc`, `.docx`, `.txt`
- Auto-sort can read: PDF, PNG, JPEG, and plain text

The footnote on the page also lists `.xls` and `.xlsx`. Those spreadsheet types are not in the FilePond accept list, and the classifier cannot read them in the browser.

## Sample files

The [`samples/`](samples/) folder has small PDFs for a first pass:

| File | Expected type |
| --- | --- |
| `passport.pdf` | Passport |
| `ielts.pdf` | English proficiency test |
| `resume.pdf` | Curriculum Vitae |
| `bank.pdf` | Financial document |
| `random.pdf` | Depends on content |
| `unknown-note.pdf` | Likely unknown; pick a category manually |

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Build the static app into `dist/` |
| `npm run preview` | Serve the production build locally |

## Limitations

- This is a proof of concept, not a production upload service.
- Category lists and uploads are mocked in [`src/services/mock-document-service.js`](src/services/mock-document-service.js). Nothing is stored after a refresh.
- Classification is rule- and OCR-based. Unusual layouts, poor scans, or mixed packets can be missed or scored low.
- Integrity checks are advisory. They look for edit traces, checksum problems, and missing expected content. They do not certify authenticity.
- Word files can be uploaded after a manual category choice, but they are not classified.
- The repository has no automated tests.

## Privacy

Document bytes stay in the browser. Classification, integrity checks, PDF splitting, and the mock upload all run locally. The OCR step fetches Tesseract core and language files from the CDN; it does not upload the document itself.
