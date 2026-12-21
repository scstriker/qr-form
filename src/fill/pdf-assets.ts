import fontUrl from '../assets/fonts/NotoSansSC-Regular.ttf?url';

export async function loadPdfFontBytes(): Promise<Uint8Array> {
  const res = await fetch(fontUrl);
  if (!res.ok) {
    throw new Error('无法加载中文字体');
  }
  return new Uint8Array(await res.arrayBuffer());
}
