import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { Api } from "../api";
import { isMarkdownPath } from "../core/markdown-files";

const api: Api = {
  openFiles: () => ipcRenderer.invoke("openFiles"),
  droppedPath: (file) => {
    const path = webUtils.getPathForFile(file);
    return isMarkdownPath(path) ? path : "";
  },
  preview: (source, options) => ipcRenderer.invoke("preview", source, options),
  chooseDestination: (sources) => ipcRenderer.invoke("chooseDestination", sources),
  convert: (source, destination, options) => ipcRenderer.invoke("convert", source, destination, options),
  showInFolder: (file) => ipcRenderer.invoke("showInFolder", file),
  focus: () => ipcRenderer.invoke("focus"),
  onActiveChange: (listener) => {
    ipcRenderer.on("active", (_event, active: boolean) => listener(active));
  },
};

contextBridge.exposeInMainWorld("api", api);
