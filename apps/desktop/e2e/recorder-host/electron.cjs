const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto')
const { EventEmitter } = require('node:events')

/** A keychain that really encrypts; a key of its own would not survive the process being killed. */
const KEY = Buffer.alloc(32, 7)

const electron = {
  powerMonitor: new EventEmitter(),
  powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => true },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const iv = randomBytes(16)
      const cipher = createCipheriv('aes-256-cbc', KEY, iv)
      return Buffer.concat([iv, cipher.update(text, 'utf8'), cipher.final()])
    },
    decryptString(data) {
      const decipher = createDecipheriv('aes-256-cbc', KEY, data.subarray(0, 16))
      return Buffer.concat([decipher.update(data.subarray(16)), decipher.final()]).toString('utf8')
    },
  },
}

/** The rest of the recorder's imports reach for more of Electron than the recorder itself uses. */
module.exports = new Proxy(electron, {
  get: (known, name) => known[name] ?? new Proxy(() => {}, { get: () => () => {} }),
})
