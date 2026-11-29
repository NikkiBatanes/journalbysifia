export function rawDeviceSignature(der: string): string {
  const invalid = () => new Error('Invalid device signature encoding.');
  if (!/^(?:[0-9a-f]{2}){8,72}$/.test(der) || der.slice(0, 2) !== '30'
      || parseInt(der.slice(2, 4), 16) !== der.length / 2 - 2) throw invalid();
  let offset = 4;
  function integer() {
    if (der.slice(offset, offset + 2) !== '02') throw invalid();
    const length = parseInt(der.slice(offset + 2, offset + 4), 16);
    offset += 4;
    let value = der.slice(offset, offset + 2 * length);
    if (!length || length > 33 || value.length !== 2 * length || parseInt(value.slice(0, 2), 16) >= 128) throw invalid();
    offset += value.length;
    if (value.startsWith('00')) {
      if (length === 1 || parseInt(value.slice(2, 4), 16) < 128) throw invalid();
      value = value.slice(2);
    }
    if (value.length > 64) throw invalid();
    return value.padStart(64, '0');
  }
  const signature = integer() + integer();
  if (offset !== der.length) throw invalid();
  return signature;
}
