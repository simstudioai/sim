import { contextBridge, ipcRenderer } from 'electron'
import type { CardWindowApi } from '@/shared/shell'

/** Lets a card page lay itself out in its window: see `cardWindowOptions` in `main/shell-window`. */
export function exposeCardWindow(): void {
  const api: CardWindowApi = {
    drawsShadow: process.platform === 'darwin',
    pointerOverCard: (over) => ipcRenderer.send('card:pointer-over', over),
  }
  contextBridge.exposeInMainWorld('simCardWindow', api)
}
