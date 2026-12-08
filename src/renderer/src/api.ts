import type { VBridgeApi } from '../../shared/types'

declare global {
  interface Window {
    vbridge: VBridgeApi
  }
}

export const api = window.vbridge
