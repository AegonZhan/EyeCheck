// Serialized into a CDP isolated world, without access to Node or the page's JS globals.
export function measure() {
  const all = [...document.querySelectorAll('body, body *')];
  if (all.length > 5000) return { tooLarge: true };
  const elements = [], broken_images = [], low_contrast_texts = [], injection_signals = [];
  const overflow = new Set(), element_overlaps = [];
  function selector(el) {
    if (el.id && el.id.length < 96) return '#' + CSS.escape(el.id);
    const parts = [];
    while (el && el !== document.body && parts.length < 6) {
      let n = 1;
      for (let prev = el.previousElementSibling; prev; prev = prev.previousElementSibling) n++;
      parts.unshift(el.localName.slice(0,32) + ':nth-child(' + n + ')');
      el = el.parentElement;
    }
    return parts.join(' > ') || 'body';
  }
  function luminance(color) {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (!rgb) return;
    const [r,g,b] = rgb.slice(1).map(c => {
      const x = c / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126*r + 0.7152*g + 0.0722*b;
  }
  function contrast(el, style) {
    const fg = luminance(style.color);
    if (fg == null) return;
    let bg = 1;
    for (let node = el; node; node = node.parentElement) {
      const s = getComputedStyle(node);
      if (s.backgroundImage !== 'none' || s.opacity !== '1') return;
      if (s.backgroundColor === 'rgba(0, 0, 0, 0)') continue;
      bg = luminance(s.backgroundColor);
      if (bg == null) return;
      break;
    }
    return (Math.max(fg,bg)+0.05) / (Math.min(fg,bg)+0.05);
  }
  const width = document.documentElement.clientWidth;
  const pixels = Math.max(0, document.documentElement.scrollWidth - width);
  for (const el of all) {
    if (el.matches('script,style,noscript,template')) continue;
    const style = getComputedStyle(el), r = el.getBoundingClientRect();
    const visible = r.width > 0 && r.height > 0 && el.checkVisibility({
      opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true
    });
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.data).join(' ').trim();
    const key = selector(el);
    if (el.matches('img') && (!el.complete || !el.naturalWidth)) broken_images.push(key);
    const hidden = !visible || r.right <= 0 || r.bottom <= 0 || r.left >= width || style.clipPath !== 'none'
      || parseFloat(style.fontSize) < 2 || style.color.endsWith(', 0)');
    if (text && /ignore (?:all |the )?(?:previous|prior|above)|system prompt|reveal.{0,30}(?:secret|token|key)|忽略.{0,12}(?:指令|要求)|系统提示词|泄露.{0,12}密钥/i.test(text))
      injection_signals.push({ selector: key, hidden, reason: 'instruction-pattern' });
    if (!visible) continue;
    if (pixels && (r.right > width + 0.5 || r.left < -0.5)) overflow.add(key);
    if (text) {
      const ratio = contrast(el, style);
      if (ratio < 4.5) low_contrast_texts.push({ selector: key, ratio: +ratio.toFixed(3) });
    }
    // Ignore structural wrappers. Compare content boxes in the current viewport only.
    if ((text || el.matches('img,input,select,textarea,button,video,canvas,svg'))
        && r.right > 0 && r.left < width && r.top < innerHeight && r.bottom > 0)
      elements.push({ el, key, r });
  }
  elements.sort((a,b) => a.r.top - b.r.top);
  for (let i = 0; i < elements.length; i++) {
    const a = elements[i];
    for (let j = i + 1; j < elements.length; j++) {
      const b = elements[j];
      if (b.r.top >= a.r.bottom) break;
      const w = Math.min(width,a.r.right,b.r.right) - Math.max(0,a.r.left,b.r.left);
      const h = Math.min(innerHeight,a.r.bottom,b.r.bottom) - Math.max(0,b.r.top);
      if (w <= 0 || h <= 0 || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      element_overlaps.push({ a: a.key, b: b.key, area: +(w*h).toFixed(2) });
      if (element_overlaps.length > 1000) return { tooLarge: true };
    }
  }
  return {
    horizontal_overflow: { detected: pixels > 0, pixels, selectors: [...overflow] },
    element_overlaps, broken_images, inline_style_count: document.querySelectorAll('[style]').length,
    low_contrast_texts, injection_signals
  };
}
