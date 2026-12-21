const BEIJING_OFFSET_SECONDS = 8 * 3600;

export function formatBeijingTimestamp(epochValue?: number): string {
  if (epochValue === undefined || !Number.isFinite(epochValue) || epochValue <= 0) {
    return '';
  }
  const seconds =
    epochValue > 1e11 ? Math.floor(epochValue / 1000) : Math.floor(epochValue);
  const shifted = new Date((seconds + BEIJING_OFFSET_SECONDS) * 1000);
  if (Number.isNaN(shifted.getTime())) return '';
  const yyyy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  const ss = String(shifted.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}
