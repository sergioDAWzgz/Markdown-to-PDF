import type { Api, RenderOptions } from "../api";

declare global {
  interface Window {
    api: Api;
  }
}

interface Entry {
  path: string;
  status: string;
  failed: boolean;
  output?: string;
  /** Problems found by the last conversion. */
  warnings: string[];
}

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const { api } = window;
const addButton = element<HTMLButtonElement>("add");
const convertButton = element<HTMLButtonElement>("convert");
const list = element<HTMLUListElement>("files");
const message = element("message");
const announcer = element("announcer");
const empty = element("empty");
const main = element("main");
const preview = element<HTMLIFrameElement>("preview");
const pageSize = element<HTMLSelectElement>("page-size");
const orientation = element<HTMLSelectElement>("orientation");
const margins = element<HTMLSelectElement>("margins");
const style = element<HTMLSelectElement>("style");
const onlineImages = element<HTMLInputElement>("online-images");
const dollarFormulas = element<HTMLInputElement>("dollar-formulas");
const pageNumbers = element<HTMLInputElement>("page-numbers");
const contents = element<HTMLInputElement>("contents");

const entries: Entry[] = [];
let selected: Entry | undefined;
let converting = false;
let previewRequest = 0;
let previewWarnings: string[] = [];

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function showMessage(text: string, failed = false): void {
  message.textContent = text;
  message.hidden = text === "";
  message.classList.toggle("error", failed);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** Shows the warnings of the preview, and those of the saved PDF that the preview does not have. */
function showWarnings(entry: Entry): void {
  const saved = entry.warnings.filter((warning) => !previewWarnings.includes(warning));
  showMessage([...previewWarnings, ...saved.map((warning) => `In the saved PDF: ${warning}`)].join("\n"));
}

function currentOptions(): RenderOptions {
  return {
    pageSize: pageSize.value as RenderOptions["pageSize"],
    landscape: orientation.value === "landscape",
    margins: margins.value as RenderOptions["margins"],
    style: style.value as RenderOptions["style"],
    onlineImages: onlineImages.checked,
    dollarFormulas: dollarFormulas.checked,
    pageNumbers: pageNumbers.checked,
    contents: contents.checked,
  };
}

function renderList(): void {
  const focused = document.activeElement?.id;
  list.replaceChildren(
    ...entries.map((entry) => {
      const item = document.createElement("li");
      item.classList.toggle("selected", entry === selected);

      const open = document.createElement("button");
      open.type = "button";
      open.className = "file";
      open.id = `open:${entry.path}`;
      open.title = entry.path;
      if (entry === selected) open.setAttribute("aria-current", "true");
      const name = document.createElement("span");
      name.textContent = fileName(entry.path);
      const status = document.createElement("span");
      status.className = entry.failed ? "status error" : "status";
      status.textContent = entry.status;
      open.append(name, status);
      open.addEventListener("click", () => void select(entry));

      item.append(open);

      const { output } = entry;
      if (output) {
        const show = document.createElement("button");
        show.type = "button";
        show.id = `show:${entry.path}`;
        show.textContent = "Show";
        show.setAttribute("aria-label", `Show the PDF of ${fileName(entry.path)} in its folder`);
        show.addEventListener("click", () => void api.showInFolder(output));
        item.append(show);
      }

      const removal = document.createElement("button");
      removal.type = "button";
      removal.id = `remove:${entry.path}`;
      removal.textContent = "✕";
      removal.disabled = converting;
      removal.setAttribute("aria-label", `Remove ${fileName(entry.path)}`);
      removal.addEventListener("click", () => remove(entry));
      item.append(removal);
      return item;
    }),
  );
  addButton.disabled = converting;
  convertButton.disabled = converting || entries.length === 0;
  convertButton.textContent = entries.length > 1 ? `Convert ${entries.length} files to PDF` : "Convert to PDF";
  empty.hidden = entries.length > 0;
  // The rows were rebuilt, so the focused button has to be focused again.
  if (focused) document.getElementById(focused)?.focus();
}

async function select(entry: Entry | undefined): Promise<void> {
  const request = ++previewRequest;
  previewWarnings = [];
  selected = entry;
  renderList();
  showMessage("");
  if (!entry) {
    preview.hidden = true;
    main.ariaBusy = "false";
    return;
  }
  // What it shows until the new one is ready may be another file.
  main.ariaBusy = "true";
  const result = await api.preview(entry.path, currentOptions());
  // Another file or option may have been chosen meanwhile.
  if (request !== previewRequest) return;
  main.ariaBusy = "false";
  preview.hidden = !result.ok;
  if (result.ok) {
    preview.src = result.url;
    previewWarnings = result.warnings;
    showWarnings(entry);
  } else {
    showMessage(result.error, true);
  }
}

function remove(entry: Entry): void {
  const index = entries.indexOf(entry);
  entries.splice(index, 1);
  const neighbor = entries[index] ?? entries[index - 1];
  if (entry === selected) void select(neighbor);
  else renderList();
  (neighbor ? element(`open:${neighbor.path}`) : addButton).focus();
}

function add(paths: string[]): void {
  if (converting) return;
  const known = new Set(entries.map((entry) => entry.path));
  const added = [...new Set(paths)]
    .filter((path) => !known.has(path))
    .map((path): Entry => ({ path, status: "", failed: false, warnings: [] }));
  entries.push(...added);
  // Adding a listed file again reloads its preview.
  const target = added[0] ?? entries.find((entry) => entry.path === paths[0]);
  if (target) void select(target);
}

async function convertAll(): Promise<void> {
  if (converting || entries.length === 0) return;
  converting = true;
  renderList();
  try {
    const destination = await api.chooseDestination(entries.map((entry) => entry.path));
    if (!destination) return;
    const options = currentOptions();
    for (const entry of entries) {
      Object.assign(entry, { status: "Waiting…", failed: false, output: undefined, warnings: [] });
    }
    announcer.textContent = "Converting…";
    for (const entry of entries) {
      entry.status = "Converting…";
      renderList();
      const result = await api.convert(entry.path, destination, options);
      entry.failed = !result.ok;
      if (result.ok) {
        entry.output = result.output;
        entry.warnings = result.warnings;
        const notes = result.warnings.length;
        entry.status = `Saved as ${fileName(result.output)}${notes ? ` · ${plural(notes, "warning")}` : ""}`;
        if (notes && entry === selected) showWarnings(entry);
      } else {
        entry.status = result.error;
      }
      renderList();
    }
    const failed = entries.filter((entry) => entry.failed).length;
    const warned = entries.filter((entry) => entry.warnings.length > 0).length;
    announcer.textContent =
      `${plural(entries.length - failed, "file")} saved` +
      (failed ? `, ${failed} failed` : "") +
      (warned ? `, ${warned} with warnings` : "") +
      ".";
  } finally {
    converting = false;
    renderList();
    // Disabling the button took its focus away.
    if (document.activeElement === document.body) convertButton.focus();
  }
}

addButton.addEventListener("click", async () => add(await api.openFiles()));
element<HTMLFormElement>("options").addEventListener("submit", (event) => {
  event.preventDefault();
  void convertAll();
});

for (const [key, checkbox] of Object.entries({ onlineImages, dollarFormulas, pageNumbers, contents })) {
  const saved = localStorage.getItem(key);
  if (saved !== null) checkbox.checked = saved === "true";
  checkbox.addEventListener("change", () => localStorage.setItem(key, String(checkbox.checked)));
}
for (const [key, select] of Object.entries({ margins, style })) {
  const saved = localStorage.getItem(key);
  if ([...select.options].some((option) => option.value === saved)) select.value = saved!;
  select.addEventListener("change", () => localStorage.setItem(key, select.value));
}
for (const option of [pageSize, orientation, margins, style, onlineImages, dollarFormulas, pageNumbers, contents]) {
  option.addEventListener("change", () => {
    if (selected) void select(selected);
  });
}

api.onActiveChange((active) => document.body.classList.toggle("inactive", !active));

let dragDepth = 0;
function setDragDepth(depth: number): void {
  dragDepth = Math.max(0, depth);
  document.body.classList.toggle("dragging", dragDepth > 0);
}
window.addEventListener("dragenter", () => setDragDepth(dragDepth + 1));
window.addEventListener("dragleave", () => setDragDepth(dragDepth - 1));
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => {
  event.preventDefault();
  setDragDepth(0);
  void api.focus();
  const dropped = [...(event.dataTransfer?.files ?? [])].map((file) => api.droppedPath(file));
  const paths = dropped.filter(Boolean);
  if (paths.length) add(paths);
  else if (dropped.length) showMessage("Only Markdown files (.md, .markdown, .mdown, .mkd, .txt) can be added.", true);
});
