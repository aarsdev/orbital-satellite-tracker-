export const $ = (id) => document.getElementById(id);

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

export function debounce(fn, delayMs = 120) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

export function downloadFile(filename, content, mime = "text/plain;charset=utf-8") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}

let toastCounter = 0;
export function showToast(message, detail = "", type = "") {
  const region = $("toastRegion");
  if (!region) return;
  const item = document.createElement("div");
  item.className = `toast ${type ? `toast--${type}` : ""}`.trim();
  item.setAttribute("role", "status");
  item.innerHTML = `${esc(message)}${detail ? `<small>${esc(detail)}</small>` : ""}`;
  item.dataset.toastId = String(++toastCounter);
  region.appendChild(item);
  while (region.children.length > 4) region.firstElementChild?.remove();
  setTimeout(() => item.remove(), 4600);
}

// Accessible modal open/close with Escape + backdrop click + focus restoration.
const modalStack = [];
export function openModal(backdrop, focusTarget) {
  if (!backdrop || !backdrop.hidden) return;
  backdrop.hidden = false;
  modalStack.push(backdrop);
  requestAnimationFrame(() => focusTarget?.focus());
}

export function closeModal(backdrop) {
  if (!backdrop || backdrop.hidden) return;
  backdrop.hidden = true;
  const idx = modalStack.indexOf(backdrop);
  if (idx >= 0) modalStack.splice(idx, 1);
}

export function initModalDismissal(onAnyClose) {
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !modalStack.length) return;
    const top = modalStack[modalStack.length - 1];
    closeModal(top);
    onAnyClose?.(top);
  });
  for (const backdrop of document.querySelectorAll(".modal-backdrop")) {
    backdrop.addEventListener("mousedown", (event) => {
      if (event.target === backdrop) {
        closeModal(backdrop);
        onAnyClose?.(backdrop);
      }
    });
  }
}
