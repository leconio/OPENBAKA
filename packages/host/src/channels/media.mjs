import { upstream } from './transport-utils.mjs';

export const normalizedAttachments = (message) => [
  ...(message?.images || []).map((source) => ({ ...source, mimeType: source.mediaType || 'image/jpeg' })),
  ...(message?.files || []),
];
export function hostedAttachment(file, allowedHosts) {
  const url = file.url || file.proxy_url;
  return {
    name: file.filename || file.fileName || file.name || 'attachment',
    mimeType: file.content_type || file.contentType || file.mimeType || file.mimetype,
    size: Number(file.size || file.fileSize) || undefined,
    async load({ signal }) {
      const { fetchFileStream } = await upstream('shared/file-download.mjs');
      return fetchFileStream(url, { signal, allowedHosts });
    },
  };
}
export function telegramAttachments(message, api) {
  const sources = [];
  if (message.photo?.length) {
    const image = message.photo.at(-1);
    sources.push({ ...image, file_name: 'photo.jpg', mime_type: 'image/jpeg' });
  }
  for (const name of ['document', 'audio', 'voice', 'video', 'video_note', 'animation', 'sticker']) {
    const file = message[name];
    if (file?.file_id)
      sources.push({
        ...file,
        file_name:
          file.file_name ||
          `${name}.${name === 'voice' ? 'ogg' : name === 'video' || name === 'video_note' || name === 'animation' ? 'mp4' : 'bin'}`,
        mime_type:
          file.mime_type ||
          (name === 'voice'
            ? 'audio/ogg'
            : name === 'video' || name === 'video_note' || name === 'animation'
              ? 'video/mp4'
              : undefined),
      });
  }
  return sources.map((file) => ({
    name: file.file_name,
    mimeType: file.mime_type,
    size: file.file_size,
    load: ({ signal }) => api.downloadFileStream({ fileId: file.file_id, signal }),
  }));
}
