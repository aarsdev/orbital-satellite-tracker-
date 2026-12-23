import { CATEGORIES } from "../orbit/constants.js";
import { $, closeModal, esc, openModal } from "../ui/dom.js";

export class CommandPalette {
  constructor({ getCatalog, commands, onSelectSatellite }) {
    this.getCatalog = getCatalog;
    this.commands = commands || [];
    this.onSelectSatellite = onSelectSatellite;
    this.modal = $("commandModal");
    this.input = $("commandInput");
    this.resultsEl = $("commandResults");
    this.mode = "global";
    this.activeIndex = 0;
    this.entries = [];

    this.input.addEventListener("input", () => { this.activeIndex = 0; this.render(); });
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") { event.preventDefault(); this.move(1); }
      else if (event.key === "ArrowUp") { event.preventDefault(); this.move(-1); }
      else if (event.key === "Enter") { event.preventDefault(); this.choose(this.activeIndex); }
    });
    $("closeCommandButton").addEventListener("click", () => this.close());
    this.resultsEl.addEventListener("click", (event) => {
      const btn = event.target.closest("[data-entry-index]");
      if (btn) this.choose(Number(btn.dataset.entryIndex));
    });
  }

  open(mode = "global", placeholder = null) {
    this.mode = mode;
    this.activeIndex = 0;
    this.input.value = "";
    this.input.placeholder = placeholder || (mode === "pick"
      ? "Find a satellite by name or NORAD ID…"
      : "Search name, NORAD ID, or type a command…");
    openModal(this.modal, this.input);
    this.render();
  }

  close() {
    closeModal(this.modal);
  }

  get isOpen() { return !this.modal.hidden; }

  move(delta) {
    if (!this.entries.length) return;
    this.activeIndex = (this.activeIndex + delta + this.entries.length) % this.entries.length;
    this.render(false);
  }

  choose(index) {
    const entry = this.entries[index];
    if (!entry) return;
    this.close();
    if (entry.kind === "satellite") this.onSelectSatellite(entry.item);
    else entry.run?.();
  }

  #rankSatellites(query) {
    const catalog = this.getCatalog();
    const q = query.trim().toLowerCase();
    const scored = [];
    for (const item of catalog) {
      const name = item.name.toLowerCase();
      const id = String(item.catalogId);
      let score = -1;
      if (!q) score = item.category === "station" ? 90 : item.category === "navigation" ? 30 : 10;
      else if (id === q) score = 1000;
      else if (name === q) score = 950;
      else if (name.startsWith(q)) score = 800 - name.length * 0.2;
      else if (id.startsWith(q)) score = 760;
      else if (name.includes(q)) score = 500 - name.indexOf(q);
      if (score >= 0) scored.push({ item, score: score + (item.category === "station" && q ? 25 : 0) });
    }
    scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
    return scored.slice(0, 32).map((entry) => entry.item);
  }

  render(resetActive = false) {
    const q = this.input.value.trim();
    if (resetActive) this.activeIndex = 0;
    const sats = this.#rankSatellites(q);
    const commandMatches = this.mode === "global"
      ? this.commands.filter((cmd) => !q || cmd.title.toLowerCase().includes(q.toLowerCase()) || cmd.keywords?.includes(q.toLowerCase()))
      : [];

    this.entries = [
      ...commandMatches.map((cmd) => ({ kind: "command", title: cmd.title, subtitle: cmd.hint || "", run: cmd.run })),
      ...sats.map((item) => ({ kind: "satellite", title: item.name, item })),
    ];
    if (this.activeIndex >= this.entries.length) this.activeIndex = Math.max(0, this.entries.length - 1);

    let html = "";
    let lastKind = null;
    this.entries.forEach((entry, index) => {
      const groupLabel = entry.kind !== lastKind ? `<div class="command-group-title">${entry.kind === "command" ? "Commands" : "Satellites & orbital objects"}</div>` : "";
      lastKind = entry.kind;
      const active = index === this.activeIndex ? " is-active" : "";
      const right = entry.kind === "satellite"
        ? `<span class="command-item-tag"><i class="cat-dot" style="background:${(CATEGORIES[entry.item.category] || CATEGORIES.other).color};margin-right:5px"></i>NORAD ${esc(entry.item.catalogId)}</span>`
        : `<span class="command-item-tag">Action</span>`;
      const sub = entry.kind === "satellite"
        ? `${esc(CATEGORIES[entry.item.category]?.short || "Other")} · ${esc(entry.item.groupLabel)}`
        : esc(entry.subtitle);

      html += `${groupLabel}<button type="button" class="command-item${active}" data-entry-index="${index}" role="option" aria-selected="${index === this.activeIndex}">
        <span class="command-item-main"><strong>${esc(entry.title)}</strong><small>${sub}</small></span>${right}
      </button>`;
    });
    this.resultsEl.innerHTML = html || `<div class="loading-line">No matching objects or commands.</div>`;
    this.resultsEl.querySelector(".command-item.is-active")?.scrollIntoView({ block: "nearest" });
  }
}
