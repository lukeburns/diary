// The diary core, packed by expo-bare-kit into a Bare worker for the phone.
// The documented entry form is CommonJS; the core itself is ES modules.
module.exports = function start (ipc) {
  return import('../src/core/worklet.js').then((m) => m.default(ipc))
}
