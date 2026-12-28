export interface FakeAudioEvent {
  kind: 'set' | 'ramp';
  value: number;
  time: number;
}

export class FakeAudioParam {
  value: number;
  events: FakeAudioEvent[] = [];

  constructor(initial: number) {
    this.value = initial;
  }

  setValueAtTime(value: number, time: number): FakeAudioParam {
    this.value = value;
    this.events.push({ kind: 'set', value, time });
    return this;
  }

  exponentialRampToValueAtTime(value: number, time: number): FakeAudioParam {
    this.value = value;
    this.events.push({ kind: 'ramp', value, time });
    return this;
  }
}

export class FakeOscillatorNode {
  type: OscillatorType = 'sine';
  frequency = new FakeAudioParam(440);
  connections: unknown[] = [];
  startedAt: number | null = null;
  stoppedAt: number | null = null;

  connect(destination: unknown): void {
    this.connections.push(destination);
  }

  start(time: number): void {
    this.startedAt = time;
  }

  stop(time: number): void {
    this.stoppedAt = time;
  }
}

export class FakeGainNode {
  gain = new FakeAudioParam(1);
  connections: unknown[] = [];

  connect(destination: unknown): void {
    this.connections.push(destination);
  }
}

export class FakeAudioContext {
  static instances: FakeAudioContext[] = [];

  static reset(): void {
    FakeAudioContext.instances = [];
  }

  static latest(): FakeAudioContext {
    const instance = FakeAudioContext.instances[FakeAudioContext.instances.length - 1];
    if (!instance) {
      throw new Error('No FakeAudioContext has been created yet.');
    }
    return instance;
  }

  state: AudioContextState = 'suspended';
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillatorNode[] = [];
  gains: FakeGainNode[] = [];
  resumeCalls = 0;
  suspendCalls = 0;
  closeCalls = 0;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  createOscillator(): FakeOscillatorNode {
    const oscillator = new FakeOscillatorNode();
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createGain(): FakeGainNode {
    const gain = new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }

  resume(): Promise<void> {
    this.resumeCalls += 1;
    if (this.state === 'suspended') {
      this.state = 'running';
    }
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspendCalls += 1;
    if (this.state === 'running') {
      this.state = 'suspended';
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCalls += 1;
    this.state = 'closed';
    return Promise.resolve();
  }
}
