"""Transcribe un audio con faster-whisper (gratis) y escribe palabras con tiempos en JSON.

Uso:
  python engine/transcribe.py <audio> <salida.json>             -> {"words": [...], "text": "..."}
  python engine/transcribe.py <audio> <salida.json> --segments  -> además {"segments": [...], "durationSec": n}

Variables: WHISPER_MODEL (small), WHISPER_DEVICE (auto|cpu|cuda), WHISPER_LANG (es).
"""
import json
import os
import sys

try:
    from faster_whisper import WhisperModel
except ImportError:  # las pruebas de limpieza no necesitan el modelo
    WhisperModel = None

MODEL = os.environ.get("WHISPER_MODEL", "small")
DEVICE = os.environ.get("WHISPER_DEVICE", "auto")
LANG = os.environ.get("WHISPER_LANG", "es")


def tidy_words(words):
    """Whisper estira palabras sobre los silencios (una "pero" de 3 s): se recortan a una duración normal."""
    out = []
    for i, w in enumerate(words):
        start, end = w["start"], w["end"]
        limit = min(1.1, 0.45 + 0.07 * len(w["text"]))
        if end - start > limit:
            nxt = words[i + 1]["start"] if i + 1 < len(words) else None
            # Pegada a la siguiente: el silencio iba antes. Si no, iba después.
            if i > 0 and nxt is not None and nxt - end < 0.15:
                start = end - limit
            else:
                end = start + limit
        out.append({"text": w["text"], "start": round(start, 3), "end": round(end, 3)})
    return out


def drop_junk(segs):
    """Quita lo que Whisper inventa: frases con muy poca confianza y la misma frase corta repetida muchas veces."""
    ok = [s for s in segs if s.get("prob", 1.0) >= 0.4]
    out, i = [], 0
    while i < len(ok):
        j = i
        key = ok[i]["text"].strip().lower()
        while j < len(ok) and ok[j]["text"].strip().lower() == key:
            j += 1
        out.extend(ok[i : i + 1] if j - i >= 3 else ok[i:j])
        i = j
    return out


def load():
    if DEVICE in ("auto", "cuda"):
        try:
            return WhisperModel(MODEL, device="cuda", compute_type="float16")
        except Exception:  # sin NVIDIA / CUDA: se va al CPU
            if DEVICE == "cuda":
                raise
    return WhisperModel(MODEL, device="cpu", compute_type="int8")


def main(audio: str, out: str, with_segments: bool) -> None:
    model = load()
    segments, info = model.transcribe(audio, language=LANG, word_timestamps=True, vad_filter=True,
                                      # Sin arrastrar texto previo no se cicla repitiendo la misma palabra.
                                      condition_on_previous_text=False, hallucination_silence_threshold=2.0)
    segs = []
    for seg in segments:
        seg_words, probs = [], []
        for w in seg.words or []:
            t = w.word.strip()
            if t:
                seg_words.append({"text": t, "start": round(max(0.0, w.start), 3), "end": round(max(w.start, w.end), 3)})
                probs.append(w.probability)
        seg_words = tidy_words(seg_words)
        segs.append({
            "start": seg_words[0]["start"] if seg_words else round(seg.start, 3),
            "end": seg_words[-1]["end"] if seg_words else round(seg.end, 3),
            "text": seg.text.strip(), "words": seg_words, "prob": sum(probs) / len(probs) if probs else 1.0,
        })
        if with_segments:
            print(f"  {seg.end / 60:6.1f} min", end="\r", flush=True)
    segs = [{k: v for k, v in s.items() if k != "prob"} for s in drop_junk(segs)]
    data = {"words": [w for s in segs for w in s["words"]], "text": " ".join(s["text"] for s in segs).strip()}
    if with_segments:
        data["segments"] = segs
        data["durationSec"] = round(getattr(info, "duration", 0) or 0, 3)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], "--segments" in sys.argv[3:])
