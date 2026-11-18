const dependencies = ['@tencent-connect/qqbot-connector', '@whiskeysockets/baileys', 'libsignal'];

module.exports = Object.freeze({
  dependencies: Object.freeze(dependencies),
  disabledChannels: Object.freeze(['whatsapp']),
  disabledQrLogins: Object.freeze(['qq']),
  excludedFiles: Object.freeze(dependencies.map((name) => `**/${name}{,/**}`)),
});
