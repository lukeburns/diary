/**
 * The diary core as a Bare worker for react-native-bare-kit / expo-bare-kit:
 * the host starts it and hands it the IPC stream; everything the phone's page
 * needs is served over that stream with the RPC framing in rpc.js. Nothing
 * here knows about screens.
 */
import { serveCore } from './service.js'

export default function start (ipc) {
  const service = serveCore(ipc)
  if (typeof Bare !== 'undefined' && Bare.on) {
    // The host stops the worker; close the store first so no lock lingers.
    Bare.on('suspend', () => { service.close().catch(() => {}) })
    Bare.on('exit', () => { service.close().catch(() => {}) })
  }
  return service
}
