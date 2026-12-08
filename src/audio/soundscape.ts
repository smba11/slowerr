/**
 * Original, fully synthesised soundscape (no samples, no downloads):
 * tram motor and rolling noise, rail joints, brakes, door chimes, bell,
 * and an ambience bed that follows place (city, countryside, water, forest),
 * time of day and weather. Optional spoken announcements use the browser's
 * built-in speech synthesis.
 */
export interface AudioMix {
  master: number;
  vehicle: number;
  ambience: number;
  effects: number;
  announcements: boolean;
}
export interface AudioScene {
  speed: number; // m/s
  accel: number;
  urban: number; // 0..1
  water: number; // 0..1
  forest: number; // 0..1
  night: number;
  rain: number;
  wind: number;
  tunnel: boolean;
  interior: boolean; // cab camera
  distance: number;
}
export class Soundscape {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private vehicleBus!: GainNode;
  private ambBus!: GainNode;
  private fxBus!: GainNode;
  private motor!: OscillatorNode;
  private motor2!: OscillatorNode;
  private motorGain!: GainNode;
  private motorFilter!: BiquadFilterNode;
  private roll!: GainNode;
  private rollFilter!: BiquadFilterNode;
  private squeal!: GainNode;
  private squealOsc!: OscillatorNode;
  private city!: GainNode;
  private windG!: GainNode;
  private windF!: BiquadFilterNode;
  private rainG!: GainNode;
  private waterG!: GainNode;
  private crickets!: GainNode;
  private tunnelFilter!: BiquadFilterNode;
  private lastJoint = 0;
  private birdTimer = 0;
  private murmurTimer = 0;
  mix: AudioMix = { master: 0.8, vehicle: 0.8, ambience: 0.7, effects: 0.8, announcements: true };
  get running() {
    return this.ctx?.state === "running";
  }
  /** Must be called from a user gesture. */
  async start() {
    if (!this.ctx) this.build();
    await this.ctx!.resume();
  }
  private noise(kind: "white" | "brown" | "pink") {
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0, b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === "white") d[i] = w;
      else if (kind === "brown") {
        last = (last + 0.02 * w) / 1.02;
        d[i] = last * 3.5;
      } else {
        b0 = 0.997 * b0 + w * 0.029591;
        b1 = 0.985 * b1 + w * 0.032534;
        b2 = 0.95 * b2 + w * 0.048056;
        d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.5;
      }
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.start();
    return src;
  }
  private build() {
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.tunnelFilter = ctx.createBiquadFilter();
    this.tunnelFilter.type = "lowpass";
    this.tunnelFilter.frequency.value = 18000;
    this.tunnelFilter.connect(this.master);
    this.vehicleBus = ctx.createGain();
    this.ambBus = ctx.createGain();
    this.fxBus = ctx.createGain();
    this.vehicleBus.connect(this.tunnelFilter);
    this.ambBus.connect(this.tunnelFilter);
    this.fxBus.connect(this.master);
    // Traction motor whine: two detuned oscillators through a lowpass.
    this.motor = ctx.createOscillator();
    this.motor.type = "sawtooth";
    this.motor2 = ctx.createOscillator();
    this.motor2.type = "triangle";
    this.motorFilter = ctx.createBiquadFilter();
    this.motorFilter.type = "lowpass";
    this.motorFilter.frequency.value = 600;
    this.motorGain = ctx.createGain();
    this.motorGain.gain.value = 0;
    this.motor.connect(this.motorFilter);
    this.motor2.connect(this.motorFilter);
    this.motorFilter.connect(this.motorGain).connect(this.vehicleBus);
    this.motor.start();
    this.motor2.start();
    // Wheel-on-rail rumble.
    const brown = this.noise("brown");
    this.rollFilter = ctx.createBiquadFilter();
    this.rollFilter.type = "bandpass";
    this.rollFilter.frequency.value = 180;
    this.rollFilter.Q.value = 0.7;
    this.roll = ctx.createGain();
    this.roll.gain.value = 0;
    brown.connect(this.rollFilter).connect(this.roll).connect(this.vehicleBus);
    // Curve / brake squeal.
    this.squealOsc = ctx.createOscillator();
    this.squealOsc.frequency.value = 2900;
    this.squeal = ctx.createGain();
    this.squeal.gain.value = 0;
    this.squealOsc.connect(this.squeal).connect(this.vehicleBus);
    this.squealOsc.start();
    // Ambience beds.
    const pink = this.noise("pink");
    const cityF = ctx.createBiquadFilter();
    cityF.type = "lowpass";
    cityF.frequency.value = 900;
    this.city = ctx.createGain();
    this.city.gain.value = 0;
    pink.connect(cityF).connect(this.city).connect(this.ambBus);
    const white = this.noise("white");
    this.windF = ctx.createBiquadFilter();
    this.windF.type = "bandpass";
    this.windF.frequency.value = 500;
    this.windF.Q.value = 0.4;
    this.windG = ctx.createGain();
    this.windG.gain.value = 0;
    white.connect(this.windF).connect(this.windG).connect(this.ambBus);
    const rainF = ctx.createBiquadFilter();
    rainF.type = "highpass";
    rainF.frequency.value = 1800;
    this.rainG = ctx.createGain();
    this.rainG.gain.value = 0;
    white.connect(rainF).connect(this.rainG).connect(this.ambBus);
    const waterF = ctx.createBiquadFilter();
    waterF.type = "lowpass";
    waterF.frequency.value = 420;
    const waterLfo = ctx.createOscillator();
    waterLfo.frequency.value = 0.18;
    const waterLfoG = ctx.createGain();
    waterLfoG.gain.value = 0.25;
    this.waterG = ctx.createGain();
    this.waterG.gain.value = 0;
    waterLfo.connect(waterLfoG).connect(this.waterG.gain);
    waterLfo.start();
    pink.connect(waterF).connect(this.waterG).connect(this.ambBus);
    // Night insects: pulsed high tone.
    const cr = ctx.createOscillator();
    cr.frequency.value = 4400;
    const crPulse = ctx.createOscillator();
    crPulse.type = "square";
    crPulse.frequency.value = 18;
    const crPulseG = ctx.createGain();
    crPulseG.gain.value = 0.5;
    this.crickets = ctx.createGain();
    this.crickets.gain.value = 0;
    const crAm = ctx.createGain();
    crAm.gain.value = 0.5;
    crPulse.connect(crPulseG).connect(crAm.gain);
    cr.connect(crAm).connect(this.crickets).connect(this.ambBus);
    cr.start();
    crPulse.start();
  }
  setMix(mix: AudioMix) {
    this.mix = mix;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(mix.master, t, 0.1);
    this.vehicleBus.gain.setTargetAtTime(mix.vehicle, t, 0.1);
    this.ambBus.gain.setTargetAtTime(mix.ambience, t, 0.1);
    this.fxBus.gain.setTargetAtTime(mix.effects, t, 0.1);
  }
  update(dt: number, s: AudioScene) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    const v = s.speed;
    const inside = s.interior ? 0.65 : 1;
    this.motor.frequency.setTargetAtTime(48 + v * 9, t, 0.08);
    this.motor2.frequency.setTargetAtTime(96 + v * 18.5, t, 0.08);
    this.motorFilter.frequency.setTargetAtTime(300 + v * 60 + Math.max(0, s.accel) * 500, t, 0.1);
    this.motorGain.gain.setTargetAtTime((Math.min(1, v / 4) * 0.035 + Math.abs(s.accel) * 0.04) * inside, t, 0.12);
    this.roll.gain.setTargetAtTime(Math.min(0.5, v / 18) * 0.45 * (s.tunnel ? 1.8 : 1), t, 0.15);
    this.rollFilter.frequency.setTargetAtTime(120 + v * 9, t, 0.2);
    const braking = s.accel < -0.4 && v > 0.5 && v < 5;
    this.squeal.gain.setTargetAtTime(braking ? 0.012 : 0, t, 0.25);
    // Rail joints every 18 m: double clack per bogie.
    if (s.distance - this.lastJoint > 18 && v > 0.6) {
      this.lastJoint = s.distance;
      const gap = 2.2 / Math.max(1, v);
      for (const off of [0, 0.06, gap, gap + 0.06]) this.click(t + off, Math.min(0.25, 0.06 + v * 0.008) * (s.tunnel ? 1.5 : 1));
    }
    if (s.distance < this.lastJoint) this.lastJoint = s.distance;
    this.tunnelFilter.frequency.setTargetAtTime(s.tunnel ? 900 : 18000, t, 0.3);
    // Ambience
    const day = 1 - s.night;
    this.city.gain.setTargetAtTime(s.urban * 0.12 * (0.4 + 0.6 * day) * (1 - s.rain * 0.4), t, 0.8);
    this.windG.gain.setTargetAtTime((0.015 + s.wind * 0.04 + v * 0.0025) * (s.interior ? 0.5 : 1), t, 0.8);
    this.windF.frequency.setTargetAtTime(300 + s.wind * 500 + v * 20, t, 0.8);
    this.rainG.gain.setTargetAtTime(s.rain * 0.09, t, 1.2);
    this.waterG.gain.setTargetAtTime(s.water * 0.12, t, 1.2);
    this.crickets.gain.setTargetAtTime(s.night * (1 - s.urban) * 0.006 * (1 - s.rain), t, 1.5);
    // Occasional birdsong (day, countryside & parks) and city murmurs.
    this.birdTimer -= dt;
    if (this.birdTimer <= 0) {
      this.birdTimer = 1.5 + Math.random() * 5;
      if (day > 0.5 && s.rain < 0.3 && !s.tunnel && Math.random() < 0.3 + s.forest * 0.6 + (1 - s.urban) * 0.3) this.bird(t);
    }
    this.murmurTimer -= dt;
    if (this.murmurTimer <= 0) {
      this.murmurTimer = 0.8 + Math.random() * 2.5;
      if (s.urban > 0.3 && day > 0.3 && s.rain < 0.6 && !s.tunnel) this.murmur(t, s.urban);
    }
  }
  private click(at: number, gain: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = "square";
    o.frequency.setValueAtTime(140, at);
    o.frequency.exponentialRampToValueAtTime(55, at + 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.07);
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = 700;
    o.connect(f).connect(g).connect(this.vehicleBus);
    o.start(at);
    o.stop(at + 0.08);
  }
  private bird(at: number) {
    const ctx = this.ctx!;
    const notes = 2 + Math.floor(Math.random() * 5);
    const base = 2200 + Math.random() * 1800;
    for (let i = 0; i < notes; i++) {
      const s = at + i * (0.09 + Math.random() * 0.06);
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(base * (1 + Math.random() * 0.3), s);
      o.frequency.exponentialRampToValueAtTime(base * (0.7 + Math.random() * 0.8), s + 0.07);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, s);
      g.gain.exponentialRampToValueAtTime(0.02, s + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, s + 0.08);
      const pan = ctx.createStereoPanner();
      pan.pan.value = Math.random() * 1.6 - 0.8;
      o.connect(g).connect(pan).connect(this.ambBus);
      o.start(s);
      o.stop(s + 0.1);
    }
  }
  private murmur(at: number, urban: number) {
    const ctx = this.ctx!;
    // Short vowel-like formant burst suggests distant conversation without words.
    const o = ctx.createOscillator();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(140 + Math.random() * 90, at);
    o.frequency.linearRampToValueAtTime(120 + Math.random() * 110, at + 0.4);
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = 600 + Math.random() * 900;
    f.Q.value = 4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.006 * urban, at + 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.random() * 2 - 1;
    o.connect(f).connect(g).connect(pan).connect(this.ambBus);
    o.start(at);
    o.stop(at + 0.5);
  }
  bell() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    for (const offset of [0, 0.19])
      for (const [freq, amp] of [[880, 0.06], [1760, 0.035], [2360, 0.025], [3170, 0.012]]) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        const st = ctx.currentTime + offset;
        o.frequency.value = freq;
        g.gain.setValueAtTime(amp, st);
        g.gain.exponentialRampToValueAtTime(0.0001, st + 1.2);
        o.connect(g).connect(this.fxBus);
        o.start(st);
        o.stop(st + 1.25);
      }
  }
  /** Two-tone door chime plus a pneumatic hiss. */
  doors(opening: boolean) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const notes = opening ? [660, 880] : [880, 660, 660];
    notes.forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + i * 0.22);
      g.gain.exponentialRampToValueAtTime(0.05, t + i * 0.22 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.22 + 0.3);
      o.connect(g).connect(this.fxBus);
      o.start(t + i * 0.22);
      o.stop(t + i * 0.22 + 0.32);
    });
    const n = this.noise("white");
    const f = ctx.createBiquadFilter();
    f.type = "highpass";
    f.frequency.value = 2500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05, t + 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
    n.connect(f).connect(g).connect(this.fxBus);
    n.stop(t + 1.2);
  }
  thunder(strength: number) {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const n = this.noise("brown");
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5 * strength, t + 0.15);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 3.5);
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = 220;
    n.connect(f).connect(g).connect(this.ambBus);
    n.stop(t + 3.6);
  }
  announce(text: string) {
    if (!this.mix.announcements || this.mix.master === 0 || typeof speechSynthesis === "undefined") return;
    // Original chime, then the browser's own voice.
    if (this.ctx) {
      const ctx = this.ctx, t = ctx.currentTime;
      [523, 659, 784].forEach((f, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, t + i * 0.25);
        g.gain.exponentialRampToValueAtTime(0.04, t + i * 0.25 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.25 + 0.6);
        o.connect(g).connect(this.fxBus);
        o.start(t + i * 0.25);
        o.stop(t + i * 0.25 + 0.62);
      });
    }
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 0.92;
      u.pitch = 1.05;
      u.volume = Math.min(1, this.mix.master * this.mix.effects);
      setTimeout(() => speechSynthesis.speak(u), 900);
    } catch {
      /* speech unavailable */
    }
  }
  dispose() {
    void this.ctx?.close();
    this.ctx = null;
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  }
}
