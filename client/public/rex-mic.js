// Hands the microphone's sound to lib/ears in small pieces. Nothing is stored or sent from here.
class RexMic extends AudioWorkletProcessor {
    constructor() { super(); this.piece = new Float32Array(2048); this.at = 0; }
    process(inputs) {
        const sound = inputs[0] && inputs[0][0];
        if (!sound) return true;
        for (let i = 0; i < sound.length; i += 1) {
            this.piece[this.at] = sound[i];
            this.at += 1;
            if (this.at === this.piece.length) { this.port.postMessage(this.piece.slice()); this.at = 0; }
        }
        return true;
    }
}
registerProcessor('rex-mic', RexMic);
