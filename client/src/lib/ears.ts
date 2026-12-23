import { SpeechModel, type HeardWord, type Recogniser } from './recogniser';

/**
 * Rex's ears. All of it runs on the tablet (lib/recogniser): no sound is
 * stored, and none leaves the tablet. While he waits for his name, the recogniser
 * knows only the few words below; everything else is forgotten as it is heard.
 *
 * English only, like the speech model (scripts/get-speech-model.mjs).
 */
export type EarsProblem = 'insecure' | 'missing' | 'denied' | 'failed';
/** off; waiting for "Rex"; at night only for "Rex, help"; or taking down a sentence. */
export type EarsMode = 'off' | 'name' | 'night' | 'ask';
export interface EarsEvents {
    /** "Rex", with whatever was said in the same breath. */
    onName: (rest: string) => void;
    onHelp: () => void;
    onText: (text: string) => void;
    onPartial: (text: string) => void;
    /** Nothing was said in the time given to setMode. */
    onSilence: () => void;
    onProblem: (problem: EarsProblem) => void;
}

const MODEL_PATH = '/speech/en.tar.gz';
const WORKER_PATH = '/speech/worker.js';
// "help" alone stands here so that it is not mistaken for "Rex, help".
const NAME_WORDS = ['rex', 'hey rex', 'rex help', 'rex help me', 'help', 'help me', '[unk]'];
const NIGHT_WORDS = ['rex help', 'rex help me', 'hey rex help', 'rex', 'help', 'help me', '[unk]'];
const RATE = 16_000;
const KEEP_SECONDS = 10;
const SENTENCE_MS = 15_000;
const SURE = 0.6;

