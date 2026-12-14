export const subscriberBackupLimit = 12 * 1024 * 1024;
export const subscriberNetworkPartBytes = 6 * 1024 * 1024;

// The mobile device signs this frame. The worker independently rebuilds it
// from the received bytes before consuming a challenge or writing to Storage.
export function subscriberTransferPart(total: number, digest: string, offset: number, bytes: Uint8Array) {
  const header = JSON.stringify(['journal-cloud/subscriber-part/v1', total, digest, offset]) + '\n';
  const frame = new Uint8Array(header.length + bytes.length);
  for (let i = 0; i < header.length; i++) frame[i] = header.charCodeAt(i);
  frame.set(bytes, header.length);
  return frame;
}
