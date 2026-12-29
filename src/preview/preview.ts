import { AnnotationEditorType, AnnotationMode, getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import { EventBus, PDFLinkService, type PDFPageView, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";

// The width of the page, unless that makes the text too large.
const SCALE = "auto";

/** Screen readers would read the address of the links to websites, instead of their text. */
async function nameLinks({ div, pdfPage }: PDFPageView): Promise<void> {
  for (const { id, url, overlaidText } of (await pdfPage?.getAnnotations()) ?? []) {
    if (url && overlaidText) div.querySelector(`[data-element-id="${id}"]`)?.setAttribute("aria-label", overlaidText);
  }
}

/** Previews of the same document share this key, where each one leaves which part of it is in view. */
const placeKey = window.location.hash;

async function show(): Promise<void> {
  GlobalWorkerOptions.workerSrc = "worker.js";
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus });
  const container = document.getElementById("container") as HTMLDivElement;
  const viewer = new PDFViewer({
    container,
    eventBus,
    linkService,
    annotationMode: AnnotationMode.ENABLE,
    annotationEditorMode: AnnotationEditorType.DISABLE,
    // Only the links that the PDF has.
    enableAutoLinking: false,
  });
  linkService.setViewer(viewer);
  eventBus.on("pagesinit", () => {
    viewer.currentScaleValue = SCALE;
    // Setting the scale hides the space above the first page.
    container.scrollTop = Number(sessionStorage.getItem(placeKey)) * container.scrollHeight;
    container.addEventListener("scroll", () => {
      // There is no height while the preview is hidden.
      if (container.clientHeight) sessionStorage.setItem(placeKey, String(container.scrollTop / container.scrollHeight));
    });
  });
  eventBus.on("annotationlayerrendered", ({ source }: { source: PDFPageView }) => void nameLinks(source));
  window.addEventListener("resize", () => {
    if (viewer.pagesCount) viewer.currentScaleValue = SCALE;
  });

  const response = await fetch("document.pdf");
  // The app already chose another preview.
  if (!response.ok) return;
  const pdf = await getDocument({ data: await response.arrayBuffer() }).promise;
  linkService.setDocument(pdf);
  viewer.setDocument(pdf);
}

void show();