/** What the waiting recogniser heard. Exported for the tests. */
export function hearName(words: HeardWord[]): 'help' | 'name' | null {
    const said = words.map((w) => w.word);
    const at = said.indexOf('rex');
    if (at < 0 || words[at].conf < SURE) return null;
    if (said[at + 1] === 'help' && words[at + 1].conf >= SURE) return 'help';
    // His name in the middle of a sentence is people talking about him, or the television.
    return at === 0 || (at === 1 && said[0] === 'hey') ? 'name' : null;
}
/** "hey rex what day is it" gives "what day is it". null when the full recogniser did not hear his name after all. */
export function afterName(text: string): string | null {
    const match = /^(?:(?:hey|hi|hello|ok|okay|a|the) )?(?:rex|wrecks|wreck|racks|recs|rex's)\b ?(.*)$/.exec(text.trim());
    return match ? match[1].trim() : null;
}

/** Why this tablet cannot listen, or null. Asks for the microphone: call it from a touch. */
export async function earsProblem(): Promise<EarsProblem | null> {
    if (!window.isSecureContext || !navigator.mediaDevices || typeof AudioWorkletNode === 'undefined') return 'insecure';
    if (!(await hasModel())) return 'missing';
    try {
        (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((track) => track.stop());
        return null;
    } catch {
        return 'denied';
    }
}
async function hasModel(): Promise<boolean> {
    try {
        const res = await fetch(MODEL_PATH, { method: 'HEAD' });
        return res.ok && !(res.headers.get('content-type') ?? '').includes('html');
    } catch {
        // Without internet the browser may still hold it.
        return true;
    }
}

let modelOnce: Promise<SpeechModel> | null = null;
const loadModel = (): Promise<SpeechModel> => {
    modelOnce ??= SpeechModel.load(new URL(MODEL_PATH, window.location.href).href, WORKER_PATH)
        .catch((error: unknown) => { modelOnce = null; throw error; });
    return modelOnce;
};

export class Ears {
    private model: SpeechModel | null = null;
    private context: AudioContext | null = null;
    private stream: MediaStream | null = null;
    private listener: Recogniser | null = null;
    private mode: EarsMode = 'off';
    private muted = false;
    private stopped = false;
    private kept: Float32Array[] = [];
    /** Takes the sentence down in full from the moment his name is heard, to its real end. */
    private writer: Recogniser | null = null;
    private writing: ReturnType<typeof setTimeout> | undefined;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(private readonly events: EarsEvents) {}

    /** True once he hears; otherwise onProblem says why not. */
    async start(): Promise<boolean> {
        const fail = (problem: EarsProblem): false => { this.stop(); this.events.onProblem(problem); return false; };
        if (!window.isSecureContext || !navigator.mediaDevices || typeof AudioWorkletNode === 'undefined') return fail('insecure');
        if (!(await hasModel())) return fail('missing');
        try {
            this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        } catch { return fail('denied'); }
        try {
            this.model = await loadModel();
            if (this.stopped) { this.stop(); return false; }
            this.context = new AudioContext({ sampleRate: RATE });
            await this.context.audioWorklet.addModule('/rex-mic.js');
            const mic = new AudioWorkletNode(this.context, 'rex-mic');
            mic.port.onmessage = (event: MessageEvent<Float32Array>) => this.hear(event.data);
            // Connected but silent: some browsers only run what leads to the speaker.
            const silent = this.context.createGain();
            silent.gain.value = 0;
            this.context.createMediaStreamSource(this.stream).connect(mic).connect(silent).connect(this.context.destination);
            void this.context.resume();
            this.stream.getTracks().forEach((track) => { track.onended = () => { if (!this.stopped) fail('failed'); }; });
        } catch { return fail('failed'); }
        const mode = this.mode;
        this.mode = 'off';
        this.setMode(mode);
        return true;
    }

    stop(): void {
        this.stopped = true;
        clearTimeout(this.timer);
        this.dropWriter();
        this.listener?.remove();
        this.listener = null;
        this.stream?.getTracks().forEach((track) => { track.onended = null; track.stop(); });
        void this.context?.close().catch(() => undefined);
        this.context = null;
    }

    /** Browsers start sound only after a touch, or once the microphone has been allowed. */
    wake(): void { if (this.context?.state === 'suspended') void this.context.resume(); }

    /** While Rex speaks he hears nothing, himself least of all. */
    mute(muted: boolean): void {
        if (this.muted === muted) return;
        this.muted = muted;
        const mode = this.mode;
        this.mode = 'off';
        this.setMode(mode, this.patience);
    }

    private patience = 0;
    /** `patience`: how long to wait for a sentence, in milliseconds. */
    setMode(mode: EarsMode, patience = 8000): void {
        if (mode === this.mode && mode !== 'ask') return;
        this.mode = mode;
        this.patience = patience;
        clearTimeout(this.timer);
        this.dropWriter();
        this.listener?.remove();
        this.listener = null;
        this.kept = [];
        if (mode === 'off' || this.muted || !this.model || !this.context) return;
        const onResult = (text: string, words: HeardWord[]) => {
            if (this.listener !== listener) return;
            if (mode === 'ask') { if (text) { clearTimeout(this.timer); this.events.onText(text); } return; }
            const what = hearName(words);
            if (what === 'help') { this.dropWriter(); this.events.onHelp(); } else if (what === 'name' && mode === 'name' && !this.writer) this.takeDown();
            else if (!this.writer) this.kept = [];
        };
        const onPartial = (text: string) => {
            if (this.listener !== listener) return;
            if (mode === 'name' && !this.writer && /^(hey )?rex\b/.test(text)) this.takeDown();
            if (mode !== 'ask') return;
            // Somebody is speaking: the clock only runs in silence.
            this.waitForWords();
            this.events.onPartial(text);
        };
        const listener = this.model.listen(this.context.sampleRate, mode === 'ask' ? null : mode === 'night' ? NIGHT_WORDS : NAME_WORDS, { onResult, onPartial });
        this.listener = listener;
        if (mode === 'ask') this.waitForWords();
    }

    private waitForWords(): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.events.onSilence(), this.patience);
    }

    private hear(sound: Float32Array): void {
        if (!this.listener || this.muted) return;
        if (this.writer) this.writer.hear(sound);
        else if (this.mode === 'name') {
            this.kept.push(sound);
            if (this.kept.length * sound.length > KEEP_SECONDS * RATE) this.kept.shift();
        }
        this.listener.hear(sound);
    }

    private takeDown(): void {
        if (!this.model || !this.context) return;
        const done = (text: string) => {
            if (this.writer !== writer) return;
            this.dropWriter();
            const rest = afterName(text);
            if (rest !== null) this.events.onName(rest);
        };
        const writer = this.model.listen(this.context.sampleRate, null, { onResult: (text) => { if (text) done(text); } });
        this.kept.forEach((piece) => writer.hear(piece));
        this.kept = [];
        this.writer = writer;
        this.writing = setTimeout(() => writer.finish(), SENTENCE_MS);
    }

    private dropWriter(): void {
        clearTimeout(this.writing);
        this.writer?.remove();
        this.writer = null;
    }
}
