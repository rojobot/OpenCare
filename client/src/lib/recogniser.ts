/**
 * Talks to the speech recogniser of vosk-browser (Apache-2.0), which runs in its own
 * worker. The worker is a file of its own, /speech/worker.js, because it needs a looser
 * script rule than the app should ever have; the server gives that rule to it alone.
 */
export interface HeardWord { word: string; conf: number }
export interface Recogniser {
    /** Hand over a piece of sound. */
    hear: (sound: Float32Array) => void;
    /** Ends the sentence now: one more onResult follows. */
    finish: () => void;
    remove: () => void;
}
interface Hears { onResult: (text: string, words: HeardWord[]) => void; onPartial?: (text: string) => void }
/** Some replies are empty: the recogniser also answers when there is nothing to say. */
type Message = { event: string; recognizerId?: string; result?: boolean | { text?: string; partial?: string; result?: HeardWord[] } } | undefined;

export class SpeechModel {
    private readonly listeners = new Map<string, Hears>();
    private next = 0;
    private constructor(private readonly worker: Worker) {
        worker.addEventListener('message', ({ data }: MessageEvent<Message>) => {
            const listener = data?.recognizerId ? this.listeners.get(data.recognizerId) : undefined;
            if (!data || !listener || typeof data.result !== 'object') return;
            if (data.event === 'result') listener.onResult(data.result.text?.trim() ?? '', data.result.result ?? []);
            else if (data.event === 'partialresult' && data.result.partial) listener.onPartial?.(data.result.partial);
        });
    }

    static load(modelUrl: string, workerUrl: string): Promise<SpeechModel> {
        return new Promise((resolve, reject) => {
            const worker = new Worker(workerUrl);
            const fail = (why: string) => { worker.terminate(); reject(new Error(why)); };
            worker.addEventListener('error', () => fail('worker'));
            worker.addEventListener('message', ({ data }: MessageEvent<Message>) => {
                if (data?.event === 'load') { if (data.result) resolve(new SpeechModel(worker)); else fail('model'); } else if (data?.event === 'error' && !data.recognizerId) fail('model');
            });
            worker.postMessage({ action: 'load', modelUrl });
        });
    }

    /** With `words`, only those can be heard, and everything else is "[unk]". */
    listen(rate: number, words: string[] | null, hears: Hears): Recogniser {
        const recognizerId = `r${++this.next}`;
        this.listeners.set(recognizerId, hears);
        this.worker.postMessage({ action: 'create', recognizerId, sampleRate: rate, grammar: words ? JSON.stringify(words) : undefined });
        this.worker.postMessage({ action: 'set', recognizerId, key: 'words', value: true });
        return {
            hear: (sound) => {
                // Browsers count loudness from -1 to 1; the recogniser from -32768 to 32767.
                const data = sound.map((value) => value * 0x8000);
                this.worker.postMessage({ action: 'audioChunk', recognizerId, data, sampleRate: rate }, [data.buffer]);
            },
            finish: () => this.worker.postMessage({ action: 'retrieveFinalResult', recognizerId }),
            remove: () => { this.listeners.delete(recognizerId); this.worker.postMessage({ action: 'remove', recognizerId }); },
        };
    }
}
