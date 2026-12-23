export class SimulationClock {
  constructor(nowMs = Date.now()) {
    this.playing = true;
    this.rate = 1;
    this.anchorRealMs = nowMs;
    this.anchorSimMs = nowMs;
    this.offsetMs = 0;
  }

  getTimeMs(nowMs = Date.now()) {
    const elapsed = this.playing ? (nowMs - this.anchorRealMs) * this.rate : 0;
    return this.anchorSimMs + elapsed;
  }

  #reanchor(nowMs = Date.now()) {
    this.anchorSimMs = this.getTimeMs(nowMs);
    this.anchorRealMs = nowMs;
  }

  setRate(rate, nowMs = Date.now()) {
    const clean = Number(rate);
    if (!Number.isFinite(clean) || clean <= 0) return;
    this.#reanchor(nowMs);
    this.rate = clean;
  }

  setOffsetMinutes(minutes, nowMs = Date.now()) {
    const clean = Number(minutes);
    if (!Number.isFinite(clean)) return;
    this.anchorSimMs = nowMs + clean * 60_000;
    this.anchorRealMs = nowMs;
    this.offsetMs = clean * 60_000;
  }

  resetLive(nowMs = Date.now()) {
    this.playing = true;
    this.rate = 1;
    this.offsetMs = 0;
    this.anchorRealMs = nowMs;
    this.anchorSimMs = nowMs;
  }

  togglePlay(nowMs = Date.now()) {
    this.#reanchor(nowMs);
    this.playing = !this.playing;
  }

  isLive(nowMs = Date.now(), toleranceMs = 2500) {
    return Math.abs(this.getTimeMs(nowMs) - nowMs) <= toleranceMs && this.rate === 1;
  }
}
