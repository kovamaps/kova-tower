// Applies the saved appearance before first paint. Loaded as a classic, blocking script
// from index.html (the Content-Security-Policy allows no inline scripts).
// Tower never runs inside another site's frame (GitHub Pages cannot send frame-ancestors; a meta CSP ignores it).
if (window.top !== window.self) {
  document.documentElement.style.display = 'none';
  try { window.top.location = window.self.location.href; } catch { /* sandboxed frame: stays blank */ }
}
try { const t = localStorage.getItem('tower-theme'); if (t === 'dark' || t === 'light') { document.documentElement.dataset.theme = t; document.querySelectorAll('meta[name="theme-color"]').forEach(m => { m.content = t === 'dark' ? '#0d0f12' : '#f7f8f9'; }); } } catch {}
try { if (localStorage.getItem('tower-sidebar') === 'collapsed') document.documentElement.dataset.sidebar = 'collapsed'; } catch {}
